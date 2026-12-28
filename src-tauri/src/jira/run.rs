//! Runs `acli`: never more than two at a time, never for long, and never for an
//! answer that nobody waits for any more.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::{ChildStderr, ChildStdout, Command, ExitStatus, Output, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::{Condvar, Mutex};

use crate::claude::find_program;
use crate::pipes::{in_own_group, ChildGroup, Heard};
use crate::pty::LoginEnvironment;
use crate::ErrorPayload;

/// For one call, with all that it says.
const PATIENCE: Duration = Duration::from_secs(45);
/// Of both streams together.
const MAX_SAID_BYTES: usize = 8 * 1024 * 1024;
const MAX_CALLS: usize = 2;
const STEP: Duration = Duration::from_millis(40);

/// What a request is for. A newer one takes the place of the older one of its
/// lane, and leaves the other lanes alone.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum Lane {
    Connection,
    List,
    Detail,
    Status,
}

/// The requests that are going on, so that they can be ended. Each has a number,
/// and later ones have higher numbers, also in other lanes.
pub(crate) struct JiraRuns {
    requests: Mutex<Requests>,
    places: Places,
    patience: Duration,
}

#[derive(Default)]
struct Requests {
    /// Of each lane, also when it has ended: older ones can come after it.
    newest: HashMap<Lane, Arc<Run>>,
    /// Cancelled up to here, also ones that have not begun yet.
    cancelled: u64,
}

/// One request, which can call `acli` more than once at the same time.
#[derive(Default)]
pub(crate) struct Run {
    number: u64,
    /// Each keeps its place here, also when it has ended.
    calls: Mutex<Vec<Option<ChildGroup>>>,
    cancelled: AtomicBool,
}

impl Default for JiraRuns {
    fn default() -> Self {
        Self {
            requests: Mutex::default(),
            places: Places::default(),
            patience: PATIENCE,
        }
    }
}

impl JiraRuns {
    /// Called before any slow work, so that a cancel always finds it.
    pub(crate) fn begin(&self, lane: Lane, number: u64) -> Arc<Run> {
        let run = Arc::new(Run {
            number,
            ..Run::default()
        });
        let mut requests = self.requests.lock();
        let newest = requests.newest.get(&lane);
        let is_late = newest.is_some_and(|newest| newest.number > number);
        if is_late || number <= requests.cancelled {
            run.cancel();
        } else if let Some(before) = requests.newest.insert(lane, Arc::clone(&run)) {
            self.end(&before);
        }
        run
    }

    /// Ends all requests with a number up to `through`.
    pub(crate) fn cancel(&self, through: u64) {
        let mut requests = self.requests.lock();
        requests.cancelled = requests.cancelled.max(through);
        for run in requests.newest.values() {
            if run.number <= through {
                self.end(run);
            }
        }
    }

    /// Before the app quits.
    pub(crate) fn cancel_all(&self) {
        for run in self.requests.lock().newest.values() {
            self.end(run);
        }
    }

    fn end(&self, run: &Run) {
        run.cancel();
        self.places.look_again();
    }

    /// Runs `acli` with `args`, as a terminal with `env` finds it. How it ended
    /// and what it said is for the caller to judge.
    pub(crate) fn execute(
        &self,
        run: &Run,
        env: &LoginEnvironment,
        args: &[&str],
    ) -> Result<Output, ErrorPayload> {
        if run.is_cancelled() {
            return Err(cancelled());
        }
        let mut command = command(&acli(env)?, env, args);
        // Given back only after the call has ended: it is dropped last.
        let _place = self.places.take(run)?;
        let deadline = Instant::now() + self.patience;
        let (call, pipes) = run.start(&mut command)?;
        let (Some(stdout), Some(stderr)) = pipes else {
            return Err(failed("no way to hear it"));
        };
        // One byte more shows that there is too much.
        let stdout = Heard::listen(stdout, MAX_SAID_BYTES + 1);
        let stderr = Heard::listen(stderr, MAX_SAID_BYTES + 1);
        let mut ended = None;
        loop {
            // Looked at first: nothing is added after that.
            let is_whole = stdout.ended() && stderr.ended();
            let said = stdout.bytes.lock().len() + stderr.bytes.lock().len();
            if run.is_cancelled() {
                return Err(cancelled());
            }
            if said > MAX_SAID_BYTES {
                return Err(error("JIRA_LIMIT", "acli said too much"));
            }
            if let (Some(status), true) = (ended, is_whole) {
                let taken = |heard: &Heard| std::mem::take(&mut *heard.bytes.lock());
                return Ok(Output {
                    status,
                    stdout: taken(&stdout),
                    stderr: taken(&stderr),
                });
            }
            if Instant::now() >= deadline {
                return Err(error("JIRA_TIMEOUT", "acli took too long"));
            }
            if ended.is_none() {
                ended = call.ended().map_err(failed)?;
            }
            std::thread::sleep(STEP);
        }
    }
}

impl Run {
    fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        for call in self.calls.lock().iter_mut().flatten() {
            call.end_all();
        }
    }

    fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    fn start(&self, command: &mut Command) -> Result<(Call<'_>, Pipes), ErrorPayload> {
        // Held until the child is known, so that a cancel cannot miss it.
        let mut calls = self.calls.lock();
        if self.is_cancelled() {
            return Err(cancelled());
        }
        let mut child = command.spawn().map_err(failed)?;
        let pipes = (child.stdout.take(), child.stderr.take());
        let index = calls.len();
        calls.push(Some(ChildGroup::new(child)));
        Ok((Call { run: self, index }, pipes))
    }
}

type Pipes = (Option<ChildStdout>, Option<ChildStderr>);

/// A running `acli`. It ends when this is dropped, with all that it started.
struct Call<'a> {
    run: &'a Run,
    index: usize,
}

impl Call<'_> {
    /// How it ended, when it has. What it left behind ends then: that would keep
    /// the pipes open.
    fn ended(&self) -> std::io::Result<Option<ExitStatus>> {
        let place = &mut self.run.calls.lock()[self.index];
        let Some(group) = place else {
            return Ok(None);
        };
        let status = group.child.try_wait()?;
        if status.is_some() {
            group.end_all();
            // From now on its number can be that of another process.
            *place = None;
        }
        Ok(status)
    }
}

impl Drop for Call<'_> {
    fn drop(&mut self) {
        // Not held while it waits: a cancel would wait, too.
        let group = self.run.calls.lock()[self.index].take();
        if let Some(mut group) = group {
            group.end_all();
            let _ = group.child.wait();
        }
    }
}

/// How many calls run, and who waits until there is room for one more.
#[derive(Default)]
struct Places {
    taken: Mutex<usize>,
    changed: Condvar,
}

struct Place<'a>(&'a Places);

impl Places {
    fn take(&self, run: &Run) -> Result<Place<'_>, ErrorPayload> {
        let mut taken = self.taken.lock();
        loop {
            if run.is_cancelled() {
                return Err(cancelled());
            }
            if *taken < MAX_CALLS {
                *taken += 1;
                return Ok(Place(self));
            }
            self.changed.wait(&mut taken);
        }
    }

    /// For those that wait and were cancelled meanwhile.
    fn look_again(&self) {
        // One that has just looked waits as soon as this can be had.
        drop(self.taken.lock());
        self.changed.notify_all();
    }
}

impl Drop for Place<'_> {
    fn drop(&mut self) {
        *self.0.taken.lock() -= 1;
        // One alone could be cancelled, and leave the place to nobody.
        self.0.changed.notify_all();
    }
}

fn acli(env: &LoginEnvironment) -> Result<PathBuf, ErrorPayload> {
    find_program("acli", env.get("PATH").unwrap_or_default())
        .ok_or_else(|| error("JIRA_MISSING", "acli was not found"))
}

fn command(acli: &Path, env: &LoginEnvironment, args: &[&str]) -> Command {
    let mut command = Command::new(acli);
    command
        .args(args)
        .env_clear()
        .envs(env.iter())
        .env("NO_COLOR", "1")
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    in_own_group(&mut command);
    command
}

fn error(code: &'static str, message: impl Into<String>) -> ErrorPayload {
    ErrorPayload {
        code,
        message: message.into(),
        details: None,
        recoverable: true,
    }
}

fn cancelled() -> ErrorPayload {
    error("JIRA_CANCELLED", "the request was cancelled")
}

fn failed(why: impl std::fmt::Display) -> ErrorPayload {
    error("JIRA_PROCESS", format!("acli could not be run: {why}"))
}

/// Whether `key` is that of an issue: `^[A-Z][A-Z0-9_]*-[0-9]+$`. Nothing else is
/// ever given to `acli` as one.
pub(crate) fn valid_key(key: &str) -> bool {
    let Some((project, number)) = key.split_once('-') else {
        return false;
    };
    let is_code = |byte: u8| byte.is_ascii_uppercase() || byte.is_ascii_digit() || byte == b'_';
    project.starts_with(|first: char| first.is_ascii_uppercase())
        && project.bytes().all(is_code)
        && !number.is_empty()
        && number.bytes().all(|byte| byte.is_ascii_digit())
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;
    use std::thread::ScopedJoinHandle;

    use super::*;
    use crate::jira::stand_in::{Note, Stage};
    use crate::pty::process_started_at;

    type Outcome = Result<Output, ErrorPayload>;

    const LANES: [Lane; 4] = [Lane::Connection, Lane::List, Lane::Detail, Lane::Status];

    /// Nobody releases what is held by this.
    const FOREVER: (&str, &str) = ("JIRA_CLI_HOLD", "forever");

    fn code(outcome: Outcome) -> &'static str {
        outcome.unwrap_err().code
    }

    fn ended(call: ScopedJoinHandle<'_, Outcome>) -> Outcome {
        call.join().unwrap()
    }

    #[test]
    fn two_slots_and_independent_lanes() {
        let stage = Stage::new();
        let runs = &JiraRuns::default();
        let [check, list, detail] = [(Lane::Connection, 1), (Lane::List, 2), (Lane::Detail, 3)]
            .map(|(lane, number)| runs.begin(lane, number));
        std::thread::scope(|scope| {
            let call = |run: &Arc<Run>, name: &'static str| {
                let run = Arc::clone(run);
                // After its release it goes on for a while, in which a third
                // one would show.
                let env = stage.env(&[("JIRA_CLI_HOLD", name), ("JIRA_CLI_DELAY", "300")]);
                scope.spawn(move || runs.execute(&run, &env, &[name]))
            };
            let mut calls = vec![call(&list, "list")];
            stage.wait_for_start("list");
            calls.push(call(&detail, "view"));
            stage.wait_for_start("view");
            calls.push(call(&detail, "comments"));
            calls.push(call(&check, "check"));
            for name in ["comments", "check", "view", "list"] {
                stage.release(name);
            }
            for call in calls {
                assert!(ended(call).unwrap().status.success());
            }
        });
        let peak = stage.peak();
        assert_eq!(peak, 2);
        let notes = stage.notes();
        let place = |has_started: bool, args: &str| {
            let is_it = |note: &Note| note.has_started == has_started && note.args == args;
            notes.iter().position(is_it).unwrap()
        };
        let detail_started_before_list_ended =
            place(true, r#"["view"]"#) < place(false, r#"["list"]"#);
        assert!(detail_started_before_list_ended);
        assert_eq!(notes.len(), 8);
    }

    #[test]
    fn cancel_before_spawn() {
        let stage = Stage::new();
        let env = stage.env(&[]);
        let runs = JiraRuns::default();
        let late = |run: &Run| runs.execute(run, &env, &["late"]);

        let old = runs.begin(Lane::List, 2);
        let new = runs.begin(Lane::List, 3);
        let old = late(&old);
        assert_eq!(old.unwrap_err().code, "JIRA_CANCELLED");
        // It was sent before, and comes after.
        assert_eq!(code(late(&runs.begin(Lane::List, 1))), "JIRA_CANCELLED");
        runs.execute(&new, &env, &["list"]).unwrap();

        let before = LANES.map(|lane| runs.begin(lane, 4));
        runs.cancel(5);
        for run in &before {
            assert_eq!(code(late(run)), "JIRA_CANCELLED");
        }
        for lane in LANES {
            assert_eq!(code(late(&runs.begin(lane, 5))), "JIRA_CANCELLED");
            let run = runs.begin(lane, 6);
            runs.execute(&run, &env, &["list"]).unwrap();
        }
        // A smaller number takes nothing back.
        runs.cancel(8);
        runs.cancel(2);
        assert_eq!(code(late(&runs.begin(Lane::List, 8))), "JIRA_CANCELLED");

        let last = LANES.map(|lane| runs.begin(lane, 9));
        runs.cancel_all();
        for run in &last {
            assert_eq!(code(late(run)), "JIRA_CANCELLED");
        }
        let late_spawn_count = stage.starts("late");
        assert_eq!(late_spawn_count, 0);
        assert_eq!(stage.starts("list"), 5);
    }

    #[test]
    fn does_not_start_what_is_cancelled_while_it_waits_for_a_place() {
        let stage = Stage::new();
        let runs = &JiraRuns::default();
        let detail = &runs.begin(Lane::Detail, 1);
        let held = &stage.env(&[("JIRA_CLI_HOLD", "detail")]);
        std::thread::scope(|scope| {
            let detail = ["view", "comments"].map(|name| {
                let call = scope.spawn(move || runs.execute(detail, held, &[name]));
                stage.wait_for_start(name);
                call
            });
            let list = runs.begin(Lane::List, 2);
            let waiting = scope.spawn(move || runs.execute(&list, held, &["late"]));
            // It most likely waits then; what is asked below holds in any case.
            std::thread::sleep(Duration::from_millis(100));
            runs.begin(Lane::List, 3);
            // Both places are still taken.
            assert_eq!(code(ended(waiting)), "JIRA_CANCELLED");
            stage.release("detail");
            for call in detail {
                ended(call).unwrap();
            }
        });
        assert_eq!(stage.starts("late"), 0);
    }

    #[test]
    fn does_not_start_what_is_cancelled_after_it_got_a_place() {
        let stage = Stage::new();
        let run = Run::default();
        run.cancel();
        let mut command = command(&acli(&stage.env(&[])).unwrap(), &stage.env(&[]), &["late"]);
        assert_eq!(
            run.start(&mut command).err().unwrap().code,
            "JIRA_CANCELLED"
        );
        assert!(run.calls.lock().is_empty());
        assert_eq!(stage.starts("late"), 0);
    }

    #[test]
    fn a_newer_detail_ends_both_calls_of_the_older_one() {
        let stage = Stage::new();
        let runs = &JiraRuns::default();
        let old = &runs.begin(Lane::Detail, 1);
        let list = &runs.begin(Lane::List, 2);
        let held = &stage.env(&[FOREVER]);
        std::thread::scope(|scope| {
            let calls = ["view", "comments"].map(|name| {
                let call = scope.spawn(move || runs.execute(old, held, &[name]));
                stage.wait_for_start(name);
                call
            });
            let new = runs.begin(Lane::Detail, 3);
            for call in calls {
                assert_eq!(code(ended(call)), "JIRA_CANCELLED");
            }
            let env = stage.env(&[]);
            runs.execute(&new, &env, &["view"]).unwrap();
            runs.execute(list, &env, &["list"]).unwrap();
        });
        stage.wait_for_the_end();
    }

    #[test]
    fn limits_cover_both_streams() {
        let stage = Stage::new();
        let runs = JiraRuns::default();
        let run = runs.begin(Lane::List, 1);
        let says = |bytes: &str, and: &[(&str, &str)]| {
            let env = stage.env(&[&[("JIRA_CLI_FILLS", bytes)], and].concat());
            runs.execute(&run, &env, &["list"])
        };
        let whole = says("4194304,4194304", &[]).unwrap();
        assert_eq!(whole.stdout.len() + whole.stderr.len(), 8 * 1024 * 1024);
        // Ended while it goes on, and seen when it has ended by itself.
        for and in [&[FOREVER][..], &[]] {
            let oversize = says("4194304,4194305", and);
            assert_eq!(oversize.unwrap_err().code, "JIRA_LIMIT");
        }
        let one_sided = says("9000000,0", &[FOREVER]);
        assert_eq!(one_sided.unwrap_err().code, "JIRA_LIMIT");

        let hasty = hasty(Duration::from_millis(300));
        for number in 1..=3 {
            // Each gives its place back.
            let run = hasty.begin(Lane::List, number);
            let hung = hasty.execute(&run, &stage.env(&[FOREVER]), &["list"]);
            assert_eq!(hung.unwrap_err().code, "JIRA_TIMEOUT");
        }
        stage.wait_for_the_end();
    }

    fn hasty(patience: Duration) -> JiraRuns {
        JiraRuns {
            patience,
            ..JiraRuns::default()
        }
    }

    #[test]
    fn kills_descendants() {
        const LEAVES: (&str, &str) = ("JIRA_CLI_LEAVES", "inside");
        let stage = Stage::new();
        let env = &stage.env(&[LEAVES, FOREVER]);
        let runs = &JiraRuns::default();
        let ends: [fn(&JiraRuns); 3] = [
            |runs| runs.cancel(1),
            |runs| runs.cancel_all(),
            |runs| drop(runs.begin(Lane::List, 4)),
        ];
        for (number, end) in (1..).zip(ends) {
            let run = runs.begin(Lane::List, number);
            std::thread::scope(|scope| {
                let call = scope.spawn(|| runs.execute(&run, env, &["list"]));
                stage.wait_until("both", || stage.starts("descendant") == number as usize);
                end(runs);
                assert_eq!(code(ended(call)), "JIRA_CANCELLED");
            });
            stage.wait_for_the_end();
        }

        let hasty = hasty(Duration::from_secs(1));
        let hung = hasty.execute(&hasty.begin(Lane::List, 1), env, &["list"]);
        assert_eq!(hung.unwrap_err().code, "JIRA_TIMEOUT");
        stage.wait_for_the_end();

        // One that is left behind keeps the pipes open. All that was said counts.
        let env = stage.env(&[LEAVES, ("JIRA_CLI_FILLS", "300000,0")]);
        let run = runs.begin(Lane::List, 5);
        let output = runs.execute(&run, &env, &["list"]).unwrap();
        assert_eq!(output.stdout.len(), 300_000);
        stage.wait_for_the_end();
    }

    /// When the app quits, nobody is left who would see it to its end.
    #[test]
    fn a_cancel_alone_ends_what_runs() {
        let stage = Stage::new();
        let env = stage.env(&[("JIRA_CLI_LEAVES", "inside"), FOREVER]);
        let runs = JiraRuns::default();
        let run = runs.begin(Lane::List, 1);
        let mut command = command(&acli(&env).unwrap(), &env, &["list"]);
        let (call, _pipes) = run.start(&mut command).unwrap();
        stage.wait_for_start("descendant");
        assert!(call.ended().unwrap().is_none());
        runs.cancel_all();
        let descendant = stage.notes().last().unwrap().process;
        stage.wait_until("its end", || process_started_at(descendant).is_none());
        stage.wait_until("the end", || call.ended().unwrap().is_some());
        stage.wait_for_the_end();
    }

    /// On Windows nothing can leave.
    #[cfg(unix)]
    #[test]
    fn does_not_wait_longer_for_pipes_that_another_program_holds() {
        let stage = Stage::new();
        let runs = hasty(Duration::from_secs(2));
        let run = runs.begin(Lane::List, 1);
        let env = stage.env(&[("JIRA_CLI_LEAVES", "outside")]);
        // It could have said more.
        let held = runs.execute(&run, &env, &["list"]);
        assert_eq!(held.unwrap_err().code, "JIRA_TIMEOUT");
        stage.release("descendant");
        stage.wait_for_the_end();
    }

    #[test]
    fn gives_acli_its_arguments_and_the_login_environment_as_they_are() {
        let stage = Stage::new();
        let runs = JiraRuns::default();
        let env = stage.env(&[
            ("JIRA_CLI_ANSWER", "surroundings"),
            ("NO_COLOR", ""),
            ("TERM_PROGRAM", "iTerm.app"),
        ]);
        let args = [
            "it's \"so\"",
            "$(id) `id` *.rs %PATH% ^& | ;",
            "",
            "two\nlines",
        ];
        let run = runs.begin(Lane::Status, 1);
        let output = runs.execute(&run, &env, &args).unwrap();
        assert_eq!(stage.notes()[0].args, format!("{args:?}"));

        let said = String::from_utf8(output.stdout).unwrap();
        let (folder, variables) = said.split_once('\n').unwrap();
        let canonical = |path: &Path| path.canonicalize().unwrap();
        assert_eq!(
            canonical(Path::new(folder)),
            canonical(&std::env::temp_dir())
        );
        let told: BTreeMap<_, _> = variables
            .lines()
            .filter_map(|line| line.split_once('='))
            .collect();
        let mut expected: BTreeMap<_, _> = env
            .iter()
            .map(|(name, value)| (name.as_str(), value.as_str()))
            .collect();
        expected.insert("NO_COLOR", "1");
        assert_eq!(told, expected);
        assert!(!told.contains_key("TERM_PROGRAM"));
    }

    #[test]
    fn passes_on_what_acli_says_and_how_it_ended() {
        let stage = Stage::new();
        let runs = JiraRuns::default();
        let run = runs.begin(Lane::Connection, 1);
        let ask = |answer: &str| {
            let env = stage.env(&[("JIRA_CLI_ANSWER", answer)]);
            runs.execute(&run, &env, &["check"]).unwrap()
        };
        let malformed = ask("malformed");
        assert!(malformed.status.success());
        assert_eq!(malformed.stdout, br#"[{"key": "ABC-1", "fields": {"#);
        let refused = ask("unauthorized");
        assert_eq!(refused.status.code(), Some(1));
        assert_eq!(refused.stdout, b"");
        assert!(refused.stderr.starts_with(b"Error: unauthorized"));
    }

    #[test]
    fn says_when_there_is_no_acli() {
        let empty = tempfile::tempdir().unwrap();
        let path = ("PATH".to_owned(), empty.path().display().to_string());
        let runs = JiraRuns::default();
        for env in [HashMap::new(), HashMap::from([path])] {
            let run = runs.begin(Lane::Connection, 1);
            let missing = runs.execute(&run, &LoginEnvironment::from_map(env), &["check"]);
            assert_eq!(missing.unwrap_err().code, "JIRA_MISSING");
        }
    }

    #[cfg(unix)]
    #[test]
    fn says_when_acli_cannot_be_started() {
        use std::os::unix::fs::PermissionsExt;

        let bin = tempfile::tempdir().unwrap();
        let program = bin.path().join("acli");
        std::fs::write(&program, "#!/not/there\n").unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        let path = ("PATH".to_owned(), bin.path().display().to_string());
        let env = LoginEnvironment::from_map(HashMap::from([path]));
        let runs = JiraRuns::default();
        let broken = runs.execute(&runs.begin(Lane::List, 1), &env, &["list"]);
        assert_eq!(broken.unwrap_err().code, "JIRA_PROCESS");
    }

    #[test]
    fn knows_the_keys_of_issues() {
        for key in ["ABC-1", "A-0", "A1_B-12345"] {
            assert!(valid_key(key), "{key}");
        }
        for key in [
            "",
            "-",
            "-1",
            "ABC",
            "ABC-",
            "abc-1",
            "1AB-1",
            "_A-1",
            "A-B-1",
            "ABC-1a",
            "ABC--1",
            " ABC-1",
            "ABC-1 ",
            "ABC-1\n",
            "ABC-١",
            "ÄBC-1",
            "ABC-1,ABC-2",
            "--key",
        ] {
            assert!(!valid_key(key), "{key:?}");
        }
    }
}
