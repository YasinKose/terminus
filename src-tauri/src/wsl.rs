//! Linux inside Windows: the systems of `wsl.exe`. Their files can be read from
//! outside, also what they tell about their processes, and a few things are
//! asked with a short command.

use std::collections::HashMap;
use std::io::ErrorKind;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use uuid::Uuid;
use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_SZ};
use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

use crate::linux::{
    ask_for_facts, run_as_user, Facts, Process, Prompt, Shell, FIND_PROMPT, FIND_SHELL,
};
use crate::pipes::said_by;
use crate::platform::{env_value, set_env_value, without_verbatim_prefix};
use crate::pty::ResolvedProfile;
use crate::AppError;

/// Tells which terminal a process belongs to. Every shell gets another one.
const MARK: &str = "TERMINUS_SHELL";
/// Names the variables that go along into Linux.
const PASSED_ON: &str = "WSLENV";
/// The system may have to start first, and then the shell of the user.
const START_PATIENCE: Duration = Duration::from_secs(20);
const PATIENCE: Duration = Duration::from_secs(5);
/// When to ask again, if the start-up files of the user were not asked, and if
/// there was no answer at all.
const ASK_ALL_AGAIN: Duration = Duration::from_secs(5 * 60);
const ASK_AGAIN: Duration = Duration::from_secs(10);

/// Which system a profile opens, as whom, and with which variables.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) struct Target {
    program: String,
    args: Vec<String>,
    env: Vec<(String, String)>,
}

/// What is known about a system.
struct Known {
    system: Option<Arc<System>>,
    /// None when that is all there is to know.
    ask_at: Option<Instant>,
}

impl Target {
    /// None for other programs, and with arguments that may do something else.
    pub(crate) fn of(
        executable: &str,
        args: &[String],
        env: impl Fn(&str) -> Option<String>,
    ) -> Option<Self> {
        let known = system_args(executable, args)?;
        let args = with_system(&known, default_system);
        Some(Self {
            program: executable.to_owned(),
            args: args.unwrap_or(known),
            env: passed_on(env),
        })
    }

    /// Runs `script` with sh, without a window.
    fn command(&self, script: &str, args: &[&str]) -> Command {
        let mut command = self.wsl();
        command
            .args(&self.args)
            .args(["--exec", "/bin/sh", "-c", script, "sh"])
            .args(args)
            .envs(self.env.iter().map(|(name, value)| (name, value)));
        command
    }

    fn wsl(&self) -> Command {
        let mut command = Command::new(&self.program);
        command
            // Its own messages are in UTF-16 otherwise.
            .env("WSL_UTF8", "1")
            .current_dir(std::env::temp_dir())
            .creation_flags(CREATE_NO_WINDOW);
        command
    }

    /// Runs `line` as [`run_as_user`]. `shell` is that of [`Self::system`].
    pub(crate) fn command_as_user(&self, shell: Option<&str>, line: &str) -> Command {
        self.command(&run_as_user(shell, line), &[])
    }

    /// The shell of the terminal with this mark. None before it has started.
    pub(crate) fn find_shell(&self, mark: &str) -> Option<Shell> {
        let mark = format!("{MARK}={mark}");
        let command = self.command(FIND_SHELL, &[&mark]);
        Shell::read(&said_by(command, PATIENCE, |_| false))
    }

    /// Whether `shell` waits for a command, within so many tenths of a second.
    pub(crate) fn find_prompt(&self, shell: &Shell, looks: u32) -> Option<Prompt> {
        let (id, looks) = (shell.process_id.to_string(), looks.to_string());
        let command = self.command(FIND_PROMPT, &[&id, &shell.started, &looks]);
        Prompt::read(&said_by(command, PATIENCE, |_| false))
    }

    /// Whether the system runs already. To read its files would start it.
    pub(crate) fn is_awake(&self) -> bool {
        let named = self.args.iter().position(|arg| is_system_option(arg));
        let Some(name) = named.and_then(|at| self.args.get(at + 1)) else {
            return false;
        };
        let mut command = self.wsl();
        command.args(["--list", "--running", "--quiet"]);
        // Older versions keep to UTF-16.
        let said = said_by(command, PATIENCE, |_| false).replace('\0', "");
        said.lines()
            .any(|line| line.trim().eq_ignore_ascii_case(name))
    }

    /// What is known about the system. Starts it, if it does not run. An error
    /// when it does not answer, which says nothing about what is there.
    pub(crate) fn system(&self) -> Result<Arc<System>, AppError> {
        static SYSTEMS: OnceLock<Mutex<HashMap<Target, Arc<Mutex<Known>>>>> = OnceLock::new();
        let place = {
            let mut systems = SYSTEMS.get_or_init(Mutex::default).lock();
            Arc::clone(systems.entry(self.clone()).or_insert_with(|| {
                Arc::new(Mutex::new(Known {
                    system: None,
                    ask_at: Some(Instant::now()),
                }))
            }))
        };
        // Held while it is asked: the others want the same answer.
        let mut known = place.lock();
        known.look(|| self.ask_system());
        known.system.clone().ok_or(AppError::WslNoAnswer)
    }

    fn ask_system(&self) -> Option<System> {
        let command = self.command(&ask_for_facts(), &[]);
        let facts = Facts::read(&said_by(command, START_PATIENCE, Facts::are_all))?;
        // Older versions of Windows only know the second one.
        let root = [r"\\wsl.localhost", r"\\wsl$"]
            .map(|host| PathBuf::from(format!(r"{host}\{}\", facts.name)))
            .into_iter()
            .find(|root| root.is_dir())?;
        let drives = facts
            .drive
            .strip_suffix("c/")
            .or(facts.drive.strip_suffix('c'));
        Some(System {
            root,
            drives: drives.unwrap_or("/mnt/").to_owned(),
            name: facts.name,
            home: facts.home,
            config: facts.config,
            shell: facts.shell,
        })
    }
}

impl Known {
    /// Asks when it is time to. What was known before counts until there is a
    /// new answer.
    fn look(&mut self, ask: impl FnOnce() -> Option<System>) {
        if self.ask_at.map_or(true, |at| Instant::now() < at) {
            return;
        }
        let answer = ask();
        let again = match &answer {
            Some(system) if system.shell.is_some() => None,
            Some(_) => Some(ASK_ALL_AGAIN),
            None => Some(ASK_AGAIN),
        };
        self.ask_at = again.map(|after| Instant::now() + after);
        if let Some(system) = answer {
            self.system = Some(Arc::new(system));
        }
    }
}

fn is_system_option(arg: &str) -> bool {
    matches!(arg, "-d" | "--distribution")
}

/// Those of the arguments that say which system it is, and as whom.
fn system_args(executable: &str, args: &[String]) -> Option<Vec<String>> {
    let name = executable.rsplit(['\\', '/']).next()?.to_ascii_lowercase();
    if name.strip_suffix(".exe").unwrap_or(&name) != "wsl" {
        return None;
    }
    let mut known = Vec::new();
    let mut args = args.iter();
    while let Some(arg) = args.next() {
        match &**arg {
            "-d" | "--distribution" | "-u" | "--user" => {
                known.extend([arg.clone(), args.next()?.clone()]);
            }
            // Only where the shell begins.
            "~" => {}
            "--cd" => {
                args.next()?;
            }
            _ => return None,
        }
    }
    Some(known)
}

/// The arguments with the name of the default system, which can become another
/// one while a terminal runs. None when they name one, or it is not known.
///
/// It comes after the others: `~` has to be the first one.
fn with_system(args: &[String], default: impl FnOnce() -> Option<String>) -> Option<Vec<String>> {
    if args.iter().any(|arg| is_system_option(arg)) {
        return None;
    }
    let mut args = args.to_vec();
    args.extend(["-d".to_owned(), default()?]);
    Some(args)
}

/// The system that `wsl.exe` opens by itself.
fn default_system() -> Option<String> {
    const SYSTEMS: &str = r"Software\Microsoft\Windows\CurrentVersion\Lxss";
    let id = registry_text(SYSTEMS, "DefaultDistribution")?;
    registry_text(&format!(r"{SYSTEMS}\{id}"), "DistributionName")
}

fn registry_text(key: &str, name: &str) -> Option<String> {
    let wide = |text: &str| -> Vec<u16> { text.encode_utf16().chain([0]).collect() };
    let mut text = [0_u16; 512];
    let mut bytes = std::mem::size_of_val(&text) as u32;
    // SAFETY: both names end with a zero, and `bytes` is the size of `text`,
    // which gets a text that ends with a zero, or nothing.
    let result = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            wide(key).as_ptr(),
            wide(name).as_ptr(),
            RRF_RT_REG_SZ,
            std::ptr::null_mut(),
            text.as_mut_ptr().cast(),
            &mut bytes,
        )
    };
    let length = text.iter().position(|unit| *unit == 0)?;
    let text = String::from_utf16(&text[..length]).ok()?;
    (result == 0 && !text.is_empty()).then_some(text)
}

/// The variables of a profile that go along into Linux, with the one that names
/// them. Without the mark, which is another one for each terminal.
fn passed_on(env: impl Fn(&str) -> Option<String>) -> Vec<(String, String)> {
    let names = env(PASSED_ON).unwrap_or_default();
    let name_of = |entry: &str| entry.split('/').next().unwrap_or_default().to_owned();
    let entries: Vec<_> = names
        .split(':')
        .filter(|entry| !entry.is_empty() && name_of(entry) != MARK)
        .collect();
    let values = entries.iter().filter_map(|entry| {
        let name = name_of(entry);
        env(&name).map(|value| (name, value))
    });
    let names = (PASSED_ON.to_owned(), entries.join(":"));
    values.chain([names]).collect()
}

/// A system, as it is seen from Windows.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct System {
    /// `\\wsl.localhost\Ubuntu\`
    root: PathBuf,
    name: String,
    /// Where it has the drives of Windows: `/mnt/`.
    drives: String,
    home: String,
    config: Option<String>,
    /// See [`Facts`].
    pub shell: Option<String>,
}

impl System {
    /// Where Claude Code keeps its records there.
    pub(crate) fn claude_config(&self) -> Option<PathBuf> {
        match &self.config {
            Some(config) => self.to_windows(config),
            None => self.to_windows(&format!("{}/.claude", self.home.trim_end_matches('/'))),
        }
    }

    pub(crate) fn home(&self) -> Option<PathBuf> {
        self.to_windows(&self.home)
    }

    /// How Windows names a folder of Linux.
    pub(crate) fn to_windows(&self, path: &str) -> Option<PathBuf> {
        let has_other = path.contains(['\\', ':']) || path.contains(char::is_control);
        // Windows would go up from the name, and out of what it stands for.
        let goes_up = path.split('/').any(|part| part == "..");
        if !path.starts_with('/') || has_other || goes_up {
            return None;
        }
        if let Some(rest) = path.strip_prefix(&*self.drives) {
            let (drive, rest) = rest.split_once('/').unwrap_or((rest, ""));
            if let (Some(letter), 1) = (drive.chars().next(), drive.len()) {
                if letter.is_ascii_alphabetic() {
                    let letter = letter.to_ascii_uppercase();
                    return Some(PathBuf::from(format!(
                        r"{letter}:\{}",
                        rest.replace('/', r"\")
                    )));
                }
            }
        }
        // Two at the start would name a server of a network.
        let below = path.trim_start_matches('/').replace('/', r"\");
        Some(self.root.join(below))
    }

    /// How Linux names a folder of Windows. None for one of another system or
    /// in the network.
    pub(crate) fn to_linux(&self, path: &Path) -> Option<String> {
        let path = without_verbatim_prefix(path.to_path_buf());
        let path = path.to_str()?;
        let linux = if let Some(rest) = path.strip_prefix(r"\\") {
            let mut parts = rest.splitn(3, '\\');
            let (host, name) = (parts.next()?, parts.next()?);
            let is_here = ["wsl.localhost", "wsl$"]
                .iter()
                .any(|known| host.eq_ignore_ascii_case(known));
            if !is_here || !name.eq_ignore_ascii_case(&self.name) {
                return None;
            }
            format!("/{}", parts.next().unwrap_or_default())
        } else {
            let (drive, rest) = path.split_once(':')?;
            if drive.len() != 1 {
                return None;
            }
            format!("{}{}{rest}", self.drives, drive.to_ascii_lowercase())
        };
        let linux = linux.replace('\\', "/");
        let trimmed = linux.trim_end_matches('/');
        Some(if trimmed.is_empty() { "/" } else { trimmed }.to_owned())
    }

    fn process_file(&self, process_id: i32, name: &str) -> PathBuf {
        let folder = self.root.join("proc").join(process_id.to_string());
        folder.join(name)
    }

    /// None when it has ended.
    pub(crate) fn process(&self, process_id: i32) -> std::io::Result<Option<Process>> {
        match std::fs::read_to_string(self.process_file(process_id, "stat")) {
            Ok(stat) => Ok(Process::read(&stat)),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }

    /// The mark of the terminal that a process runs in. None for one in another
    /// terminal that was opened from there, as in tmux or an editor: the program
    /// that holds those has left the terminal.
    pub(crate) fn mark_of(&self, process_id: i32) -> Option<String> {
        const MAX_PARENTS: usize = 32;
        let mark = self.mark_with(process_id)?;
        let mut process = self.process(process_id).ok()??;
        for _ in 0..MAX_PARENTS {
            // That of another user cannot be read, and is not one of these.
            if process.parent <= 1 || self.mark_with(process.parent).as_ref() != Some(&mark) {
                return process.has_terminal.then_some(mark);
            }
            process = self.process(process.parent).ok()??;
        }
        None
    }

    /// The mark that a process was started with.
    fn mark_with(&self, process_id: i32) -> Option<String> {
        let environ = std::fs::read(self.process_file(process_id, "environ")).ok()?;
        environ.split(|byte| *byte == 0).find_map(|variable| {
            let variable = std::str::from_utf8(variable).ok()?;
            let mark = variable.strip_prefix(MARK)?.strip_prefix('=')?;
            Some(mark.to_owned())
        })
    }
}

/// The start of all marks that this Terminus gives.
fn own_marks() -> &'static str {
    static OWN: OnceLock<String> = OnceLock::new();
    OWN.get_or_init(|| Uuid::new_v4().to_string())
}

pub(crate) fn is_own(mark: &str) -> bool {
    mark.starts_with(own_marks())
}

/// Gives the shell of a terminal a mark of its own, if it runs in Linux, and
/// the name of its system.
pub(crate) fn mark(profile: &mut ResolvedProfile) {
    if system_args(&profile.executable, &profile.args).is_none() {
        return;
    }
    if let Some(args) = with_system(&profile.args, default_system) {
        profile.args = args;
    }
    let env = &mut profile.env;
    let mark = format!("{}.{}", own_marks(), Uuid::new_v4());
    set_env_value(env, MARK.into(), mark);
    let passed_on = env_value(env, PASSED_ON)
        .cloned()
        .or_else(|| std::env::var(PASSED_ON).ok())
        .unwrap_or_default();
    let entry = format!("{MARK}/u");
    if !passed_on.split(':').any(|known| known == entry) {
        let passed_on = [&*passed_on, &*entry].join(":");
        let passed_on = passed_on.trim_start_matches(':').to_owned();
        set_env_value(env, PASSED_ON.into(), passed_on);
    }
}

/// The shell of a terminal in Linux.
pub(crate) struct Here {
    target: Target,
    mark: String,
    /// It stays the same for as long as the terminal runs.
    shell: OnceLock<Shell>,
}

impl Here {
    /// None for a terminal that runs in Windows itself.
    pub(crate) fn of(profile: &ResolvedProfile) -> Option<Self> {
        let env = |key: &str| {
            let own = env_value(&profile.env, key).cloned();
            own.or_else(|| std::env::var(key).ok())
        };
        Some(Self {
            target: Target::of(&profile.executable, &profile.args, env)?,
            mark: env_value(&profile.env, MARK)?.clone(),
            shell: OnceLock::new(),
        })
    }

    /// None before it has started.
    fn shell(&self) -> Option<&Shell> {
        if self.shell.get().is_none() {
            let _ = self.shell.set(self.target.find_shell(&self.mark)?);
        }
        self.shell.get()
    }

    pub(crate) fn has_started(&self) -> bool {
        self.shell().is_some()
    }

    /// The process that has the terminal, and its name. The name is None for the
    /// shell itself. None when nobody can tell.
    pub(crate) fn in_front(&self) -> Option<(i32, Option<String>)> {
        let shell = self.shell()?;
        let system = self.target.system().ok()?;
        let now = system.process(shell.process_id).ok()??;
        if now.started != shell.started || now.front <= 0 {
            return None;
        }
        if now.front == shell.process_id {
            return Some((now.front, None));
        }
        // The first program of several can have ended before the others.
        let first = system.process(now.front).ok()?;
        let name = first.map(|first| first.name).unwrap_or_default();
        Some((now.front, Some(name)))
    }

    /// Whether the shell waits for a command, within so many tenths of a second,
    /// and in which folder.
    pub(crate) fn prompt(&self, looks: u32) -> Option<(Prompt, Option<PathBuf>)> {
        let prompt = self.target.find_prompt(self.shell()?, looks)?;
        let folder = self.target.system().ok()?.to_windows(&prompt.folder);
        Some((prompt, folder))
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::*;
    use crate::claude::Place;

    fn system() -> System {
        System {
            root: PathBuf::from(r"\\wsl.localhost\Ubuntu\"),
            name: "Ubuntu".into(),
            drives: "/mnt/".into(),
            home: "/home/ada".into(),
            config: None,
            shell: None,
        }
    }

    #[test]
    fn a_missing_folder_counts_only_when_the_start_up_files_were_asked() {
        let folder = tempfile::tempdir().unwrap();
        let known = |shell: Option<&str>| {
            Arc::new(System {
                root: folder.path().to_path_buf(),
                shell: shell.map(str::to_owned),
                ..system()
            })
        };
        // They can name another folder.
        assert!(Place::in_system(known(None)).is_err());
        assert!(Place::in_system(known(Some("/bin/sh"))).unwrap().is_none());
        fs::create_dir_all(folder.path().join("home/ada/.claude/projects")).unwrap();
        for shell in [None, Some("/bin/sh")] {
            assert!(Place::in_system(known(shell)).unwrap().is_some());
        }
    }

    fn words(args: &[&str]) -> Vec<String> {
        args.iter().map(|arg| (*arg).to_owned()).collect()
    }

    #[test]
    fn knows_the_profiles_that_open_linux() {
        let known = |executable, args: &[&str]| system_args(executable, &words(args));
        let wsl = r"C:\Windows\System32\wsl.exe";
        let ubuntu = words(&["-d", "Ubuntu"]);
        assert_eq!(known(wsl, &["-d", "Ubuntu"]), Some(ubuntu));
        assert_eq!(known("WSL", &[]), Some(vec![]));
        assert_eq!(
            known("wsl.exe", &["~", "--user", "ada", "--cd", "/tmp"]),
            Some(words(&["--user", "ada"]))
        );
        for other in [&["-d"][..], &["-e", "htop"], &["--shutdown"], &["ls"]] {
            assert_eq!(known(wsl, other), None, "{other:?}");
        }
        assert_eq!(known("cmd.exe", &[]), None);
    }

    #[test]
    fn keeps_to_the_system_that_was_the_default_one() {
        let default = || Some("Ubuntu".to_owned());
        assert_eq!(
            with_system(&words(&["~", "-u", "ada"]), default),
            Some(words(&["~", "-u", "ada", "-d", "Ubuntu"]))
        );
        for named in [&["-d", "Debian"], &["--distribution", "Debian"]] {
            assert_eq!(with_system(&words(named), default), None);
        }
        assert_eq!(with_system(&[], || None), None);
    }

    #[test]
    fn a_system_that_falls_silent_keeps_what_it_has_said() {
        let now = Instant::now();
        let mut known = Known {
            system: None,
            ask_at: Some(now),
        };
        known.look(|| None);
        assert!(known.system.is_none());
        known.look(|| panic!("it was asked just now"));
        known.ask_at = Some(now);
        known.look(|| Some(system()));
        assert!(known.ask_at.is_some_and(|at| at > now), "not all is known");
        known.ask_at = Some(now);
        known.look(|| None);
        assert_eq!(known.system.as_deref(), Some(&system()));
        known.ask_at = Some(now);
        let all = System {
            shell: Some("/bin/zsh".into()),
            ..system()
        };
        known.look(|| Some(all.clone()));
        assert_eq!(known.system.as_deref(), Some(&all));
        known.look(|| panic!("there is nothing more to know"));
    }

    #[test]
    fn asks_with_the_variables_that_a_terminal_passes_on() {
        let env = HashMap::from([
            ("WSLENV", "CLAUDE_CONFIG_DIR/p:TERMINUS_SHELL/u:MISSING"),
            ("CLAUDE_CONFIG_DIR", r"C:\claude"),
            ("TERMINUS_SHELL", "x"),
            ("OTHER", "y"),
        ]);
        let passed_on = passed_on(|key| env.get(key).map(|value| (*value).to_owned()));
        let expected = [
            ("CLAUDE_CONFIG_DIR", r"C:\claude"),
            ("WSLENV", "CLAUDE_CONFIG_DIR/p:MISSING"),
        ];
        assert_eq!(
            passed_on,
            expected.map(|(name, value)| (name.to_owned(), value.to_owned()))
        );
    }

    #[test]
    fn names_folders_as_the_other_side_does() {
        let system = system();
        for (linux, windows) in [
            ("/mnt/c/Development/shop", r"C:\Development\shop"),
            ("/mnt/d", r"D:\"),
            ("/home/ada/a b", r"\\wsl.localhost\Ubuntu\home\ada\a b"),
            ("/mnt/wsl/x", r"\\wsl.localhost\Ubuntu\mnt\wsl\x"),
        ] {
            let path = PathBuf::from(windows);
            assert_eq!(system.to_windows(linux), Some(path.clone()), "{linux}");
            assert_eq!(system.to_linux(&path).as_deref(), Some(linux), "{windows}");
        }
        let linux = |path: &str| system.to_linux(Path::new(path));
        assert_eq!(linux(r"\\?\C:\shop").as_deref(), Some("/mnt/c/shop"));
        assert_eq!(linux(r"\\?\UNC\wsl$\ubuntu\srv").as_deref(), Some("/srv"));
        assert_eq!(linux(r"\\wsl.localhost\Debian\srv"), None);
        assert_eq!(linux(r"\\server\share"), None);
        for linux in ["//server/share", "///server/share"] {
            let here = PathBuf::from(r"\\wsl.localhost\Ubuntu\server\share");
            assert_eq!(system.to_windows(linux), Some(here), "{linux}");
        }
        assert_eq!(system.to_windows("shop"), None);
        for elsewhere in [r"/a\..\b", "/mnt/c/shop/../../x", "/.."] {
            assert_eq!(system.to_windows(elsewhere), None, "{elsewhere}");
        }
        assert!(system.to_windows("/srv/a..b/...").is_some());
        assert_eq!(
            system.claude_config(),
            Some(PathBuf::from(r"\\wsl.localhost\Ubuntu\home\ada\.claude"))
        );
    }

    #[test]
    #[ignore = "needs WSL"]
    fn asks_the_system_that_wsl_opens_by_itself() {
        let target = Target::of("wsl.exe", &[], |_| None).unwrap();
        assert_eq!(target.args[0], "-d");
        let system = target.system().unwrap();
        assert_eq!(system.name, target.args[1]);
        assert!(target.is_awake());
        assert!(system.shell.is_some() && system.home().is_some());
        let nowhere = Target::of("wsl.exe", &words(&["-d", "no-such-system"]), |_| None);
        let nowhere = nowhere.unwrap();
        assert!(!nowhere.is_awake());
        assert!(matches!(nowhere.system(), Err(AppError::WslNoAnswer)));
    }

    #[test]
    fn marks_only_shells_in_linux_and_each_in_another_way() {
        let mut profile = ResolvedProfile {
            executable: "cmd.exe".into(),
            args: vec![],
            env: HashMap::from([("WSLENV".into(), "GOPATH/l".into())]),
            cwd: PathBuf::from(r"C:\"),
        };
        mark(&mut profile);
        assert!(Here::of(&profile).is_none());
        profile.executable = "wsl.exe".into();
        mark(&mut profile);
        let first = Here::of(&profile).unwrap().mark;
        mark(&mut profile);
        let second = Here::of(&profile).unwrap().mark;
        assert_ne!(first, second);
        assert!(is_own(&first) && is_own(&second) && !is_own("x"));
        assert_eq!(profile.env["WSLENV"], "GOPATH/l:TERMINUS_SHELL/u");
    }
}
