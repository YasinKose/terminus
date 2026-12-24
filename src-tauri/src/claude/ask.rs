//! Asks the user's own Claude Code one question, without tools. It keeps no
//! record of it, and the answer is a choice from a numbered list.

use std::collections::{HashMap, HashSet};
use std::io::{ErrorKind, Read, Write};
#[cfg(all(test, unix))]
use std::path::Path;
use std::path::PathBuf;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::program::find_claude;
#[cfg(windows)]
use super::shell_quoted;
use super::{clean, clean_up_to};
use crate::platform::env_value;
#[cfg(windows)]
use crate::wsl::Target;

/// With little effort it is right as often as with more, and twice as fast as
/// the smallest model.
const MODEL: &str = "sonnet";
const EFFORT: &str = "low";
const PATIENCE: Duration = Duration::from_secs(90);
/// It says nothing while it tries again, by default for longer than anybody
/// waits. With this many it says after some seconds why it cannot answer.
const RETRIES: &str = "4";
/// For what is still in the pipe when Claude has ended.
const LAST_WORDS: Duration = Duration::from_secs(2);
/// For Claude to end by itself after its answer. On Windows it may not.
const GOODBYE: Duration = Duration::from_secs(1);
const MAX_ANSWER_BYTES: usize = 1024 * 1024;
const MAX_ERROR_BYTES: usize = 64 * 1024;

const MAX_REPLY_CHARS: usize = 900;
const MAX_MESSAGE_CHARS: usize = 4_000;

/// The user's hooks would notify them about a question that is not theirs, and
/// their output style is for conversations. For those who want to see all that
/// Claude does, it answers with a list of everything.
const SETTINGS: &str = r#"{"disableAllHooks":true,"outputStyle":"default","viewMode":"default"}"#;

/// Leaves out the user's MCP servers. Claude refuses it on computers where a
/// company decides about them.
const NO_SERVERS: &str = "--strict-mcp-config";
/// Leaves out those of a company, too, but also more than it has to. Versions
/// that do not know it would not keep to the denied tools either.
const NO_SERVERS_OF_A_COMPANY: &str = "--safe-mode";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct SearchMatch {
    pub id: String,
    pub why: Option<String>,
}

/// What the user wants to have passed on.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Tell {
    pub text: String,
    /// In their own words, and not in those of Claude.
    pub is_own: bool,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct SearchAnswer {
    pub matches: Vec<SearchMatch>,
    /// What Claude says about them, in the language of the request.
    pub reply: Option<String>,
    /// The user asked something: the reply is what they want to know, and the
    /// matches are what it is about.
    pub is_answer: bool,
    /// The user wants this passed on to one of the matches.
    pub tell: Option<Tell>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum SearchError {
    /// The user or a newer search ended it.
    Cancelled,
    TimedOut,
    /// There is no `claude` program to ask.
    NoClaude,
    /// This `claude` program does not know what it is asked with. There can be
    /// another one, which the user knows.
    Outdated(String),
    /// What Claude said instead of an answer, or how it ended.
    Failed(String),
}

/// The search that is going on, so that it can be ended. Each has a number, and
/// later ones have higher numbers.
#[derive(Default)]
pub struct SearchRuns {
    state: Mutex<Runs>,
}

#[derive(Default)]
struct Runs {
    current: Option<Arc<SearchRun>>,
    /// Cancelled up to here, also ones that have not begun yet.
    cancelled: u64,
}

#[derive(Default)]
pub struct SearchRun {
    number: u64,
    process: Mutex<Option<Asked>>,
    cancelled: AtomicBool,
}

impl SearchRun {
    fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        if let Some(process) = self.process.lock().as_mut() {
            process.end_all();
        }
    }

    pub(super) fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }
}

impl SearchRuns {
    /// Ends the one before. Called before any slow work, so that a cancel
    /// always finds it.
    pub fn begin(&self, number: u64) -> Arc<SearchRun> {
        let run = Arc::new(SearchRun {
            number,
            ..SearchRun::default()
        });
        let mut runs = self.state.lock();
        let newer = runs.current.as_ref().is_some_and(|run| run.number > number);
        if newer || number <= runs.cancelled {
            run.cancel();
        } else if let Some(before) = runs.current.replace(Arc::clone(&run)) {
            before.cancel();
        }
        run
    }

    pub fn cancel(&self, number: u64) {
        let mut runs = self.state.lock();
        runs.cancelled = runs.cancelled.max(number);
        if runs
            .current
            .as_ref()
            .is_some_and(|run| run.number <= number)
        {
            if let Some(run) = runs.current.take() {
                run.cancel();
            }
        }
    }

    /// Before the app quits.
    pub fn cancel_all(&self) {
        if let Some(run) = self.state.lock().current.take() {
            run.cancel();
        }
    }
}

/// The Claude that was asked.
struct Asked {
    child: Child,
    #[cfg(windows)]
    job: Option<crate::platform::Job>,
}

impl Asked {
    fn new(child: Child) -> Self {
        Self {
            #[cfg(windows)]
            job: crate::platform::Job::of(&child),
            child,
        }
    }

    /// Also what it started: `claude` can be a script that runs the real one.
    fn end_all(&mut self) {
        #[cfg(unix)]
        if let Ok(group) = i32::try_from(self.child.id()) {
            // SAFETY: kill() only takes numbers; the process was started as the
            // first one of a group with its number.
            unsafe { libc::kill(-group, libc::SIGKILL) };
        }
        #[cfg(windows)]
        if let Some(job) = &self.job {
            job.end_all();
        }
        // It can have ended by itself.
        let _ = self.child.kill();
    }
}

/// Which Claude is asked, and with what: the one that a new terminal finds.
#[derive(Default)]
pub struct Asker {
    env: HashMap<String, String>,
    /// These terminals run in a Linux inside Windows, and so does their Claude.
    #[cfg(windows)]
    wsl: Option<Target>,
}

impl From<HashMap<String, String>> for Asker {
    fn from(env: HashMap<String, String>) -> Self {
        Self {
            env,
            #[cfg(windows)]
            wsl: None,
        }
    }
}

pub(super) enum Program {
    Here(PathBuf),
    /// Whether there is one shows only when it is asked.
    #[cfg(windows)]
    InLinux(Target),
}

impl Asker {
    /// For terminals that run `executable` with `args` and `env`.
    #[cfg_attr(not(windows), allow(unused_variables))]
    pub fn of(executable: Option<&str>, args: &[String], env: HashMap<String, String>) -> Self {
        Self {
            env,
            #[cfg(windows)]
            wsl: executable.and_then(|executable| Target::of(executable, args)),
        }
    }

    pub(super) fn program(&self) -> Result<Program, SearchError> {
        #[cfg(windows)]
        if let Some(target) = &self.wsl {
            return Ok(Program::InLinux(target.clone()));
        }
        find_claude(|key| env_value(&self.env, key).cloned())
            .map(Program::Here)
            .ok_or(SearchError::NoClaude)
    }
}

/// What Claude is told by its environment.
const ENV: [(&str, &str); 4] = [
    ("CLAUDE_CODE_DISABLE_CLAUDE_MDS", "1"),
    ("CLAUDE_CODE_DISABLE_AUTO_MEMORY", "1"),
    // Versions that do not know it go on without; an option would end them.
    ("CLAUDE_CODE_EFFORT_LEVEL", EFFORT),
    ("CLAUDE_CODE_MAX_RETRIES", RETRIES),
];
/// Set when Terminus itself was started from Claude.
const NOT_ENV: [&str; 2] = ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT"];
/// It is ended as soon as it has answered, which must not fall into an update:
/// on Windows that takes the program away for a moment.
#[cfg(windows)]
const NO_UPDATE: (&str, &str) = ("DISABLE_AUTOUPDATER", "1");

impl Program {
    fn command(&self, args: &[&str]) -> Command {
        let mut command = match self {
            Self::Here(claude) => {
                let mut command = Command::new(claude);
                command.args(args).current_dir(std::env::temp_dir());
                command
            }
            #[cfg(windows)]
            Self::InLinux(target) => {
                let mut words = vec!["cd /tmp; exec env".to_owned()];
                words.extend(NOT_ENV.map(|name| format!("-u {name}")));
                let env = ENV.iter().chain([&NO_UPDATE]);
                words.extend(env.map(|(name, value)| format!("{name}={value}")));
                words.push("claude".into());
                words.extend(args.iter().map(|arg| shell_quoted(arg)));
                target.command_as_user(&words.join(" "))
            }
        };
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut command, 0);
        #[cfg(windows)]
        {
            use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;
            std::os::windows::process::CommandExt::creation_flags(&mut command, CREATE_NO_WINDOW);
            command.env(NO_UPDATE.0, NO_UPDATE.1);
        }
        command
    }

    /// What `env` says when it finds no such program.
    #[cfg_attr(not(windows), allow(unused_variables))]
    fn is_missing(&self, status: Option<ExitStatus>) -> bool {
        match self {
            Self::Here(_) => false,
            #[cfg(windows)]
            Self::InLinux(_) => status.and_then(|status| status.code()) == Some(127),
        }
    }

    fn name(&self) -> String {
        match self {
            Self::Here(claude) => claude.display().to_string(),
            #[cfg(windows)]
            Self::InLinux(_) => "claude (WSL)".into(),
        }
    }
}

pub(super) struct Question {
    /// What the list is and what to choose from it.
    pub instructions: &'static str,
    /// Of the answer, which [`read_answer`] reads.
    pub schema: &'static str,
    pub text: String,
}

/// What a program writes into a pipe, while it does.
#[derive(Default)]
struct Heard {
    bytes: Mutex<Vec<u8>>,
    has_ended: AtomicBool,
}

impl Heard {
    /// Keeps the first `limit` bytes. The rest is read, too: a full pipe would
    /// stop the program.
    fn listen(mut pipe: impl Read + Send + 'static, limit: usize) -> Arc<Self> {
        let heard = Arc::new(Self::default());
        let hears = Arc::clone(&heard);
        std::thread::spawn(move || {
            let mut part = [0; 8 * 1024];
            loop {
                match pipe.read(&mut part) {
                    Ok(0) => break,
                    Ok(length) => {
                        let mut bytes = hears.bytes.lock();
                        let room = limit.saturating_sub(bytes.len());
                        bytes.extend_from_slice(&part[..length.min(room)]);
                    }
                    Err(error) if error.kind() == ErrorKind::Interrupted => {}
                    Err(_) => break,
                }
            }
            hears.has_ended.store(true, Ordering::SeqCst);
        });
        heard
    }

    fn wait(&self, until: Instant) {
        while !self.has_ended.load(Ordering::SeqCst) && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}

/// What came back, with or without an answer.
pub(super) struct Reply {
    program: String,
    said: Vec<u8>,
    errors: Vec<u8>,
    /// None when Claude did not end by itself.
    status: Option<ExitStatus>,
}

pub(super) fn ask(
    run: &SearchRun,
    claude: &Program,
    question: Question,
    asker: &Asker,
) -> Result<Reply, SearchError> {
    // Of both together.
    let deadline = Instant::now() + PATIENCE;
    let reply = ask_with(NO_SERVERS, run, claude, &question, asker, deadline)?;
    if reply.is_refused_by_a_company() {
        let no_servers = NO_SERVERS_OF_A_COMPANY;
        return ask_with(no_servers, run, claude, &question, asker, deadline);
    }
    Ok(reply)
}

fn ask_with(
    no_servers: &str,
    run: &SearchRun,
    claude: &Program,
    question: &Question,
    asker: &Asker,
    deadline: Instant,
) -> Result<Reply, SearchError> {
    let failed = |error: std::io::Error| SearchError::Failed(error.to_string());
    let pipes = {
        // Held until the child is known, so that a cancel cannot miss it.
        let mut place = run.process.lock();
        if run.is_cancelled() {
            return Err(SearchError::Cancelled);
        }
        let mut args = vec!["-p", "--model", MODEL, "--output-format", "json"];
        args.extend(["--json-schema", question.schema]);
        args.extend(["--system-prompt", question.instructions]);
        // The first is only about the tools of Claude itself.
        args.extend(["--tools", "", "--disallowedTools", "mcp__*"]);
        args.extend([no_servers, "--disable-slash-commands"]);
        args.extend(["--no-session-persistence", "--settings", SETTINGS]);
        // On Linux everybody can put settings into the folder it runs in.
        args.extend(["--setting-sources", "user"]);
        let mut command = claude.command(&args);
        command
            .envs(&asker.env)
            .envs(ENV)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        for name in NOT_ENV {
            command.env_remove(name);
        }
        let mut child = command.spawn().map_err(failed)?;
        let pipes = (child.stdin.take(), child.stdout.take(), child.stderr.take());
        *place = Some(Asked::new(child));
        pipes
    };
    let (Some(mut stdin), Some(stdout), Some(stderr)) = pipes else {
        return Err(SearchError::Failed("no way to talk to claude".into()));
    };
    // All at once: a full pipe would make them wait for each other.
    let text = question.text.clone();
    std::thread::spawn(move || {
        // When Claude ends early, its answer says why.
        let _ = stdin.write_all(text.as_bytes());
    });
    let said = Heard::listen(stdout, MAX_ANSWER_BYTES);
    let errors = Heard::listen(stderr, MAX_ERROR_BYTES);
    let mut looked_at = 0;
    let mut answered = None;
    let ended = loop {
        let mut place = run.process.lock();
        let Some(asked) = place.as_mut() else {
            break Err(SearchError::Cancelled);
        };
        if answered.is_none() {
            let bytes = said.bytes.lock();
            if bytes.len() > looked_at {
                looked_at = bytes.len();
                answered = result_in(&bytes).map(|_| Instant::now());
            }
        }
        let ended = match (asked.child.try_wait(), answered) {
            (Ok(Some(status)), _) => Some(Ok(Some(status))),
            (Err(error), _) => Some(Err(failed(error))),
            (Ok(None), Some(at)) => (at.elapsed() >= GOODBYE).then_some(Ok(None)),
            (Ok(None), None) => (Instant::now() >= deadline).then_some(Err(SearchError::TimedOut)),
        };
        if let Some(ended) = ended {
            // Anything left would keep the pipes open.
            asked.end_all();
            let _ = asked.child.wait();
            *place = None;
            break ended;
        }
        drop(place);
        std::thread::sleep(Duration::from_millis(40));
    };
    if ended.is_ok() {
        // A program that left the group can still have them open.
        let rest = answered.map_or(LAST_WORDS, |_| GOODBYE / 4);
        let last_words = Instant::now() + rest;
        said.wait(last_words);
        errors.wait(last_words);
    }
    if run.is_cancelled() {
        return Err(SearchError::Cancelled);
    }
    let status = ended?;
    if claude.is_missing(status) {
        return Err(SearchError::NoClaude);
    }
    let taken = |heard: &Heard| std::mem::take(&mut *heard.bytes.lock());
    Ok(Reply {
        program: claude.name(),
        said: taken(&said),
        errors: taken(&errors),
        status,
    })
}

/// The result in what Claude said, which can have other things around it.
fn result_in(said: &[u8]) -> Option<Value> {
    let is_result = |value: &Value| value.get("type").and_then(Value::as_str) == Some("result");
    let read = |text: &[u8]| match serde_json::from_slice(text).ok()? {
        Value::Array(parts) => parts.into_iter().rev().find(is_result),
        value => is_result(&value).then_some(value),
    };
    let said = said.strip_prefix(b"\xef\xbb\xbf").unwrap_or(said);
    read(said).or_else(|| said.split(|byte| *byte == b'\n').rev().find_map(read))
}

/// What the user can read: no data of Claude, which can hold their sessions.
fn sentences(text: &str) -> impl DoubleEndedIterator<Item = String> + Clone + '_ {
    text.lines()
        .filter_map(clean)
        .filter(|line| !line.starts_with(['{', '[']))
}

impl Reply {
    /// Claude ended before it asked anything: "You cannot use
    /// --strict-mcp-config when an enterprise MCP config is present".
    fn is_refused_by_a_company(&self) -> bool {
        let has_failed = self.status.is_some_and(|status| !status.success());
        has_failed
            && String::from_utf8_lossy(&self.errors)
                .lines()
                .any(|line| line.contains(NO_SERVERS) && line.contains("enterprise MCP config"))
    }

    fn failure(&self, result: Option<&Value>) -> SearchError {
        let errors = String::from_utf8_lossy(&self.errors);
        if errors.contains("error: unknown option") {
            return SearchError::Outdated(self.program.clone());
        }
        let text = |said: &str| clean(&sentences(said).collect::<Vec<_>>().join(" "));
        let said = match result {
            Some(result) => ["/result", "/errors/0"]
                .iter()
                .find_map(|place| text(result.pointer(place)?.as_str()?)),
            // Without an account, some versions print plain text.
            None => text(&String::from_utf8_lossy(&self.said)),
        };
        let complaint = || {
            let mut lines = sentences(&errors);
            let last = lines.clone().next_back();
            lines
                .find(|line| line.to_ascii_lowercase().starts_with("error"))
                .or(last)
        };
        let ended = || self.status.map(|status| status.to_string());
        SearchError::Failed(said.or_else(complaint).or_else(ended).unwrap_or_default())
    }
}

#[derive(Deserialize)]
struct Matches {
    matches: Vec<Match>,
    #[serde(default)]
    reply: String,
    kind: Option<Kind>,
    #[serde(default)]
    message: String,
}

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum Kind {
    Show,
    Answer,
    Tell,
}

#[derive(Deserialize)]
struct Match {
    number: i64,
    why: String,
}

/// What the schema of the question asked for.
pub(super) fn structured<T: DeserializeOwned>(reply: &Reply) -> Result<T, SearchError> {
    let result = result_in(&reply.said);
    result
        .as_ref()
        .and_then(|result| {
            let output = result.get("structured_output");
            let text = || serde_json::from_str(result.get("result")?.as_str()?).ok();
            output
                .and_then(|output| T::deserialize(output).ok())
                .or_else(text)
        })
        .ok_or_else(|| reply.failure(result.as_ref()))
}

/// `ids` are what was in the list, in its order.
pub(super) fn read_answer(reply: &Reply, ids: &[&str]) -> Result<SearchAnswer, SearchError> {
    let found: Matches = structured(reply)?;
    let mut seen = HashSet::new();
    let returned = found.matches.len();
    let matches: Vec<_> = found
        .matches
        .into_iter()
        .filter_map(|found| {
            let id = ids.get(usize::try_from(found.number).ok()?.checked_sub(1)?)?;
            seen.insert(found.number).then(|| SearchMatch {
                id: (*id).to_owned(),
                why: clean(&found.why),
            })
        })
        .collect();
    let is_answer = found.kind == Some(Kind::Answer);
    let reply = clean_up_to(&found.reply, MAX_REPLY_CHARS);
    Ok(SearchAnswer {
        // Otherwise it is about all that Claude returned.
        reply: reply.filter(|_| is_answer || matches.len() == returned),
        matches,
        is_answer,
        tell: (found.kind == Some(Kind::Tell)).then(|| Tell {
            text: clean_up_to(&found.message, MAX_MESSAGE_CHARS).unwrap_or_default(),
            is_own: false,
        }),
    })
}

/// Puts a program at `base/bin` that answers in the place of Claude, and gives
/// what a terminal that finds it there has. It notes each time in `asked`.
#[cfg(all(test, unix))]
pub(super) fn fake_claude(base: &Path, script: &str) -> Asker {
    use std::os::unix::fs::PermissionsExt;

    let bin = base.join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    let claude = bin.join("claude");
    let script = format!("#!/bin/sh\ncd \"${{0%/*}}\"\necho >> asked\n{script}\n");
    std::fs::write(&claude, script).unwrap();
    std::fs::set_permissions(&claude, std::fs::Permissions::from_mode(0o755)).unwrap();
    HashMap::from([("PATH".into(), format!("{}:/usr/bin:/bin", bin.display()))]).into()
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use crate::claude::stand_in;

    fn here() -> Program {
        Program::Here(stand_in::program().to_path_buf())
    }

    #[test]
    fn gives_claude_every_line_as_it_is() {
        let text = "a \"quoted\" request\nwith & | %PATH% ğ".to_owned();
        let question = Question {
            instructions: "Say \"yes\".\nAnd 100% <no> more: ^ & |",
            schema: r#"{"type":"object"}"#,
            text: text.clone(),
        };
        let runs = SearchRuns::default();
        let run = runs.begin(1);
        let reply = ask(&run, &here(), question, &Asker::default()).unwrap();
        let said = String::from_utf8(reply.said).unwrap();
        assert!(said.contains(
            "--tools\u{1f}\u{1f}--disallowedTools\u{1f}mcp__*\u{1f}--strict-mcp-config\u{1f}"
        ));
        let parts: Vec<_> = said.split('\u{1f}').collect();
        assert!(parts.contains(&"Say \"yes\".\nAnd 100% <no> more: ^ & |"));
        assert!(parts.contains(&r#"{"type":"object"}"#));
        assert_eq!(*parts.last().unwrap(), text);
    }

    #[test]
    fn asks_again_where_a_company_decides_about_tools() {
        let question = Question {
            instructions: "x",
            schema: "{}",
            text: "company".into(),
        };
        let run = SearchRuns::default().begin(1);
        let reply = ask(&run, &here(), question, &Asker::default()).unwrap();
        let said = String::from_utf8(reply.said).unwrap();
        assert!(said
            .contains("--tools\u{1f}\u{1f}--disallowedTools\u{1f}mcp__*\u{1f}--safe-mode\u{1f}"));
        assert!(said.ends_with("\u{1f}company"));
    }

    #[test]
    fn hears_why_claude_fails() {
        let question = Question {
            instructions: "x",
            schema: "{}",
            text: "fail".into(),
        };
        let run = SearchRuns::default().begin(1);
        let reply = ask(&run, &here(), question, &Asker::default()).unwrap();
        assert_eq!(
            structured::<Value>(&reply),
            Err(SearchError::Failed("Error: no shell".into()))
        );
    }
}
