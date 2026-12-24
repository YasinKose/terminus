//! Linux inside Windows: the systems of `wsl.exe`. Their files can be read from
//! outside, also what they tell about their processes, and a few things are
//! asked with a short command.

use std::collections::HashMap;
use std::io::{ErrorKind, Read};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use uuid::Uuid;
use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

use crate::claude::shell_quoted;
use crate::platform::{env_value, set_env_value, without_verbatim_prefix};
use crate::pty::{FirstCommand, ResolvedProfile};

/// Tells which terminal a process belongs to. Every shell gets another one.
const MARK: &str = "TERMINUS_SHELL";
/// Names the variables that go along into Linux.
const PASSED_ON: &str = "WSLENV";
/// The system may have to start first, and then the shell of the user.
const START_PATIENCE: Duration = Duration::from_secs(20);
const PATIENCE: Duration = Duration::from_secs(5);
/// How long what a system told about itself counts, and that it told nothing.
const KNOWN_FOR: Duration = Duration::from_secs(5 * 60);
const UNKNOWN_FOR: Duration = Duration::from_secs(10);

/// Puts the shell of the user into `s`, and where Claude Code installs itself
/// into the PATH, as only some installers do.
const USER_SHELL: &str = r#"s=$(getent passwd "$(id -u)" 2>/dev/null | cut -d: -f7)
[ -x "$s" ] || s=${SHELL:-/bin/sh}
PATH=$PATH:$HOME/.local/bin:$HOME/.claude/local
export PATH
"#;

/// Which system a profile opens, and as whom.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) struct Target {
    program: String,
    args: Vec<String>,
}

impl Target {
    /// None for other programs, and with arguments that may do something else.
    pub(crate) fn of(executable: &str, args: &[String]) -> Option<Self> {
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
        Some(Self {
            program: executable.to_owned(),
            args: known,
        })
    }

    /// Runs `script` with sh, without a window.
    pub(crate) fn command(&self, script: &str) -> Command {
        let mut command = Command::new(&self.program);
        command
            .args(&self.args)
            .args(["--exec", "/bin/sh", "-c", script, "sh"])
            // Its own messages are in UTF-16 otherwise.
            .env("WSL_UTF8", "1")
            .current_dir(std::env::temp_dir())
            .creation_flags(CREATE_NO_WINDOW);
        command
    }

    /// Runs `line` in the shell of the user, so that it finds what a terminal
    /// finds. Only what `line` itself says is heard: start-up files can write
    /// anything, or read what is meant for it.
    pub(crate) fn command_as_user(&self, line: &str) -> Command {
        let line = shell_quoted(&format!("{line} <&3 >&4 2>&5"));
        self.command(&format!(
            "{USER_SHELL}exec 3<&0 4>&1 5>&2 </dev/null >/dev/null 2>&1\nexec \"$s\" -lic {line}"
        ))
    }

    /// Whether the shell of the terminal with this mark has started, and nothing
    /// runs in it. False when that cannot be told.
    pub(crate) fn runs_nothing(&self, mark: &str) -> bool {
        // What a shell starts has its mark, too, and so have the helpers that
        // some prompts leave behind. The shell itself is the first one of its
        // terminal, and was not started by any of the others, as in tmux.
        //
        // Between two programs of its start-up files it looks idle for a moment.
        const SCRIPT: &str = r#"idle() {
  shell=
  for file in $(grep -lsF "$1" /proc/[0-9]*/environ); do
    process=${file%/environ}; id=${process#/proc/}
    read -r line 2>/dev/null <"$process/stat" || continue
    stat=${line##*) }
    set -- "$1" $stat
    [ "$5" = "$id" ] && [ "$6" != 0 ] || continue
    grep -qsF "$1" "/proc/$3/environ" && continue
    [ "$7" = "$id" ] && [ -z "$shell" ] || return 1
    shell=$process
  done
  [ -n "$shell" ] || return 1
  case $(cat "$shell/comm") in sh|dash|ash|ksh|bash|zsh|fish|nu) ;; *) return 1 ;; esac
  children=$(cat "$shell"/task/*/children) && [ -z "$children" ]
}
for look in 1 2 3; do
  idle "$1" || exit 1
  sleep 0.15
done
echo nothing"#;
        let mut command = self.command(SCRIPT);
        command.arg(format!("{MARK}={mark}"));
        said_by(command, PATIENCE).is_some_and(|said| said.trim() == "nothing")
    }

    /// What is known about the system. Starts it, if it does not run.
    pub(crate) fn system(&self) -> Option<Arc<System>> {
        type Known = Option<(Instant, Option<Arc<System>>)>;
        static SYSTEMS: OnceLock<Mutex<HashMap<Target, Arc<Mutex<Known>>>>> = OnceLock::new();
        let place = {
            let mut systems = SYSTEMS.get_or_init(Mutex::default).lock();
            Arc::clone(systems.entry(self.clone()).or_default())
        };
        // Held while it is asked: the others want the same answer.
        let mut known = place.lock();
        if let Some((at, system)) = known.as_ref() {
            let counts = if system.is_some() {
                KNOWN_FOR
            } else {
                UNKNOWN_FOR
            };
            if at.elapsed() < counts {
                return system.clone();
            }
        }
        let system = self.ask_system().map(Arc::new);
        *known = Some((Instant::now(), system.clone()));
        system
    }

    fn ask_system(&self) -> Option<System> {
        // In the shell of the user, whose files can name another folder. Before
        // that without it, should it not get that far.
        const TELL: &str = r#"printf 'system\n%s\n%s\n%s\n%s\n' "$WSL_DISTRO_NAME" "$HOME" "$CLAUDE_CONFIG_DIR" "$(wslpath -u 'C:\' 2>/dev/null)""#;
        let as_user = shell_quoted(&format!("exec /bin/sh -c {} >&4", shell_quoted(TELL)));
        let mut command = self.command(&format!(
            "{USER_SHELL}{TELL}\nexec 4>&1 >/dev/null 2>&1\n\"$s\" -lic {as_user}"
        ));
        command.stdin(Stdio::null());
        let said = said_by(command, START_PATIENCE)?;
        let lines: Vec<_> = said.lines().collect();
        let at = lines.iter().rposition(|line| *line == "system")?;
        let [name, home, config, drive] = *lines.get(at + 1..at + 5)? else {
            return None;
        };
        if name.is_empty() || name.contains(['\\', '/']) || !home.starts_with('/') {
            return None;
        }
        // Older versions of Windows only know the second one.
        let root = [r"\\wsl.localhost", r"\\wsl$"]
            .map(|host| PathBuf::from(format!(r"{host}\{name}\")))
            .into_iter()
            .find(|root| root.is_dir())?;
        let drives = drive.strip_suffix("c/").or(drive.strip_suffix('c'));
        Some(System {
            root,
            name: name.to_owned(),
            drives: drives.unwrap_or("/mnt/").to_owned(),
            home: home.to_owned(),
            config: Some(config.to_owned()).filter(|config| !config.trim().is_empty()),
        })
    }
}

/// None when it fails or takes too long.
fn said_by(mut command: Command, patience: Duration) -> Option<String> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut pipe = child.stdout.take()?;
    let (sender, said) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut text = String::new();
        let read = pipe.read_to_string(&mut text);
        let _ = sender.send(read.ok().map(|_| text));
    });
    let said = said.recv_timeout(patience).ok().flatten();
    if said.is_none() {
        // It can have ended by itself.
        let _ = child.kill();
    }
    let _ = child.wait();
    said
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
}

pub(crate) struct Process {
    pub name: String,
    parent: i32,
    /// When it began, as Claude Code notes it.
    pub started: String,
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
        if !path.starts_with('/') || path.contains(['\\', ':']) || path.contains(char::is_control) {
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
            Ok(stat) => Ok(parse_stat(&stat)),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }

    /// The mark of the terminal that a process runs in. Not what runs in tmux:
    /// that has the mark of the terminal where tmux was started once.
    pub(crate) fn mark_of(&self, process_id: i32) -> Option<String> {
        const MAX_PARENTS: usize = 32;
        let environ = std::fs::read(self.process_file(process_id, "environ")).ok()?;
        let mark = environ.split(|byte| *byte == 0).find_map(|variable| {
            let variable = std::str::from_utf8(variable).ok()?;
            variable.strip_prefix(MARK)?.strip_prefix('=')
        })?;
        let mut process = self.process(process_id).ok()??;
        for _ in 0..MAX_PARENTS {
            if process.parent <= 1 {
                return Some(mark.to_owned());
            }
            process = self.process(process.parent).ok()??;
            if ["tmux", "screen", "zellij"]
                .iter()
                .any(|known| process.name.to_ascii_lowercase().starts_with(known))
            {
                return None;
            }
        }
        None
    }
}

/// `921 (claude) S 874 …`; the name can have anything in it.
fn parse_stat(stat: &str) -> Option<Process> {
    let (start, rest) = stat.rsplit_once(')')?;
    let (_, name) = start.split_once('(')?;
    let fields: Vec<_> = rest.split_whitespace().collect();
    // Ended, and only its parent has not looked yet.
    if matches!(*fields.first()?, "Z" | "X") {
        return None;
    }
    Some(Process {
        name: name.to_owned(),
        parent: fields.get(1)?.parse().ok()?,
        started: (*fields.get(19)?).to_owned(),
    })
}

/// The start of all marks that this Terminus gives.
fn own_marks() -> &'static str {
    static OWN: OnceLock<String> = OnceLock::new();
    OWN.get_or_init(|| Uuid::new_v4().to_string())
}

pub(crate) fn is_own(mark: &str) -> bool {
    mark.starts_with(own_marks())
}

/// Gives the shell of a terminal a mark of its own, if it runs in Linux.
pub(crate) fn mark(profile: &mut ResolvedProfile) {
    if Target::of(&profile.executable, &profile.args).is_none() {
        return;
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

/// The system that a terminal runs in, and its mark there.
pub(crate) fn shell_in(profile: &ResolvedProfile) -> Option<(Target, String)> {
    let target = Target::of(&profile.executable, &profile.args)?;
    Some((target, env_value(&profile.env, MARK)?.clone()))
}

/// Goes to `folder`, as Linux names it, and then on with a session there. After
/// that the shell of the user waits for commands, as in a new terminal.
pub(crate) fn first_command(
    session_id: &str,
    folder: &str,
    cwd: PathBuf,
    skip_permissions: bool,
) -> FirstCommand {
    let mut resume = format!(
        "cd {} && claude --resume {session_id}",
        shell_quoted(folder)
    );
    if skip_permissions {
        resume.push_str(" --dangerously-skip-permissions");
    }
    // Start-up files can have changed the folder, so it goes there after them.
    let script = format!(
        "{USER_SHELL}\"$s\" -lic {}\nexec \"$s\" -l",
        shell_quoted(&resume)
    );
    FirstCommand {
        args: ["--exec", "/bin/sh", "-c", &script]
            .map(str::to_owned)
            .to_vec(),
        env: Vec::new(),
        cwd,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn system() -> System {
        System {
            root: PathBuf::from(r"\\wsl.localhost\Ubuntu\"),
            name: "Ubuntu".into(),
            drives: "/mnt/".into(),
            home: "/home/ada".into(),
            config: None,
        }
    }

    fn target(executable: &str, args: &[&str]) -> Option<Target> {
        let args: Vec<_> = args.iter().map(|arg| (*arg).to_owned()).collect();
        Target::of(executable, &args)
    }

    #[test]
    fn knows_the_profiles_that_open_linux() {
        let args = |executable, args: &[&str]| target(executable, args).map(|target| target.args);
        let wsl = r"C:\Windows\System32\wsl.exe";
        assert_eq!(
            args(wsl, &["-d", "Ubuntu"]),
            Some(vec!["-d".into(), "Ubuntu".into()])
        );
        assert_eq!(args("WSL", &[]), Some(vec![]));
        assert_eq!(
            args("wsl.exe", &["~", "--user", "ada", "--cd", "/tmp"]),
            Some(vec!["--user".into(), "ada".into()])
        );
        for other in [&["-d"][..], &["-e", "htop"], &["--shutdown"], &["ls"]] {
            assert_eq!(args(wsl, other), None, "{other:?}");
        }
        assert_eq!(args("cmd.exe", &[]), None);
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
        assert_eq!(system.to_windows(r"/a\..\b"), None);
        assert_eq!(
            system.claude_config(),
            Some(PathBuf::from(r"\\wsl.localhost\Ubuntu\home\ada\.claude"))
        );
    }

    #[test]
    fn reads_what_linux_tells_about_a_process() {
        let rest = "0 ".repeat(17);
        let process = parse_stat(&format!("7 (a) (b) S 5 {rest}49211 9")).unwrap();
        assert_eq!((&*process.name, process.parent), ("a) (b", 5));
        assert_eq!(process.started, "49211");
        assert!(parse_stat(&format!("7 (claude) Z 5 {rest}49211 9")).is_none());
        assert!(parse_stat("").is_none());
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
        assert!(shell_in(&profile).is_none());
        profile.executable = "wsl.exe".into();
        mark(&mut profile);
        let (_, first) = shell_in(&profile).unwrap();
        mark(&mut profile);
        let (_, second) = shell_in(&profile).unwrap();
        assert_ne!(first, second);
        assert!(is_own(&first) && is_own(&second) && !is_own("x"));
        assert_eq!(profile.env["WSLENV"], "GOPATH/l:TERMINUS_SHELL/u");
    }
}
