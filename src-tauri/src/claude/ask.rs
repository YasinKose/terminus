//! Asks the user's own Claude Code one question, without tools. It keeps no
//! record of it, and the answer is a choice from a numbered list.

use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};

use super::{clean, clean_up_to};

/// With little effort it is right as often as with more, and twice as fast as
/// the smallest model.
const MODEL: &str = "sonnet";
const EFFORT: &str = "low";
const PATIENCE: Duration = Duration::from_secs(90);
/// For what is still in the pipe when Claude has ended.
const LAST_WORDS: Duration = Duration::from_secs(2);
const MAX_ANSWER_BYTES: u64 = 1024 * 1024;

const MAX_REPLY_CHARS: usize = 900;

/// The user's hooks would notify them about a question that is not theirs, and
/// their output style is for conversations.
const SETTINGS: &str = r#"{"disableAllHooks":true,"outputStyle":"default"}"#;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct SearchMatch {
    pub id: String,
    pub why: Option<String>,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct SearchAnswer {
    pub matches: Vec<SearchMatch>,
    /// What Claude says about them, in the language of the request.
    pub reply: Option<String>,
    /// The user asked something: the reply is what they want to know, and the
    /// matches are what it is about.
    pub is_answer: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub enum SearchError {
    /// The user or a newer search ended it.
    Cancelled,
    TimedOut,
    /// There is no `claude` program to ask.
    NoClaude,
    /// What Claude said instead of an answer; it can be empty.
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
    process: Mutex<Option<Child>>,
    cancelled: AtomicBool,
}

impl SearchRun {
    fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        if let Some(process) = self.process.lock().as_mut() {
            end_all(process);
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

/// Also what it started: `claude` can be a script that runs the real one.
fn end_all(process: &mut Child) {
    #[cfg(unix)]
    if let Ok(group) = i32::try_from(process.id()) {
        // SAFETY: kill() only takes numbers; the process was started as the
        // first one of a group with its number.
        unsafe { libc::kill(-group, libc::SIGKILL) };
    }
    // It can have ended by itself.
    let _ = process.kill();
}

pub(super) fn find_claude(path: Option<&str>) -> Option<PathBuf> {
    std::env::split_paths(path?)
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join("claude"))
        .find(|file| can_run(file))
}

fn can_run(file: &Path) -> bool {
    let Ok(metadata) = file.metadata() else {
        return false;
    };
    #[cfg(unix)]
    if std::os::unix::fs::PermissionsExt::mode(&metadata.permissions()) & 0o111 == 0 {
        return false;
    }
    metadata.is_file()
}

pub(super) struct Question {
    /// What the list is and what to choose from it.
    pub instructions: &'static str,
    /// Of the answer, which [`read_answer`] reads.
    pub schema: &'static str,
    pub text: String,
}

pub(super) fn ask(
    run: &SearchRun,
    claude: &Path,
    question: Question,
    env: &HashMap<String, String>,
) -> Result<Vec<u8>, SearchError> {
    let failed = |error: std::io::Error| SearchError::Failed(error.to_string());
    let pipes = {
        // Held until the child is known, so that a cancel cannot miss it.
        let mut place = run.process.lock();
        if run.is_cancelled() {
            return Err(SearchError::Cancelled);
        }
        let mut command = Command::new(claude);
        #[cfg(unix)]
        std::os::unix::process::CommandExt::process_group(&mut command, 0);
        let mut child = command
            .args(["-p", "--model", MODEL])
            .args(["--output-format", "json"])
            .args(["--json-schema", question.schema])
            .args(["--system-prompt", question.instructions])
            .args([
                "--tools",
                "",
                "--strict-mcp-config",
                "--disable-slash-commands",
            ])
            .args(["--no-session-persistence", "--settings", SETTINGS])
            // On Linux everybody can put settings into the folder it runs in.
            .args(["--setting-sources", "user"])
            .envs(env)
            .env("CLAUDE_CODE_DISABLE_CLAUDE_MDS", "1")
            .env("CLAUDE_CODE_DISABLE_AUTO_MEMORY", "1")
            // Versions that do not know it go on without; an option would end them.
            .env("CLAUDE_CODE_EFFORT_LEVEL", EFFORT)
            // Set when Terminus itself was started from Claude.
            .env_remove("CLAUDECODE")
            .env_remove("CLAUDE_CODE_ENTRYPOINT")
            .current_dir(std::env::temp_dir())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(failed)?;
        let pipes = (child.stdin.take(), child.stdout.take());
        *place = Some(child);
        pipes
    };
    let (Some(mut stdin), Some(stdout)) = pipes else {
        return Err(SearchError::Failed("no way to talk to claude".into()));
    };
    // Both sides at once: a full pipe would make them wait for each other.
    std::thread::spawn(move || {
        // When Claude ends early, its answer says why.
        let _ = stdin.write_all(question.text.as_bytes());
    });
    let (sender, answer) = mpsc::channel();
    std::thread::spawn(move || {
        let mut bytes = Vec::new();
        let read = stdout.take(MAX_ANSWER_BYTES).read_to_end(&mut bytes);
        // Nobody waits for it any more after a cancel.
        let _ = sender.send(read.map(|_| bytes));
    });
    let deadline = Instant::now() + PATIENCE;
    let ended = loop {
        let mut place = run.process.lock();
        let Some(child) = place.as_mut() else {
            break Err(SearchError::Cancelled);
        };
        let ended = match child.try_wait() {
            Ok(None) if Instant::now() < deadline => None,
            Ok(None) => Some(Err(SearchError::TimedOut)),
            Ok(Some(_)) => Some(Ok(())),
            Err(error) => Some(Err(failed(error))),
        };
        if let Some(ended) = ended {
            // Anything left would keep the pipes open.
            end_all(child);
            let _ = child.wait();
            *place = None;
            break ended;
        }
        drop(place);
        std::thread::sleep(Duration::from_millis(40));
    };
    if run.is_cancelled() {
        return Err(SearchError::Cancelled);
    }
    ended?;
    // A program that left the group can still have them open.
    answer
        .recv_timeout(LAST_WORDS)
        .map_err(|_| SearchError::Failed(String::new()))?
        .map_err(failed)
}

#[derive(Deserialize)]
struct Answer {
    #[serde(default)]
    is_error: bool,
    result: Option<String>,
    structured_output: Option<Matches>,
}

#[derive(Deserialize)]
struct Matches {
    matches: Vec<Match>,
    #[serde(default)]
    reply: String,
    kind: Option<Kind>,
}

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum Kind {
    Show,
    Answer,
}

#[derive(Deserialize)]
struct Match {
    number: i64,
    why: String,
}

/// `ids` are what was in the list, in its order.
pub(super) fn read_answer(answer: &[u8], ids: &[&str]) -> Result<SearchAnswer, SearchError> {
    let answer: Answer = serde_json::from_slice(answer).map_err(|_| {
        // Without an account, some versions print plain text.
        let said = clean(&String::from_utf8_lossy(answer));
        SearchError::Failed(said.unwrap_or_default())
    })?;
    let said = answer.result.as_deref().and_then(clean);
    let Some(found) = answer.structured_output.filter(|_| !answer.is_error) else {
        return Err(SearchError::Failed(said.unwrap_or_default()));
    };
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
    })
}

/// Puts a program at `base/bin` that answers in the place of Claude, and gives
/// what a terminal that finds it there has. It notes each time in `asked`.
#[cfg(all(test, unix))]
pub(super) fn fake_claude(base: &Path, script: &str) -> HashMap<String, String> {
    use std::os::unix::fs::PermissionsExt;

    let bin = base.join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    let claude = bin.join("claude");
    let script = format!("#!/bin/sh\ncd \"${{0%/*}}\"\necho >> asked\n{script}\n");
    std::fs::write(&claude, script).unwrap();
    std::fs::set_permissions(&claude, std::fs::Permissions::from_mode(0o755)).unwrap();
    HashMap::from([("PATH".into(), format!("{}:/usr/bin:/bin", bin.display()))])
}
