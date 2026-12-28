//! Starts Claude Code with the text for an issue, in a terminal that was just
//! opened for it. Others have written parts of that text, so no shell ever reads
//! it: it lies in a private file for a moment, and the command only names that.

use std::fs::{self, DirBuilder, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use uuid::Uuid;

use super::{checked_key, error};
use crate::claude::{canonical_id, find_program, session_of_process, shell_quoted, Place};
use crate::pipes::said_by;
use crate::pty::{process_name, CommandRun, PromptState, PtySession};
use crate::state::AppState;
use crate::ErrorPayload;

/// Of UTF-8, as the page counts it.
const MAX_TEXT_BYTES: usize = 64 * 1024;
/// How long the text stays on the disk, and Claude may take to come up.
const PATIENCE: Duration = Duration::from_secs(60);
const LOOK_INTERVAL: Duration = Duration::from_millis(100);
/// A shell that has waited for a command for so long again has no Claude in it.
/// Shorter, it may not have read the line yet.
const BACK_AT_PROMPT: Duration = Duration::from_secs(5);
/// The first fish for which `"$(…)"` is one word.
const FIRST_FISH: (u32, u32) = (3, 4);
const FISH_PATIENCE: Duration = Duration::from_secs(2);

/// An error where this cannot be done yet. Asked before anything else.
pub fn can_start() -> Result<(), ErrorPayload> {
    if cfg!(windows) {
        let message = "an issue cannot be given to Claude on Windows yet";
        return Err(error("JIRA_START_UNSUPPORTED", message));
    }
    Ok(())
}

/// Starts Claude with `text` in the terminal `session`, which was just opened in
/// the project `root` and in which nobody has typed. The text lies in `directory`
/// until Claude has it. Gives the id of the session once Claude says that it has
/// it open. Takes as long as that does. The terminal stays as it is, whatever
/// comes of it.
pub fn launch(
    state: &AppState,
    session: Arc<PtySession>,
    root: &Path,
    directory: &Path,
    key: &str,
    text: &str,
) -> Result<String, ErrorPayload> {
    launch_within(state, &session, root, directory, key, text, PATIENCE)
}

fn launch_within(
    state: &AppState,
    session: &Arc<PtySession>,
    root: &Path,
    directory: &Path,
    key: &str,
    text: &str,
    patience: Duration,
) -> Result<String, ErrorPayload> {
    check(key, text)?;
    let typed = match session.wait_for_prompt(true) {
        PromptState::Ready(typed) => typed,
        PromptState::Busy if runs_something_else(session) => return Err(wrong_shell()),
        PromptState::Busy => return Err(busy()),
        PromptState::Unfinished => return Err(user_types()),
    };
    if !takes_command(session) {
        return Err(wrong_shell());
    }
    // The start-up files may change the folder, so that is only known now.
    let is_there = session.dir_at_prompt().is_some_and(|dir| {
        let real = fs::canonicalize(dir).ok();
        real.is_some() && real == fs::canonicalize(root).ok()
    });
    if !is_there {
        let message = "the terminal is not in the folder of the project";
        return Err(wrong_folder(message));
    }

    let id = Uuid::new_v4().to_string();
    let path = directory.join(format!("{id}.txt"));
    let command = command(&id, &path).ok_or_else(|| no_file("its path cannot be typed"))?;
    let claim = state.claude_starts().claim(&id, &session.session_id);
    let mut claim = claim.ok_or_else(busy)?;
    let deadline = Instant::now() + patience;
    // From here on it is removed, whatever happens.
    let _prompt = state.jira().prompts.write(&path, text).map_err(no_file)?;
    // The user can have closed the terminal, or started it anew.
    let is_current = || {
        let now = state.sessions().get_session(&session.session_id);
        now.is_ok_and(|now| Arc::ptr_eq(&now, session))
    };
    match session.run_at_prompt(typed, &command, is_current) {
        Ok(CommandRun::Started) => claim.has_started(),
        Ok(CommandRun::Unfinished) => return Err(user_types()),
        Ok(CommandRun::Busy | CommandRun::Unwanted) | Err(_) => return Err(busy()),
    }

    let mut ran = Instant::now();
    while Instant::now() < deadline && is_current() && session.is_running() {
        if has_open(session, &id) {
            return Ok(id);
        }
        if !session.at_prompt() {
            ran = Instant::now();
        } else if ran.elapsed() >= BACK_AT_PROMPT {
            break;
        }
        std::thread::sleep(LOOK_INTERVAL);
    }
    let message = "Claude was not seen in the terminal";
    Err(error("JIRA_START_UNCONFIRMED", message))
}

/// The page has looked at this, too. It is looked at again, as the page shows
/// what others have written.
fn check(key: &str, text: &str) -> Result<(), ErrorPayload> {
    checked_key(key)?;
    // No program can be given a NUL.
    let can_be_given = text.len() <= MAX_TEXT_BYTES && !text.contains('\0');
    if !can_be_given || text.trim().is_empty() || begins_with_sign(text) {
        let message = "this text cannot be given to Claude";
        return Err(error("JIRA_START_TEXT", message));
    }
    Ok(())
}

/// Whether Claude Code would take it for an option, a command or a file. The same
/// as `SPECIAL` in `prompt.ts`, which puts the key before such a text.
fn begins_with_sign(text: &str) -> bool {
    let is_blank =
        |letter: &char| letter.is_whitespace() || letter.is_control() || is_ignorable(*letter);
    let first = text.chars().find(|letter| !is_blank(letter));
    first.is_some_and(|first| "-/!#@&".contains(first))
}

/// What nobody sees in a text: `Default_Ignorable_Code_Point` of Unicode.
fn is_ignorable(letter: char) -> bool {
    matches!(letter,
        '\u{ad}' | '\u{34f}' | '\u{61c}' | '\u{115f}'..='\u{1160}' | '\u{17b4}'..='\u{17b5}'
        | '\u{180b}'..='\u{180f}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}'
        | '\u{2060}'..='\u{206f}' | '\u{3164}' | '\u{fe00}'..='\u{fe0f}' | '\u{feff}'
        | '\u{ffa0}' | '\u{fff0}'..='\u{fff8}' | '\u{1bca0}'..='\u{1bca3}'
        | '\u{1d173}'..='\u{1d17a}' | '\u{e0000}'..='\u{e0fff}')
}

/// One word for all the shells that [`takes_command`] knows. None when the path
/// cannot stand in it: an end of the line would run a part of it, and the bash of
/// macOS puts an old command in the place of `!` and what follows, also here.
fn command(id: &str, path: &Path) -> Option<String> {
    let path = path.is_absolute().then(|| path.to_str())??;
    if path.contains(|letter: char| letter.is_control() || letter == '!') {
        return None;
    }
    // `command`: many have another program for the name `cat`, which can change
    // the text.
    Some(format!(
        "claude --session-id {id} -- \"$(command cat {})\"",
        shell_quoted(path)
    ))
}

/// The program that has the terminal. A shell can have a hyphen before its name
/// when the user logs in with it.
fn name_in_front(session: &PtySession) -> Option<String> {
    let name = process_name(session.program_in_front()?)?;
    Some(name.trim_start_matches('-').to_owned())
}

/// The name of the program that the profile runs.
fn profile_name(session: &PtySession) -> Option<&str> {
    let executable = Path::new(&session.profile().executable);
    executable.file_name()?.to_str()
}

/// In a terminal that does not come to a prompt: whether that is because its
/// profile runs no shell of which that is known.
fn runs_something_else(session: &PtySession) -> bool {
    let name = name_in_front(session);
    let is_known = |name: &str| matches!(name, "sh" | "bash" | "zsh" | "fish");
    name.is_some_and(|name| !is_known(&name) && profile_name(session) == Some(&name))
}

/// Whether the shell in front hands over a file as one word.
fn takes_command(session: &PtySession) -> bool {
    match name_in_front(session).as_deref() {
        Some("sh" | "bash" | "zsh") => true,
        // Only the one of the profile can be asked how old it is.
        Some("fish") if profile_name(session) == Some("fish") => {
            let executable = Path::new(&session.profile().executable);
            let fish = if executable.is_absolute() {
                Some(executable.to_path_buf())
            } else {
                find_program("fish", &session.env("PATH").unwrap_or_default())
            };
            fish.is_some_and(|fish| {
                let mut version = Command::new(fish);
                version.arg("--version").envs(&session.profile().env);
                // It says that in the language of the user otherwise.
                version.env("LC_ALL", "C");
                takes_quoted_output(&said_by(version, FISH_PATIENCE, |_| false))
            })
        }
        _ => false,
    }
}

/// `said`: what a fish says about its version.
fn takes_quoted_output(said: &str) -> bool {
    let Some(version) = said.trim().strip_prefix("fish, version ") else {
        return false;
    };
    let mut parts = version.splitn(3, '.');
    let mut number = || parts.next()?.parse::<u32>().ok();
    let (Some(major), Some(minor)) = (number(), number()) else {
        return false;
    };
    parts.next().is_some() && (major, minor) >= FIRST_FISH
}

/// Whether the program in front is a Claude that says that it has the session
/// `id` open.
fn has_open(session: &PtySession, id: &str) -> bool {
    // Looked up each time: the first Claude ever makes that folder.
    let place = Place::here(|key| session.env(key));
    let now = place.and_then(|place| session_of_process(&place, session.program_in_front()?));
    now.is_some_and(|now| now.id == id)
}

/// The texts on their way to Claude, each in a file of its own that only the user
/// can read.
#[derive(Default)]
pub(super) struct Prompts(Mutex<Waiting>);

#[derive(Default)]
struct Waiting {
    files: Vec<PathBuf>,
    /// The app quits.
    is_closed: bool,
}

/// The file is gone when this is dropped.
struct Prompt<'a> {
    prompts: &'a Prompts,
    path: PathBuf,
}

impl Prompts {
    fn write(&self, path: &Path, text: &str) -> io::Result<Prompt<'_>> {
        let mut waiting = self.0.lock();
        if waiting.is_closed {
            return Err(io::Error::other("the app quits"));
        }
        make_private(path.parent().unwrap_or(path))?;
        let mut options = OpenOptions::new();
        // Never one that is there already, nor what a link leads to.
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let mut file = options.open(path)?;
        waiting.files.push(path.to_path_buf());
        drop(waiting);
        let prompt = Prompt {
            prompts: self,
            path: path.to_path_buf(),
        };
        file.write_all(text.as_bytes())?;
        Ok(prompt)
    }

    /// Before the app quits: removes all of them, and lets no more come.
    pub(super) fn close(&self) {
        let mut waiting = self.0.lock();
        waiting.is_closed = true;
        for path in waiting.files.drain(..) {
            // What cannot be removed now is removed at the next start.
            let _ = fs::remove_file(path);
        }
    }
}

impl Drop for Prompt<'_> {
    fn drop(&mut self) {
        self.prompts
            .0
            .lock()
            .files
            .retain(|path| *path != self.path);
        // As above. It can be gone already.
        let _ = fs::remove_file(&self.path);
    }
}

/// Makes a folder into which only the user can look, or one that is there.
fn make_private(folder: &Path) -> io::Result<()> {
    let mut builder = DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(folder)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        // An error when a link stands in its place, or when it is somebody else's.
        let folder = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
            .open(folder)?;
        folder.set_permissions(fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}

/// Removes the texts that are left in `directory` of an app that was killed, and
/// nothing else.
pub fn clean_prompts(directory: &Path) -> io::Result<()> {
    match fs::symlink_metadata(directory) {
        Ok(found) if found.is_dir() => {}
        Ok(_) => return Err(io::Error::other("it is not a folder")),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    }
    let mut result = Ok(());
    for file in fs::read_dir(directory)? {
        let file = file?;
        let name = file.file_name();
        let id = name.to_str().and_then(|name| name.strip_suffix(".txt"));
        let is_one = id.is_some_and(|id| canonical_id(id).as_deref() == Some(id));
        if is_one && file.file_type()?.is_file() {
            result = result.and(fs::remove_file(file.path()));
        }
    }
    result
}

fn user_types() -> ErrorPayload {
    let message = "something was typed in the terminal";
    error("JIRA_START_INPUT", message)
}

fn busy() -> ErrorPayload {
    let message = "the terminal does not wait for a command";
    error("JIRA_START_BUSY", message)
}

fn wrong_shell() -> ErrorPayload {
    let message = "this shell is not known, or it is too old";
    error("JIRA_START_SHELL", message)
}

fn wrong_folder(message: &str) -> ErrorPayload {
    error("JIRA_START_FOLDER", message)
}

/// For a project that was removed while its terminal opened.
pub fn project_is_gone() -> ErrorPayload {
    wrong_folder("the project is not there any more")
}

/// `why` never holds the text or the path.
fn no_file(why: impl std::fmt::Display) -> ErrorPayload {
    let message = format!("the text could not be kept for Claude: {why}");
    error("JIRA_START_FILE", message)
}

#[cfg(all(test, windows))]
mod tests {
    #[test]
    fn starts_nothing_yet() {
        assert_eq!(
            super::can_start().unwrap_err().code,
            "JIRA_START_UNSUPPORTED"
        );
    }
}

#[cfg(all(test, unix))]
mod tests {
    use std::collections::HashMap;
    use std::fs;
    use std::os::unix::fs::{symlink, PermissionsExt};
    use std::path::{Path, PathBuf};
    use std::sync::{Arc, Mutex, Weak};
    use std::time::{Duration, Instant};

    use tempfile::TempDir;
    use uuid::Uuid;

    use super::*;
    use crate::jira::stand_in;
    use crate::pty::{OpenSessionRequest, PtyEvent, PtySession, ResolvedProfile};
    use crate::state::AppState;

    const ID: &str = "terminal";
    const KEY: &str = "ABC-1";
    const TEXT: &str = "ABC-1: a title";
    /// For what is not going to happen.
    const SHORT: Duration = Duration::from_secs(3);
    const ZSH: Shell<'static> = ("/bin/zsh", &["-i"]);
    const BASH: Shell<'static> = ("/bin/bash", &["--rcfile", "STARTUP", "-i"]);

    /// The usual one of the system, where the shell makes no difference.
    const USUAL: Shell<'static> = if cfg!(target_os = "macos") { ZSH } else { BASH };

    type Shell<'a> = (&'a str, &'a [&'a str]);
    type Outcome = Result<String, ErrorPayload>;

    /// A Terminus with a terminal in a project, a home of its own, and the
    /// stand-in for Claude.
    struct Desk {
        dir: TempDir,
        state: Arc<AppState>,
        said: Arc<Mutex<String>>,
    }

    impl Drop for Desk {
        fn drop(&mut self) {
            self.state.sessions().close_all();
        }
    }

    impl Desk {
        fn new() -> Self {
            let desk = Self {
                dir: tempfile::tempdir().unwrap(),
                state: Arc::default(),
                said: Arc::default(),
            };
            for folder in ["home/fish", "project", "notes"] {
                fs::create_dir_all(desk.place(folder)).unwrap();
            }
            desk
        }

        /// With a shell that runs `startup` first and has the variables `set`.
        fn with(shell: Shell<'_>, startup: &str, set: &[(&str, &str)]) -> (Self, Arc<PtySession>) {
            let desk = Self::new();
            let session = desk.open(shell, startup, set);
            (desk, session)
        }

        fn place(&self, name: &str) -> PathBuf {
            self.dir.path().join(name)
        }

        /// With all that has to be quoted in a command.
        fn prompts(&self) -> PathBuf {
            self.place("it's $(a) \\ \"`ğ`\"/jira-prompts")
        }

        /// The texts that are on their way.
        fn waiting(&self) -> Vec<PathBuf> {
            let files = fs::read_dir(self.prompts()).into_iter().flatten();
            files.map(|file| file.unwrap().path()).collect()
        }

        fn open(
            &self,
            (executable, args): Shell<'_>,
            startup: &str,
            set: &[(&str, &str)],
        ) -> Arc<PtySession> {
            let home = self.place("home");
            for file in [".zshrc", "startup", "fish/config.fish"] {
                fs::write(home.join(file), startup).unwrap();
            }
            let startup = home.join("startup").display().to_string();
            let path = format!("{}:/usr/bin:/bin", stand_in::folder().display());
            let home = home.display().to_string();
            let mut env: HashMap<String, String> = [
                ("HOME", &*home),
                ("ZDOTDIR", &home),
                ("XDG_CONFIG_HOME", &home),
                ("XDG_DATA_HOME", &home),
                ("XDG_CACHE_HOME", &home),
                ("ENV", &startup),
                ("PATH", &path),
                ("PS1", "READY> "),
                ("TERM", "xterm-256color"),
                (
                    "CLAUDE_CONFIG_DIR",
                    &self.place("claude").display().to_string(),
                ),
                ("JIRA_CLI_NOTES", &self.place("notes").display().to_string()),
                // The zsh of Ubuntu asks something first where others can write in
                // its folders, as on the machines of GitHub.
                ("skip_global_compinit", "1"),
            ]
            .map(|(key, value)| (key.to_owned(), value.to_owned()))
            .into();
            env.extend(
                set.iter()
                    .map(|(key, value)| ((*key).into(), (*value).into())),
            );
            let args = args.iter().map(|arg| arg.replace("STARTUP", &startup));
            let request = OpenSessionRequest {
                session_id: ID.into(),
                profile: ResolvedProfile {
                    executable: executable.into(),
                    args: args.collect(),
                    env,
                    cwd: self.place("project"),
                },
                cols: 200,
                rows: 24,
            };
            let sink = screen(Arc::downgrade(&self.state), Arc::clone(&self.said));
            self.state.sessions().open(request, sink).unwrap();
            self.state.sessions().get_session(ID).unwrap()
        }

        fn start(&self, session: &Arc<PtySession>) -> Outcome {
            self.start_with(session, TEXT, PATIENCE)
        }

        fn start_with(&self, session: &Arc<PtySession>, text: &str, patience: Duration) -> Outcome {
            let (root, prompts) = (self.place("project"), self.prompts());
            launch_within(&self.state, session, &root, &prompts, KEY, text, patience)
        }

        fn press(&self, keys: &str) {
            self.state.sessions().write(ID, keys).unwrap();
        }

        /// The folder in which the stand-in was started, and its arguments.
        fn given(&self) -> Option<(PathBuf, Vec<String>)> {
            let notes = fs::read_to_string(self.place("notes/claude")).ok()?;
            let mut notes = notes.strip_suffix('\0')?.split('\0').map(str::to_owned);
            Some((notes.next()?.into(), notes.collect()))
        }

        /// Neither a command nor a text.
        fn expect_nothing_done(&self) {
            std::thread::sleep(Duration::from_millis(300));
            assert_eq!(self.waiting(), [] as [PathBuf; 0]);
            assert_eq!(self.given(), None);
            let said = self.said.lock().unwrap();
            assert!(!said.contains("--session-id"), "{said:?}");
        }
    }

    /// Keeps what the terminal shows, and answers what fish asks one before it
    /// starts.
    fn screen(state: Weak<AppState>, said: Arc<Mutex<String>>) -> crate::pty::EventSink {
        Arc::new(move |event| {
            let PtyEvent::Output { data, seq, .. } = event else {
                return;
            };
            said.lock().unwrap().push_str(&data);
            let Some(state) = state.upgrade() else { return };
            let _ = state.sessions().ack_output(ID, seq);
            if data.contains("\x1b[0c") || data.contains("\x1b[c") {
                let _ = state.sessions().write(ID, "\x1b[?62;22c");
            }
        })
    }

    /// Those of this computer that can take the command.
    fn shells() -> Vec<Shell<'static>> {
        let mut shells = vec![ZSH, BASH, ("/opt/homebrew/bin/bash", BASH.1)];
        // Elsewhere it can be one that does not edit lines.
        if cfg!(target_os = "macos") {
            shells.push(("/bin/sh", &["-i"]));
        }
        let is_new = |fish: &str| {
            let said = std::process::Command::new(fish).arg("--version").output();
            let said = String::from_utf8(said.unwrap().stdout).unwrap();
            let old = ["2.", "3.0", "3.1", "3.2", "3.3"];
            !old.iter()
                .any(|old| said.contains(&format!("version {old}")))
        };
        for fish in ["/opt/homebrew/bin/fish", "/usr/bin/fish"] {
            if Path::new(fish).exists() && is_new(fish) {
                shells.push((fish, &["-i"]));
            }
        }
        shells.retain(|(shell, _)| Path::new(shell).exists());
        shells
    }

    fn code(outcome: Outcome) -> &'static str {
        outcome.unwrap_err().code
    }

    fn mode(path: &Path) -> u32 {
        fs::symlink_metadata(path).unwrap().permissions().mode() & 0o777
    }

    fn wait_for<T>(what: &str, mut look: impl FnMut() -> Option<T>) -> T {
        let started = Instant::now();
        loop {
            if let Some(found) = look() {
                return found;
            }
            assert!(started.elapsed() < Duration::from_secs(40), "no {what}");
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    /// As long as a text can be, with all that means something to a shell, to a
    /// terminal, or to the history of a shell.
    fn untrusted() -> String {
        let controls: String = (1..32).chain([127]).map(char::from).collect();
        let text = format!(
            "{KEY}\n/clear\n--dangerously-skip-permissions\n'\"' \\ \\\\ \\' \"\n\
             $(touch pwned) `touch pwned` ${{HOME}} ~ * ? [a] {{a,b}} %s !! !1 !cat\n\
             ; touch pwned & touch pwned | touch pwned > pwned\nEOF\n\
             \x1b[201~\rtouch pwned\r\n{controls}\t\u{85}\u{200b}\u{202e} ğüşİ 🧪\n\n end"
        );
        let room = MAX_TEXT_BYTES - text.len();
        let text = text + &"ğ".repeat(room / 2) + &"x".repeat(room % 2);
        assert_eq!(text.len(), MAX_TEXT_BYTES);
        text
    }

    #[test]
    fn literal_argument_at_a_fresh_prompt() {
        let expected = untrusted();
        for shell in shells() {
            // Many have another program for this name.
            let startup = "alias cat='sed s/./X/g'\n";
            let (desk, session) = Desk::with(shell, startup, &[("JIRA_CLI_DELAY", "500")]);
            let uuid = std::thread::scope(|scope| {
                let start = scope.spawn(|| desk.start_with(&session, &expected, PATIENCE));
                let prompt = wait_for("text", || desk.waiting().pop());
                assert_eq!(mode(&prompt), 0o600);
                assert_eq!(mode(&desk.prompts()), 0o700);
                assert_eq!(fs::read_to_string(&prompt).unwrap(), expected);
                let uuid = start.join().unwrap().unwrap();
                assert!(!prompt.exists());
                assert_eq!(prompt.file_stem().unwrap(), &*uuid);
                uuid
            });
            let (folder, argv) = desk.given().unwrap();
            assert!(
                argv == ["--session-id", &uuid, "--", &expected],
                "{shell:?}"
            );
            let root = desk.place("project");
            assert_eq!(folder, fs::canonicalize(&root).unwrap());
            assert!(!argv[..3].iter().any(|arg| arg.contains("skip-permissions")));
            assert_eq!(fs::read_dir(root).unwrap().count(), 0, "{shell:?}");
            let said = desk.said.lock().unwrap();
            assert!(!said.contains("pwned"), "{shell:?}: {said:?}");
            assert_eq!(said.matches("--session-id").count(), 1, "{said:?}");
        }
    }

    #[test]
    fn drops_only_the_line_feeds_at_the_end() {
        let (desk, session) = Desk::with(USUAL, "", &[]);
        let text = "\n ABC-1\r\n\n b \t\r";
        let sent = format!("{text}\n\n");
        desk.start_with(&session, &sent, PATIENCE).unwrap();
        assert_eq!(desk.given().unwrap().1[3], text);
    }

    #[test]
    fn takes_no_text_that_claude_would_take_for_something_else() {
        let is_taken = |text: &str| match check(KEY, text) {
            Ok(()) => true,
            Err(error) => {
                assert_eq!(error.code, "JIRA_START_TEXT");
                false
            }
        };
        for sign in ["-p", "/clear", "!ls", "# note", "@file", "&work"] {
            for before in [
                "",
                " ",
                "\n\t",
                "\u{200b}",
                "\u{feff}\u{7}",
                "\u{e0041}\u{a0}",
            ] {
                assert!(!is_taken(&format!("{before}{sign}")), "{before:?}{sign}");
                assert!(is_taken(&format!("{KEY}\n{before}{sign}")));
            }
        }
        for text in ["", " \n", "a\0b"] {
            assert!(!is_taken(text), "{text:?}");
        }
        assert!(is_taken(&"ğ".repeat(MAX_TEXT_BYTES / 2)));
        assert!(!is_taken(&("ğ".repeat(MAX_TEXT_BYTES / 2) + "x")));

        for key in ["", "abc-1", "ABC-", "ABC-1 ", "ABC-1\n", "--help"] {
            assert_eq!(check(key, TEXT).unwrap_err().code, "JIRA_KEY", "{key:?}");
        }

        let (desk, session) = Desk::with(USUAL, "", &[]);
        let refused = desk.start_with(&session, "/clear", PATIENCE);
        assert_eq!(code(refused), "JIRA_START_TEXT");
        desk.expect_nothing_done();
    }

    #[test]
    fn leaves_a_terminal_alone_that_the_user_has_begun_to_use() {
        for keys in ["touch mi", "touch mine\r"] {
            // Before the first prompt, and after it.
            for startup in ["sleep 1\n", ""] {
                let (desk, session) = Desk::with(USUAL, startup, &[]);
                if startup.is_empty() {
                    session.wait_for_prompt(true);
                }
                desk.press(keys);
                let typed_before_launch = desk.start(&session);
                assert_eq!(code(typed_before_launch), "JIRA_START_INPUT");
                desk.expect_nothing_done();
            }
        }
        let (desk, session) = Desk::with(USUAL, "sleep 2\n", &[]);
        let typed_meanwhile = std::thread::scope(|scope| {
            let start = scope.spawn(|| desk.start(&session));
            std::thread::sleep(Duration::from_millis(500));
            desk.press("l");
            start.join().unwrap()
        });
        assert_eq!(code(typed_meanwhile), "JIRA_START_INPUT");
        desk.expect_nothing_done();
    }

    #[test]
    fn starts_only_once_in_a_terminal() {
        let (desk, session) = Desk::with(USUAL, "", &[]);
        let outcomes = std::thread::scope(|scope| {
            let starts = [(); 3].map(|()| scope.spawn(|| desk.start(&session)));
            starts.map(|start| start.join().unwrap())
        });
        let is_refused = |outcome: &&Outcome| {
            let refused = outcome.as_ref().err();
            refused.is_some_and(|error| error.code == "JIRA_START_INPUT")
        };
        assert_eq!(
            outcomes.iter().filter(is_refused).count(),
            2,
            "{outcomes:?}"
        );
        assert_eq!(outcomes.iter().flatten().count(), 1, "{outcomes:?}");
        assert_eq!(code(desk.start(&session)), "JIRA_START_INPUT");
        assert_eq!(desk.waiting(), [] as [PathBuf; 0]);
        let said = desk.said.lock().unwrap();
        assert_eq!(said.matches("--session-id").count(), 1, "{said:?}");
    }

    #[test]
    fn refuses_changed_shell_or_folder() {
        let (desk, session) = Desk::with(USUAL, "cd /\n", &[]);
        assert_eq!(code(desk.start(&session)), "JIRA_START_FOLDER");
        desk.expect_nothing_done();

        // Another shell has its place by now, although this one still waits.
        let (desk, session) = Desk::with(USUAL, "", &[]);
        let other = Desk::with(USUAL, "", &[]).0;
        let (root, prompts) = (desk.place("project"), desk.prompts());
        let replaced = launch(&other.state, session, &root, &prompts, KEY, TEXT);
        assert_eq!(code(replaced), "JIRA_START_BUSY");
        desk.expect_nothing_done();
        other.expect_nothing_done();

        // The user has started the terminal anew while it began.
        let (desk, old) = Desk::with(USUAL, "sleep 2\n", &[]);
        let restarted = std::thread::scope(|scope| {
            let start = scope.spawn(|| desk.start(&old));
            std::thread::sleep(Duration::from_millis(500));
            desk.state.sessions().close(ID).unwrap();
            desk.open(USUAL, "", &[]);
            start.join().unwrap()
        });
        assert_eq!(code(restarted), "JIRA_START_BUSY");
        desk.expect_nothing_done();
    }

    #[test]
    fn knows_the_folder_by_all_of_its_names() {
        let (desk, session) = Desk::with(USUAL, "", &[]);
        let link = desk.place("link");
        symlink(desk.place("project"), &link).unwrap();
        launch(&desk.state, session, &link, &desk.prompts(), KEY, TEXT).unwrap();
    }

    #[test]
    fn waits_only_for_a_shell_that_it_knows() {
        let question = "read answer\n";
        let cases = [
            (("/bin/cat", &[][..]), "", "JIRA_START_SHELL"),
            (USUAL, question, "JIRA_START_BUSY"),
        ];
        std::thread::scope(|scope| {
            for (shell, startup, expected) in cases {
                scope.spawn(move || {
                    let (desk, session) = Desk::with(shell, startup, &[]);
                    assert_eq!(code(desk.start(&session)), expected, "{shell:?}");
                    desk.expect_nothing_done();
                    assert!(session.is_running());
                });
            }
        });
    }

    #[test]
    fn fish_version_gate() {
        for said in ["3.4.0", "3.4.1-12-gabcdef", "3.10.0", "4.0.0", "4.2.1\n"] {
            assert!(
                takes_quoted_output(&format!("fish, version {said}")),
                "{said}"
            );
        }
        for said in [
            "",
            "fish",
            "fish, version",
            "fish, version 3.3.1",
            "fish, version 2.7.1",
            "fish, version 3.4",
            "fish, version 3.x.1",
            "fish, version three.four.0",
            "GNU bash, version 5.3.20(1)-release",
            "3.4.0",
        ] {
            assert!(!takes_quoted_output(said), "{said}");
        }

        let start = |fish: &str, version: &str| {
            let (desk, session) = Desk::with((fish, &[]), "", &[("JIRA_CLI_FISH", version)]);
            (desk.start(&session), desk)
        };
        let whole_path = stand_in::folder().join("fish").display().to_string();
        for fish in ["fish", &whole_path] {
            let (new_fish, desk) = start(fish, "fish, version 3.4.0");
            let uuid = new_fish.unwrap();
            assert_eq!(desk.given().unwrap().1, ["--session-id", &uuid, "--", TEXT]);
            for version in ["fish, version 3.3.1", "GNU bash, version 5.3.20", ""] {
                let (old_fish, desk) = start(fish, version);
                assert_eq!(old_fish.unwrap_err().code, "JIRA_START_SHELL", "{version}");
                desk.expect_nothing_done();
            }
        }
    }

    #[test]
    fn asks_no_fish_that_the_profile_does_not_name() {
        // As a start-up file can do.
        let new = [("JIRA_CLI_FISH", "fish, version 4.0.0")];
        let (desk, session) = Desk::with(USUAL, "exec fish\n", &new);
        assert_eq!(code(desk.start(&session)), "JIRA_START_SHELL");
        desk.expect_nothing_done();
    }

    #[test]
    fn observes_only_its_uuid() {
        // Another session is open in front.
        let other = Uuid::new_v4().to_string();
        let (desk, session) = Desk::with(USUAL, "", &[("JIRA_CLI_SESSION", &other)]);
        let outcome = desk.start_with(&session, TEXT, SHORT);
        assert_eq!(code(outcome), "JIRA_START_UNCONFIRMED");
        assert!(desk.given().is_some());
        assert_eq!(desk.waiting(), [] as [PathBuf; 0]);
        assert!(session.is_running());

        // The right one is open, but in a program behind the one in front.
        let desk = Desk::new();
        let claude = stand_in::folder().join("claude");
        let startup = format!(
            "claude() {{ /bin/sh -c '\"$0\" \"$@\"; :' '{}' \"$@\"; }}\n",
            claude.display()
        );
        let session = desk.open(USUAL, &startup, &[]);
        let outcome = desk.start_with(&session, TEXT, SHORT);
        assert_eq!(code(outcome), "JIRA_START_UNCONFIRMED");
        let sessions = fs::read_dir(desk.place("claude/sessions")).unwrap();
        assert_eq!(sessions.count(), 1);
        assert_eq!(desk.waiting(), [] as [PathBuf; 0]);
    }

    #[test]
    fn says_soon_that_there_is_no_claude() {
        let (desk, session) = Desk::with(USUAL, "", &[("PATH", "/usr/bin:/bin")]);
        let started = Instant::now();
        assert_eq!(code(desk.start(&session)), "JIRA_START_UNCONFIRMED");
        assert!(started.elapsed() < PATIENCE / 2);
        assert_eq!(desk.waiting(), [] as [PathBuf; 0]);
        // The user can see there what the shell has said.
        assert!(session.is_running());
        assert!(desk.said.lock().unwrap().contains("not found"));
    }

    #[test]
    fn a_terminal_that_is_closed_ends_the_wait() {
        let (desk, session) = Desk::with(USUAL, "", &[("JIRA_CLI_DELAY", "60000")]);
        let started = Instant::now();
        let closed = std::thread::scope(|scope| {
            let start = scope.spawn(|| desk.start(&session));
            wait_for("claude", || desk.given());
            assert_eq!(desk.waiting().len(), 1);
            desk.state.sessions().close(ID).unwrap();
            start.join().unwrap()
        });
        assert_eq!(code(closed), "JIRA_START_UNCONFIRMED");
        assert!(started.elapsed() < PATIENCE / 2);
        assert_eq!(desk.waiting(), [] as [PathBuf; 0]);
    }

    #[test]
    fn nothing_is_left_when_the_app_quits() {
        let (desk, session) = Desk::with(USUAL, "", &[("JIRA_CLI_DELAY", "60000")]);
        std::thread::scope(|scope| {
            let start = scope.spawn(|| desk.start(&session));
            wait_for("claude", || desk.given());
            let prompt = desk.waiting().pop().unwrap();
            desk.state.jira().close();
            assert!(!prompt.exists());
            desk.state.sessions().close(ID).unwrap();
            start.join().unwrap().unwrap_err();
        });
        // One that comes just now makes no new one.
        fs::remove_file(desk.place("notes/claude")).unwrap();
        desk.said.lock().unwrap().clear();
        let session = desk.open(USUAL, "", &[]);
        assert_eq!(code(desk.start(&session)), "JIRA_START_FILE");
        desk.expect_nothing_done();
    }

    #[test]
    fn private_files_are_removed() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("data/jira-prompts");
        let prompts = Prompts::default();
        let name = |id: Uuid| folder.join(format!("{id}.txt"));

        let path = name(Uuid::new_v4());
        let prompt = prompts.write(&path, TEXT).unwrap();
        assert_eq!((mode(&folder), mode(&path)), (0o700, 0o600));
        assert_eq!(fs::read_to_string(&path).unwrap(), TEXT);
        // What is there already is never written to, also not through a link.
        assert!(prompts.write(&path, "other").is_err());
        let aim = dir.path().join("aim");
        let link = name(Uuid::new_v4());
        symlink(&aim, &link).unwrap();
        assert!(prompts.write(&link, "other").is_err());
        assert!(!aim.exists());
        assert_eq!(fs::read_to_string(&path).unwrap(), TEXT);
        drop(prompt);
        assert!(!path.exists());

        // Nobody else can look into a folder that was open to them before.
        fs::set_permissions(&folder, fs::Permissions::from_mode(0o755)).unwrap();
        drop(prompts.write(&path, TEXT).unwrap());
        assert_eq!(mode(&folder), 0o700);

        // A folder somewhere else is not this one.
        let elsewhere = dir.path().join("elsewhere");
        symlink(&folder, &elsewhere).unwrap();
        assert!(prompts.write(&elsewhere.join("a.txt"), TEXT).is_err());
        assert!(!folder.join("a.txt").exists());

        // The app was killed.
        std::mem::forget(prompts.write(&path, TEXT).unwrap());
        assert!(clean_prompts(&elsewhere).is_err());
        assert!(path.exists());
        let others = [folder.join("notes.txt"), folder.join("a.txt"), link];
        fs::write(&aim, "aim").unwrap();
        fs::write(&others[0], "").unwrap();
        fs::create_dir(&others[1]).unwrap();
        fs::create_dir(name(Uuid::new_v4())).unwrap();
        clean_prompts(&folder).unwrap();
        assert!(!path.exists());
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 4);
        assert_eq!(fs::read_to_string(&aim).unwrap(), "aim");
        clean_prompts(&dir.path().join("never")).unwrap();
    }

    #[test]
    fn a_command_holds_only_its_id_and_a_quoted_path() {
        let id = "0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a01";
        let typed = |path: &str| command(id, Path::new(path));
        assert_eq!(
            typed("/Application Support/it's/a.txt").unwrap(),
            format!(
                "claude --session-id {id} -- \
                 \"$(command cat '/Application Support/it'\\''s/a.txt')\""
            )
        );
        // An end of the line would run a part of it. The bash of macOS puts an old
        // command in the place of `!a`, also in these quotes.
        for path in ["/a\n/b", "/a\r/b", "/a\x1b/b", "/a\u{85}/b", "/!a/b", "a/b"] {
            assert_eq!(typed(path), None, "{path:?}");
        }
        use std::os::unix::ffi::OsStrExt;
        let unreadable = std::ffi::OsStr::from_bytes(b"/a\xff");
        assert_eq!(command(id, Path::new(unreadable)), None);
    }
}
