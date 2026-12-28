//! Starts Claude Code with the text for an issue, in a terminal that was just
//! opened for it. Others have written parts of that text, so no shell ever reads
//! it: it lies in a private file for a moment, and the command only names that. For
//! `claude` itself the text is an argument. While that runs, another account on the
//! same computer could read it in the list of processes.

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
use crate::pty::{
    process_name, CommandRun, PromptState, PtySession, TypedInput, UNASKED_PROMPT_WAIT,
};
use crate::state::AppState;
use crate::ErrorPayload;

/// Of UTF-8, as the page counts it.
const MAX_TEXT_BYTES: usize = 64 * 1024;
const PATIENCE: Patience = Patience {
    prompt: UNASKED_PROMPT_WAIT,
    text: Duration::from_secs(60),
    claude: Duration::from_secs(10 * 60),
    back_at_prompt: Duration::from_secs(5),
};
/// Longer than [`Patience::text`] with all that can come in between: after that, a
/// text is left over from an app that was killed.
pub const PROMPT_LIFE: Duration = Duration::from_secs(2 * 60);
/// Whether Claude is there, as long as its text is.
const LOOK_INTERVAL: Duration = Duration::from_millis(100);
/// After that. It asks the user something then, or it never comes.
const LATER_LOOK_INTERVAL: Duration = Duration::from_secs(1);
/// The first fish for which `"$(…)"` is one word.
const FIRST_FISH: (u32, u32) = (3, 4);
const FISH_PATIENCE: Duration = Duration::from_secs(2);

/// How long things may take. A test cannot wait for minutes.
#[derive(Clone, Copy)]
struct Patience {
    /// The shell, until it takes the command.
    prompt: Duration,
    /// The shell, until it has read the text. That is not on the disk for longer.
    text: Duration,
    /// Claude, until it says which session it has open. In a folder that it does
    /// not know, that is only after the user has said that they trust it.
    claude: Duration,
    /// A shell that has waited for a command for so long again has no Claude in
    /// it. Shorter, it may not have read the line yet.
    back_at_prompt: Duration,
}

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
/// until Claude has it, or for a minute. Gives the id of the session once Claude
/// says that it has it open. That can take minutes, as it asks the user first
/// whether they trust a folder that it does not know. The terminal stays as it is,
/// whatever comes of it.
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
    patience: Patience,
) -> Result<String, ErrorPayload> {
    check_key_and_text(key, text)?;
    let id = Uuid::new_v4().to_string();
    let path = directory.join(format!("{id}.txt"));
    let command = command(&id, &path).ok_or_else(|| no_file("its path cannot be typed"))?;
    // The user can have closed the terminal, or started it anew.
    let is_current = || {
        let now = state.sessions().get_session(&session.session_id);
        now.is_ok_and(|now| Arc::ptr_eq(&now, session))
    };
    let prompts = &state.jira().prompts;

    let deadline = Instant::now() + patience.prompt;
    let (prompt, written) = loop {
        let typed = wait_for_shell(session, root, deadline)?;
        let claim = state.claude_starts().claim(&id, &session.session_id);
        let mut claim = claim.ok_or_else(busy)?;
        let written = Instant::now();
        // From here on it is removed, whatever happens.
        let prompt = prompts.write(&path, text).map_err(no_file)?;
        match session.run_at_prompt(typed, &command, is_current) {
            Ok(CommandRun::Started) => {
                claim.has_started();
                break (prompt, written);
            }
            // The start-up files run something after the first prompt, too.
            Ok(CommandRun::Busy) if Instant::now() < deadline => {}
            Ok(CommandRun::Unfinished) => return Err(user_types()),
            Ok(CommandRun::Busy | CommandRun::Unwanted) | Err(_) => return Err(busy()),
        }
    };

    let mut prompt = Some(prompt);
    let mut was_busy = Instant::now();
    while written.elapsed() < patience.claude
        && is_current()
        && session.is_running()
        && !prompts.is_closed()
    {
        if has_open(session, &id) {
            return Ok(id);
        }
        if !session.at_prompt() {
            was_busy = Instant::now();
        } else if was_busy.elapsed() >= patience.back_at_prompt {
            break;
        }
        if written.elapsed() >= patience.text {
            prompt = None;
        }
        std::thread::sleep(if prompt.is_some() {
            LOOK_INTERVAL
        } else {
            LATER_LOOK_INTERVAL
        });
    }
    let message = "Claude was not seen in the terminal";
    Err(error("JIRA_START_UNCONFIRMED", message))
}

/// Waits until a shell that can take the command waits for one in the folder
/// `root`. Gives what was typed there by then, which is nothing.
fn wait_for_shell(
    session: &PtySession,
    root: &Path,
    deadline: Instant,
) -> Result<TypedInput, ErrorPayload> {
    loop {
        let typed = match session.wait_for_prompt_until(true, deadline) {
            PromptState::Ready(typed) => typed,
            PromptState::Busy if runs_something_else(session) => return Err(wrong_shell()),
            PromptState::Busy => return Err(busy()),
            PromptState::Unfinished => return Err(user_types()),
        };
        let refused = if !takes_command(session) {
            wrong_shell()
        } else if !is_in(session, root) {
            wrong_folder("the terminal is not in the folder of the project")
        } else {
            return Ok(typed);
        };
        // Otherwise it was about a program that the shell has run just now.
        if session.at_prompt() {
            return Err(refused);
        }
    }
}

/// Whether the shell is in the folder `root`. Its start-up files can change that.
fn is_in(session: &PtySession, root: &Path) -> bool {
    session.dir_at_prompt().is_some_and(|dir| {
        let real = fs::canonicalize(dir).ok();
        real.is_some() && real == fs::canonicalize(root).ok()
    })
}

/// The page has looked at this, too. It is looked at again, as the page shows
/// what others have written.
fn check_key_and_text(key: &str, text: &str) -> Result<(), ErrorPayload> {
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
    let path = shell_quoted(path);
    // `[`: the shell can read this late, or once more from its history. Without the
    // text Claude would start with nothing to do. Not `test`, which many have for
    // the tests of a project.
    // `command`: many have another program for the name `cat`, which can change
    // the text. The few who have replaced `command` as well get what theirs makes
    // of it, as `/bin/cat` is not there on every Linux.
    Some(format!(
        "[ -r {path} ] && claude --session-id {id} -- \"$(command cat {path})\""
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

    /// Whether the app quits.
    fn is_closed(&self) -> bool {
        self.0.lock().is_closed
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
/// nothing else. Another Terminus can run beside this one, so none that is newer
/// than [`PROMPT_LIFE`]. Gives whether there are such ones.
pub fn clean_prompts(directory: &Path) -> io::Result<bool> {
    match fs::symlink_metadata(directory) {
        Ok(found) if found.is_dir() => {}
        Ok(_) => return Err(io::Error::other("it is not a folder")),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error),
    }
    let mut result = Ok(());
    let mut has_new_ones = false;
    for file in fs::read_dir(directory)? {
        let file = file?;
        let name = file.file_name();
        let id = name.to_str().and_then(|name| name.strip_suffix(".txt"));
        let is_one = id.is_some_and(|id| canonical_id(id).as_deref() == Some(id));
        if !is_one || !file.file_type()?.is_file() {
            continue;
        }
        match is_new(&file) {
            Ok(true) => has_new_ones = true,
            Ok(false) => result = result.and(fs::remove_file(file.path())),
            // For the others it goes on.
            Err(error) => result = result.and(Err(error)),
        }
    }
    result.map(|()| has_new_ones)
}

/// Much later than now it says as little: the clock was set back since.
fn is_new(file: &fs::DirEntry) -> io::Result<bool> {
    let age = file.metadata()?.modified()?.elapsed();
    Ok(age.unwrap_or_else(|later| later.duration()) <= PROMPT_LIFE)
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
    use std::time::{Duration, Instant, SystemTime};

    use tempfile::TempDir;
    use uuid::Uuid;

    use super::*;
    use crate::jira::stand_in;
    use crate::pty::{OpenSessionRequest, PtyEvent, PtySession, ResolvedProfile};
    use crate::state::AppState;

    const ID: &str = "terminal";
    const KEY: &str = "ABC-1";
    const TEXT: &str = "ABC-1: a title";
    /// Much less than the times that are waited for Claude.
    const SOON: Duration = Duration::from_secs(20);
    const ZSH: Shell<'static> = ("/bin/zsh", &["-i"]);
    const BASH: Shell<'static> = ("/bin/bash", &["--rcfile", "STARTUP", "-i"]);

    /// The usual one of the system, where the shell makes no difference.
    const USUAL: Shell<'static> = if cfg!(target_os = "macos") { ZSH } else { BASH };

    /// What many developers have, in start-up files. Both say that all is well.
    const OWN_TESTS: [&str; 2] = [
        "alias test='touch \"$JIRA_CLI_NOTES/tested\"; :'\n",
        "test() { touch \"$JIRA_CLI_NOTES/tested\"; }\n",
    ];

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

        fn open(&self, shell: Shell<'_>, startup: &str, set: &[(&str, &str)]) -> Arc<PtySession> {
            self.open_as(ID, shell, startup, set)
        }

        fn open_as(
            &self,
            terminal: &'static str,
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
                session_id: terminal.into(),
                profile: ResolvedProfile {
                    executable: executable.into(),
                    args: args.collect(),
                    env,
                    cwd: self.place("project"),
                },
                // The command stays in one line.
                cols: 1000,
                rows: 24,
            };
            let state = Arc::downgrade(&self.state);
            let sink = screen(terminal, state, Arc::clone(&self.said));
            self.state.sessions().open(request, sink).unwrap();
            self.state.sessions().get_session(terminal).unwrap()
        }

        fn start(&self, session: &Arc<PtySession>) -> Outcome {
            self.start_with(session, TEXT, PATIENCE)
        }

        fn start_with(&self, session: &Arc<PtySession>, text: &str, patience: Patience) -> Outcome {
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

        /// Although the shell has read the command.
        fn expect_no_claude(&self) {
            self.press("pwd > \"$JIRA_CLI_NOTES/read\"\r");
            wait_for("answer of the shell", || {
                assert_eq!(self.given(), None);
                self.place("notes/read").exists().then_some(())
            });
            self.expect_one_command();
        }

        /// What the terminal shows can come later than what is done there.
        fn expect_one_command(&self) {
            let typed = || self.said.lock().unwrap().matches("--session-id").count();
            wait_for("command", || (typed() > 0).then_some(()));
            assert_eq!(typed(), 1);
        }
    }

    /// Keeps what the terminal shows, and answers what fish asks one before it
    /// starts.
    fn screen(
        terminal: &'static str,
        state: Weak<AppState>,
        said: Arc<Mutex<String>>,
    ) -> crate::pty::EventSink {
        Arc::new(move |event| {
            let PtyEvent::Output { data, seq, .. } = event else {
                return;
            };
            said.lock().unwrap().push_str(&data);
            let Some(state) = state.upgrade() else { return };
            let _ = state.sessions().ack_output(terminal, seq);
            if data.contains("\x1b[0c") || data.contains("\x1b[c") {
                let _ = state.sessions().write(terminal, "\x1b[?62;22c");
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

    /// A start-up file for zsh that leaves some work for right after the first
    /// prompt, as plugins do that make it come sooner.
    fn after_the_prompt(work: &str) -> String {
        format!(
            "zmodload zsh/zselect\n\
             later() {{ zle -F $1; exec {{later}}<&-; {work}; }}\n\
             exec {{later}}< <(:)\n\
             zle -F $later later\n"
        )
    }

    fn signal(process: i32, signal: libc::c_int) {
        // SAFETY: `kill` takes two numbers, and the process is one of this test.
        assert_eq!(unsafe { libc::kill(process, signal) }, 0);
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
        let cases = shells().into_iter();
        for (shell, own_test) in cases.flat_map(|shell| OWN_TESTS.map(|test| (shell, test))) {
            // Many have another program for this name.
            let startup = format!("alias cat='sed s/./X/g'\n{own_test}");
            let (desk, session) = Desk::with(shell, &startup, &[("JIRA_CLI_DELAY", "500")]);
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
            assert!(!desk.place("notes/tested").exists(), "{shell:?} {own_test}");
            desk.expect_one_command();
            let said = desk.said.lock().unwrap();
            assert!(!said.contains("pwned"), "{shell:?}: {said:?}");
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
    fn starts_no_claude_without_its_text() {
        // The shell reads the command after the wait for Claude has ended.
        if Path::new(ZSH.0).exists() {
            let (desk, session) = Desk::with(ZSH, &after_the_prompt("zselect -t 300"), &[]);
            let patience = Patience {
                back_at_prompt: Duration::from_millis(500),
                ..PATIENCE
            };
            let outcome = desk.start_with(&session, TEXT, patience);
            assert_eq!(code(outcome), "JIRA_START_UNCONFIRMED");
            assert_eq!(desk.waiting(), [] as [PathBuf; 0]);
            desk.expect_no_claude();
        }

        // Somebody else has removed the text before.
        let without_text = |shell: Shell<'_>, startup: &str| {
            let (desk, session) = Desk::with(shell, startup, &[]);
            session.wait_for_prompt(true);
            let before = session.typed();
            let process = session.program_in_front().unwrap();
            signal(process, libc::SIGSTOP);
            let outcome = std::thread::scope(|scope| {
                let start = scope.spawn(|| desk.start(&session));
                wait_for("command", || (session.typed() != before).then_some(()));
                fs::remove_file(desk.waiting().pop().unwrap()).unwrap();
                signal(process, libc::SIGCONT);
                start.join().unwrap()
            });
            assert_eq!(code(outcome), "JIRA_START_UNCONFIRMED", "{shell:?}");
            desk.expect_no_claude();
            assert!(!desk.place("notes/tested").exists(), "{shell:?} {startup}");
        };
        std::thread::scope(|scope| {
            for shell in shells() {
                for startup in ["", OWN_TESTS[0], OWN_TESTS[1]] {
                    scope.spawn(move || without_text(shell, startup));
                }
            }
        });
    }

    #[test]
    fn waits_longer_for_claude_than_it_keeps_the_text() {
        // The user thinks about whether to trust the folder.
        let (desk, session) = Desk::with(USUAL, "", &[("JIRA_CLI_DELAY", "6000")]);
        let patience = Patience {
            text: Duration::from_secs(1),
            ..PATIENCE
        };
        let expected = untrusted();
        std::thread::scope(|scope| {
            let start = scope.spawn(|| desk.start_with(&session, &expected, patience));
            let (_, argv) = wait_for("claude", || desk.given());
            wait_for("end of the text", || {
                desk.waiting().is_empty().then_some(())
            });
            // Another issue does not have to wait for that.
            let other = desk.open_as("other", USUAL, "", &[]);
            desk.start(&other).unwrap();
            assert!(!start.is_finished());
            let uuid = start.join().unwrap().unwrap();
            assert!(argv == ["--session-id", &uuid, "--", &expected]);
        });
        assert_eq!(desk.waiting(), [] as [PathBuf; 0]);
    }

    #[test]
    fn tries_again_when_a_program_comes_right_after_the_first_prompt() {
        let open = |busy: &str| {
            // It takes so long for its version that the program is there by then.
            let set = [
                ("JIRA_CLI_FISH", "fish, version 4.0.0"),
                ("JIRA_CLI_DELAY", "600"),
                ("JIRA_CLI_BUSY", busy),
            ];
            Desk::with(("fish", &[]), "", &set)
        };
        let (desk, session) = open("1500");
        let uuid = desk.start(&session).unwrap();
        assert_eq!(desk.given().unwrap().1, ["--session-id", &uuid, "--", TEXT]);

        let (desk, session) = open("60000");
        let patience = Patience {
            prompt: Duration::from_secs(2),
            ..PATIENCE
        };
        let started = Instant::now();
        let outcome = desk.start_with(&session, TEXT, patience);
        assert_eq!(code(outcome), "JIRA_START_BUSY");
        assert!(started.elapsed() >= patience.prompt);
        desk.expect_nothing_done();

        let (desk, session) = open("60000");
        let started = Instant::now();
        let typed_meanwhile = std::thread::scope(|scope| {
            let start = scope.spawn(|| desk.start(&session));
            std::thread::sleep(Duration::from_millis(1500));
            desk.press("l");
            start.join().unwrap()
        });
        assert_eq!(code(typed_meanwhile), "JIRA_START_INPUT");
        assert!(started.elapsed() < PATIENCE.prompt / 2);
        desk.expect_nothing_done();

        // Many short ones, wherever each of them comes.
        if Path::new(ZSH.0).exists() {
            let work = "repeat 40; do /bin/sleep 0.02; zselect -t 2; done";
            let (desk, session) = Desk::with(ZSH, &after_the_prompt(work), &[]);
            let uuid = desk.start(&session).unwrap();
            assert_eq!(desk.given().unwrap().1, ["--session-id", &uuid, "--", TEXT]);
            desk.expect_one_command();
        }
    }

    #[test]
    fn takes_no_text_that_claude_would_take_for_something_else() {
        let is_taken = |text: &str| match check_key_and_text(KEY, text) {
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
            assert_eq!(
                check_key_and_text(key, TEXT).unwrap_err().code,
                "JIRA_KEY",
                "{key:?}"
            );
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
        desk.expect_one_command();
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
        let patience = Patience {
            claude: Duration::from_secs(3),
            ..PATIENCE
        };
        // Another session is open in front.
        let other = Uuid::new_v4().to_string();
        let (desk, session) = Desk::with(USUAL, "", &[("JIRA_CLI_SESSION", &other)]);
        let outcome = desk.start_with(&session, TEXT, patience);
        assert_eq!(code(outcome), "JIRA_START_UNCONFIRMED");
        assert_eq!(desk.waiting(), [] as [PathBuf; 0]);
        // It is still there for the user.
        assert_eq!(name_in_front(&session).as_deref(), Some("claude"));

        // The right one is open, but in a program behind the one in front.
        let desk = Desk::new();
        let claude = stand_in::folder().join("claude");
        let startup = format!(
            "claude() {{ /bin/sh -c '\"$0\" \"$@\"; :' '{}' \"$@\"; }}\n",
            claude.display()
        );
        let session = desk.open(USUAL, &startup, &[]);
        let outcome = desk.start_with(&session, TEXT, patience);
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
        assert!(started.elapsed() < SOON);
        assert_eq!(desk.waiting(), [] as [PathBuf; 0]);
        // The user can see there what the shell has said.
        assert!(session.is_running());
        assert!(desk.said.lock().unwrap().contains("not found"));
    }

    #[test]
    fn a_terminal_that_is_closed_ends_the_wait() {
        // Also when the text is gone already.
        for (text, waiting) in [(PATIENCE.text, 1), (Duration::from_secs(2), 0)] {
            let (desk, session) = Desk::with(USUAL, "", &[("JIRA_CLI_DELAY", "60000")]);
            let patience = Patience { text, ..PATIENCE };
            let started = Instant::now();
            let closed = std::thread::scope(|scope| {
                let start = scope.spawn(|| desk.start_with(&session, TEXT, patience));
                wait_for("claude", || desk.given());
                wait_for("state of the text", || {
                    (desk.waiting().len() == waiting).then_some(())
                });
                assert!(!start.is_finished());
                desk.state.sessions().close(ID).unwrap();
                start.join().unwrap()
            });
            assert_eq!(code(closed), "JIRA_START_UNCONFIRMED");
            assert!(started.elapsed() < SOON);
            assert_eq!(desk.waiting(), [] as [PathBuf; 0]);
        }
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
            let closed = Instant::now();
            assert_eq!(code(start.join().unwrap()), "JIRA_START_UNCONFIRMED");
            assert!(closed.elapsed() < SOON);
            desk.state.sessions().close(ID).unwrap();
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

        // The app was killed, some time ago.
        let written = |path: &Path, at: SystemTime| {
            std::mem::forget(prompts.write(path, TEXT).unwrap());
            let file = OpenOptions::new().write(true).open(path).unwrap();
            file.set_modified(at).unwrap();
        };
        let now = SystemTime::now();
        written(&path, now - PROMPT_LIFE - Duration::from_secs(1));
        assert!(clean_prompts(&elsewhere).is_err());
        assert!(path.exists());
        let others = [folder.join("notes.txt"), folder.join("a.txt"), link];
        fs::write(&aim, "aim").unwrap();
        fs::write(&others[0], "").unwrap();
        fs::create_dir(&others[1]).unwrap();
        fs::create_dir(name(Uuid::new_v4())).unwrap();
        assert!(!clean_prompts(&folder).unwrap());
        assert!(!path.exists());
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 4);
        assert_eq!(fs::read_to_string(&aim).unwrap(), "aim");
        assert!(!clean_prompts(&dir.path().join("never")).unwrap());

        // A second app can have it just now, and the shell has not read it yet.
        let minute = Duration::from_secs(60);
        for (at, stays) in [
            (now, true),
            (now - minute, true),
            (now + minute, true),
            (now - PROMPT_LIFE - minute, false),
            // The clock was set back since. It would stay for as long otherwise.
            (now + PROMPT_LIFE + minute, false),
        ] {
            written(&path, at);
            assert_eq!(clean_prompts(&folder).unwrap(), stays);
            assert_eq!(path.exists(), stays);
            let _ = fs::remove_file(&path);
        }
        assert!(PROMPT_LIFE > PATIENCE.text + Duration::from_secs(30));
    }

    #[test]
    fn a_command_holds_only_its_id_and_a_quoted_path() {
        let id = "0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a01";
        let typed = |path: &str| command(id, Path::new(path));
        assert_eq!(
            typed("/Application Support/it's/a.txt").unwrap(),
            format!(
                "[ -r '/Application Support/it'\\''s/a.txt' ] && \
                 claude --session-id {id} -- \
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
