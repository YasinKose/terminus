//! Runs `acli`: never more than two at a time, never for long, and never for an
//! answer that nobody waits for any more.

use std::collections::HashMap;
use std::ops::Deref;
use std::path::{Path, PathBuf};
use std::process::{ChildStderr, ChildStdout, Command, ExitStatus, Output, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::{Condvar, Mutex};

use super::error;
use crate::claude::find_program;
use crate::pipes::{in_own_group, ChildGroup, Heard};
use crate::pty::LoginEnvironment;
use crate::ErrorPayload;

/// For one call, with all that it says.
const PATIENCE: Duration = Duration::from_secs(45);
/// Of both streams together.
const MAX_SAID_BYTES: usize = 8 * 1024 * 1024;
const MAX_CALLS: usize = 2;
/// For a change that is just being sent when the app quits.
const LAST_MOMENT: Duration = Duration::from_secs(5);
const STEP: Duration = Duration::from_millis(40);

/// What a request is for. A newer one takes the place of the older one of its
/// lane, and leaves the other lanes alone.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum Lane {
    Connection,
    List,
    Detail,
    /// Of issues that a terminal can be about.
    Titles,
    /// To read the statuses of a project. That of an issue is changed by a
    /// [`Change`], which has no lane.
    Status,
}

/// The requests that are going on, so that they can be ended. Each has a number,
/// and later ones have higher numbers, also in other lanes.
pub(crate) struct JiraRuns {
    requests: Mutex<Requests>,
    /// When a change is not being sent any more.
    sent: Condvar,
    places: Places,
    patience: Duration,
}

#[derive(Default)]
struct Requests {
    /// Of each lane, also when it has ended: older ones can come after it.
    newest: HashMap<Lane, Arc<Run>>,
    /// By a newer one, but still being ended.
    replaced: Vec<Arc<Run>>,
    /// The one that changes something in Jira.
    change: Option<Arc<Run>>,
    /// It does so now: Jira can have it before `acli` says so.
    is_sending: bool,
    /// Cancelled up to here, also ones that have not begun yet.
    cancelled: u64,
    /// The app quits.
    closed: bool,
}

/// One request. It can call `acli` more than once, one call after the other.
#[derive(Default)]
pub(crate) struct Run {
    number: u64,
    /// The call that runs now.
    call: Mutex<Option<ChildGroup>>,
    cancelled: AtomicBool,
    /// It has one for all of its calls, see [`Change`].
    has_place: bool,
    /// Only the end of the app ends it: it is about to change something.
    is_spared: AtomicBool,
}

/// The request that changes something in Jira, one at a time. Half of a change
/// cannot be taken back, so nothing but the end of the app ends it until it was
/// [sent](Self::send), and that waits a moment for it. It keeps its place between
/// its calls: whose Jira it is was looked at in the one before.
pub(crate) struct Change<'a> {
    runs: &'a JiraRuns,
    run: Arc<Run>,
    _place: Option<Place<'a>>,
}

impl Default for JiraRuns {
    fn default() -> Self {
        Self {
            requests: Mutex::default(),
            sent: Condvar::new(),
            places: Places::default(),
            patience: PATIENCE,
        }
    }
}

impl JiraRuns {
    #[cfg(test)]
    pub(super) fn with_patience(patience: Duration) -> Self {
        Self {
            patience,
            ..Self::default()
        }
    }

    /// Called before any slow work, so that a cancel always finds it.
    pub(crate) fn begin(&self, lane: Lane, number: u64) -> Arc<Run> {
        let run = Arc::new(Run {
            number,
            ..Run::default()
        });
        let mut requests = self.requests.lock();
        let newest = requests.newest.get(&lane);
        let is_late = newest.is_some_and(|newest| newest.number > number);
        let before = if is_late || requests.closed || number <= requests.cancelled {
            run.cancel();
            None
        } else {
            requests.newest.insert(lane, Arc::clone(&run))
        };
        requests.replaced.extend(before.clone());
        // Not held any more: the end of a call that is just being started has to
        // wait for that, and the other lanes should not.
        drop(requests);
        if let Some(before) = before {
            self.end(&before);
            let mut requests = self.requests.lock();
            requests.replaced.retain(|run| !Arc::ptr_eq(run, &before));
        }
        run
    }

    /// Fails while another one goes on. Waits until there is a place for it.
    pub(crate) fn begin_change(&self, number: u64) -> Result<Change<'_>, ErrorPayload> {
        let run = Arc::new(Run {
            number,
            has_place: true,
            is_spared: AtomicBool::new(true),
            ..Run::default()
        });
        let mut requests = self.requests.lock();
        if requests.closed {
            return Err(cancelled());
        }
        if requests.change.is_some() {
            let message = "another issue is being changed just now";
            return Err(error("JIRA_BUSY", message));
        }
        requests.change = Some(Arc::clone(&run));
        drop(requests);
        // Without a place it goes again.
        let mut change = Change {
            runs: self,
            run,
            _place: None,
        };
        change._place = Some(self.places.take(&change)?);
        Ok(change)
    }

    /// Ends all requests with a number up to `through`.
    pub(crate) fn cancel(&self, through: u64) {
        let mut requests = self.requests.lock();
        requests.cancelled = requests.cancelled.max(through);
        let running = requests.newest.values().chain(&requests.change);
        let ended: Vec<_> = running
            .filter(|run| run.number <= through && !run.is_spared.load(Ordering::SeqCst))
            .cloned()
            .collect();
        drop(requests);
        ended.iter().for_each(|run| self.end(run));
    }

    /// Before the app quits: ends all requests, and lets none begin any more. A
    /// change that is just being sent has a moment left before it ends, too.
    pub(crate) fn close(&self) {
        let mut requests = self.requests.lock();
        requests.closed = true;
        let reads = requests.newest.values().chain(&requests.replaced);
        let reads: Vec<_> = reads.cloned().collect();
        let change = requests.change.clone();
        drop(requests);
        reads.iter().for_each(|run| self.end(run));
        self.let_change_be_sent();
        if let Some(change) = change {
            self.end(&change);
        }
    }

    /// Waits while a change is being sent, but not for long.
    pub(crate) fn let_change_be_sent(&self) {
        let deadline = Instant::now() + LAST_MOMENT;
        let mut requests = self.requests.lock();
        while requests.is_sending && Instant::now() < deadline {
            self.sent.wait_until(&mut requests, deadline);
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
        run.proceed()?;
        let mut command = command(&acli(env)?, env, args);
        // Given back only after the call has ended: it is dropped last.
        let _place = match run.has_place {
            true => None,
            false => Some(self.places.take(run)?),
        };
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
            run.proceed()?;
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

impl Change<'_> {
    /// The call that changes something, as [`JiraRuns::execute`].
    pub(crate) fn send(
        &self,
        env: &LoginEnvironment,
        args: &[&str],
    ) -> Result<Output, ErrorPayload> {
        let mut requests = self.runs.requests.lock();
        // The app would not wait for it any more.
        if requests.closed {
            return Err(cancelled());
        }
        requests.is_sending = true;
        drop(requests);
        let said = self.runs.execute(self, env, args);
        self.is_sent();
        said
    }

    /// From now on it only reads, and ends like all others: at once if nobody
    /// waits for it any more.
    fn is_sent(&self) {
        let mut requests = self.runs.requests.lock();
        requests.is_sending = false;
        self.run.is_spared.store(false, Ordering::SeqCst);
        let is_late = requests.closed || self.run.number <= requests.cancelled;
        drop(requests);
        self.runs.sent.notify_all();
        if is_late {
            self.run.cancel();
        }
    }
}

impl Deref for Change<'_> {
    type Target = Run;

    fn deref(&self) -> &Run {
        &self.run
    }
}

impl Drop for Change<'_> {
    fn drop(&mut self) {
        let mut requests = self.runs.requests.lock();
        requests.change = None;
        // Else the end of the app would wait for one that has panicked.
        requests.is_sending = false;
        drop(requests);
        self.runs.sent.notify_all();
    }
}

impl Run {
    fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        if let Some(call) = self.call.lock().as_mut() {
            call.end_all();
        }
    }

    fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    /// An error once nobody waits for it any more.
    pub(crate) fn proceed(&self) -> Result<(), ErrorPayload> {
        if self.is_cancelled() {
            return Err(cancelled());
        }
        Ok(())
    }

    fn start(&self, command: &mut Command) -> Result<(Call<'_>, Pipes), ErrorPayload> {
        // Held until the child is known, so that a cancel cannot miss it.
        let mut call = self.call.lock();
        self.proceed()?;
        let mut child = command.spawn().map_err(failed)?;
        let pipes = (child.stdout.take(), child.stderr.take());
        *call = Some(ChildGroup::new(child));
        Ok((Call(self), pipes))
    }
}

type Pipes = (Option<ChildStdout>, Option<ChildStderr>);

/// A running `acli`. It ends when this is dropped, with all that it started.
struct Call<'a>(&'a Run);

impl Call<'_> {
    /// How it ended, when it has. What it left behind ends then: that would keep
    /// the pipes open.
    fn ended(&self) -> std::io::Result<Option<ExitStatus>> {
        let mut call = self.0.call.lock();
        let Some(group) = call.as_mut() else {
            return Ok(None);
        };
        // Once this has said how it ended, its number can be that of another
        // process. So the rest of the group ends at once, and then nobody can
        // find it here any more.
        let status = group.child.try_wait()?;
        if status.is_some() {
            group.end_all();
            *call = None;
        }
        Ok(status)
    }
}

impl Drop for Call<'_> {
    fn drop(&mut self) {
        let mut call = self.0.call.lock();
        // Killed while a cancel can still find it: the app may quit just now.
        if let Some(group) = call.as_mut() {
            group.end_all();
        }
        let group = call.take();
        // Not held while it waits: a cancel would wait, too.
        drop(call);
        if let Some(mut group) = group {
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
            run.proceed()?;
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
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    // Into others, such as that for temporary files, somebody else can put
    // something that it would read.
    if let Some(home) = std::env::home_dir() {
        command.current_dir(home);
    }
    in_own_group(&mut command);
    command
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

    const LANES: [Lane; 5] = [
        Lane::Connection,
        Lane::List,
        Lane::Detail,
        Lane::Titles,
        Lane::Status,
    ];

    /// For what takes no time, also on a loaded computer.
    const SOON: Duration = Duration::from_secs(20);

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
        let [check, list, detail, _, status] = LANES.map(|lane| runs.begin(lane, 1));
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
            calls.push(call(&status, "statuses"));
            calls.push(call(&check, "check"));
            for name in ["statuses", "check", "view", "list"] {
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
        runs.close();
        for run in &last {
            assert_eq!(code(late(run)), "JIRA_CANCELLED");
        }
        // The app quits, and nobody would end it.
        for lane in LANES {
            assert_eq!(code(late(&runs.begin(lane, 10))), "JIRA_CANCELLED");
        }
        let late_spawn_count = stage.starts("late");
        assert_eq!(late_spawn_count, 0);
        assert_eq!(stage.starts("list"), 1 + LANES.len());
    }

    #[test]
    fn does_not_start_what_is_cancelled_while_it_waits_for_a_place() {
        let stage = Stage::new();
        let runs = &JiraRuns::default();
        let held = &stage.env(&[("JIRA_CLI_HOLD", "others")]);
        std::thread::scope(|scope| {
            let others = [(Lane::Detail, "view"), (Lane::Status, "statuses")];
            let others = others.map(|(lane, name)| {
                let run = runs.begin(lane, 1);
                let call = scope.spawn(move || runs.execute(&run, held, &[name]));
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
            stage.release("others");
            for call in others {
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
        assert!(run.call.lock().is_none());
        assert_eq!(stage.starts("late"), 0);
    }

    #[test]
    fn a_newer_request_ends_the_older_one_of_its_lane() {
        let stage = Stage::new();
        let runs = &JiraRuns::default();
        let old = &runs.begin(Lane::Detail, 1);
        let list = &runs.begin(Lane::List, 2);
        let held = &stage.env(&[FOREVER]);
        std::thread::scope(|scope| {
            let call = scope.spawn(move || runs.execute(old, held, &["view"]));
            stage.wait_for_start("view");
            let new = runs.begin(Lane::Detail, 3);
            assert_eq!(code(ended(call)), "JIRA_CANCELLED");
            let env = stage.env(&[]);
            runs.execute(&new, &env, &["view"]).unwrap();
            runs.execute(list, &env, &["list"]).unwrap();
        });
        stage.wait_for_the_end();
    }

    #[test]
    fn a_slow_start_keeps_only_those_waiting_that_end_it() {
        let runs = &JiraRuns::default();
        let slow = runs.begin(Lane::List, 1);
        let is_waiting = |call: &ScopedJoinHandle<'_, ()>| {
            // It could still be on its way there, which proves nothing wrong.
            std::thread::sleep(Duration::from_millis(50));
            !call.is_finished()
        };
        std::thread::scope(|scope| {
            // As while the system starts its process.
            let starting = slow.call.lock();
            let cancel = scope.spawn(|| runs.cancel(1));
            assert!(is_waiting(&cancel));
            let newer = scope.spawn(|| drop(runs.begin(Lane::List, 2)));
            assert!(is_waiting(&newer));
            let others = scope.spawn(|| {
                assert!(!runs.begin(Lane::Detail, 3).is_cancelled());
                runs.cancel(0);
            });
            let since = Instant::now();
            while !others.is_finished() && since.elapsed() < SOON {
                std::thread::sleep(Duration::from_millis(5));
            }
            let is_free = others.is_finished();
            // Before it can fail: the others would wait without an end.
            drop(starting);
            assert!(is_free);
        });
        assert!(slow.is_cancelled());
    }

    #[test]
    fn close_also_ends_what_is_just_being_replaced() {
        let runs = &JiraRuns::default();
        let slow = runs.begin(Lane::List, 1);
        std::thread::scope(|scope| {
            // As while the system starts its process.
            let starting = slow.call.lock();
            let newer = scope.spawn(|| drop(runs.begin(Lane::List, 2)));
            let since = Instant::now();
            // Only its end is left to do then.
            while !slow.is_cancelled() && since.elapsed() < SOON {
                std::thread::sleep(Duration::from_millis(5));
            }
            let close = scope.spawn(|| runs.close());
            // It could still be on its way there, which proves nothing wrong.
            std::thread::sleep(Duration::from_millis(50));
            let waits = !close.is_finished();
            // Before it can fail: the others would wait without an end.
            drop(starting);
            assert!(waits);
            newer.join().unwrap();
        });
        assert!(runs.requests.lock().replaced.is_empty());
    }

    #[test]
    fn a_change_goes_on_until_it_is_sent() {
        let stage = Stage::new();
        let runs = &JiraRuns::default();
        let held = &stage.env(&[("JIRA_CLI_HOLD", "change")]);
        let change = &runs.begin_change(2).unwrap();
        std::thread::scope(|scope| {
            let call = scope.spawn(move || runs.execute(change, held, &["change"]));
            stage.wait_for_start("change");
            // The view is closed, and opened again.
            runs.cancel(7);
            for lane in LANES {
                assert!(!runs.begin(lane, 8).is_cancelled());
            }
            assert!(!change.is_cancelled());
            stage.release("change");
            assert!(ended(call).unwrap().status.success());
        });
        // It only reads from here on, for a view that is not there any more.
        assert!(!change.is_cancelled());
        change.is_sent();
        let late = runs.execute(change, &stage.env(&[]), &["late"]);
        assert_eq!(code(late), "JIRA_CANCELLED");
        assert_eq!(stage.starts("late"), 0);
    }

    #[test]
    fn a_change_that_is_sent_ends_with_the_others() {
        let stage = Stage::new();
        let runs = &JiraRuns::default();
        let change = &runs.begin_change(4).unwrap();
        change.is_sent();
        let held = &stage.env(&[FOREVER]);
        std::thread::scope(|scope| {
            let call = scope.spawn(move || runs.execute(change, held, &["view"]));
            stage.wait_for_start("view");
            // That was for older ones.
            runs.cancel(3);
            assert!(!change.is_cancelled());
            runs.cancel(4);
            assert_eq!(code(ended(call)), "JIRA_CANCELLED");
        });
        stage.wait_for_the_end();
    }

    #[test]
    fn makes_one_change_at_a_time() {
        let runs = JiraRuns::default();
        let first = runs.begin_change(1).unwrap();
        assert_eq!(runs.begin_change(2).err().unwrap().code, "JIRA_BUSY");
        drop(first);
        // Also one from before a cancel: the user has confirmed it.
        runs.cancel(9);
        assert!(!runs.begin_change(3).unwrap().is_cancelled());
        assert!(runs.requests.lock().change.is_none());
    }

    #[test]
    fn the_end_of_the_app_ends_a_change() {
        let stage = Stage::new();
        let runs = &JiraRuns::default();
        let change = &runs.begin_change(1).unwrap();
        let held = &stage.env(&[FOREVER]);
        std::thread::scope(|scope| {
            let call = scope.spawn(move || runs.execute(change, held, &["change"]));
            stage.wait_for_start("change");
            runs.close();
            assert_eq!(code(ended(call)), "JIRA_CANCELLED");
        });
        stage.wait_for_the_end();
        let after = JiraRuns::default();
        after.close();
        assert_eq!(after.begin_change(2).err().unwrap().code, "JIRA_CANCELLED");
    }

    /// Whose Jira it is was looked at in the call before, and nothing may take
    /// long in between.
    #[test]
    fn a_change_keeps_its_place_between_its_calls() {
        let stage = Stage::new();
        let runs = &JiraRuns::default();
        let held = &stage.env(&[("JIRA_CLI_HOLD", "others")]);
        std::thread::scope(|scope| {
            let list = runs.begin(Lane::List, 1);
            let list = scope.spawn(move || runs.execute(&list, held, &["list"]));
            stage.wait_for_start("list");
            let change = runs.begin_change(2).unwrap();
            let detail = runs.begin(Lane::Detail, 3);
            let detail = scope.spawn(move || runs.execute(&detail, held, &["view"]));
            let env = stage.env(&[]);
            for name in ["check", "change"] {
                runs.execute(&change, &env, &[name]).unwrap();
                std::thread::sleep(Duration::from_millis(100));
                assert_eq!(stage.starts("view"), 0);
            }
            drop(change);
            stage.wait_for_start("view");
            stage.release("others");
            ended(list).unwrap();
            ended(detail).unwrap();
        });
        assert_eq!(stage.peak(), 2);
    }

    /// Two others can have both places, and the app can quit meanwhile.
    #[test]
    fn a_change_that_gets_no_place_is_none() {
        let runs = &JiraRuns::default();
        let run = Run::default();
        let others = [runs.places.take(&run), runs.places.take(&run)];
        std::thread::scope(|scope| {
            let waiting = scope.spawn(|| runs.begin_change(1).err().unwrap().code);
            let since = Instant::now();
            while runs.requests.lock().change.is_none() && since.elapsed() < SOON {
                std::thread::sleep(Duration::from_millis(5));
            }
            runs.close();
            assert_eq!(waiting.join().unwrap(), "JIRA_CANCELLED");
        });
        assert!(runs.requests.lock().change.is_none());
        drop(others);
    }

    #[test]
    fn a_call_that_panics_gives_its_place_back() {
        let places = Arc::new(Places::default());
        let take = |then: fn(Arc<Places>) -> bool| {
            let places = Arc::clone(&places);
            std::thread::spawn(move || then(places))
        };
        for _ in 0..MAX_CALLS {
            let call = take(|places| {
                let _place = places.take(&Run::default());
                panic!("this one is on purpose");
            });
            assert!(call.join().is_err());
        }
        let all = take(|places| {
            let run = Run::default();
            let all: Vec<_> = (0..MAX_CALLS).map(|_| places.take(&run)).collect();
            all.iter().all(Result::is_ok)
        });
        let since = Instant::now();
        while !all.is_finished() {
            // Else a missing place would only show as a test without an end.
            assert!(since.elapsed() < SOON);
            std::thread::sleep(Duration::from_millis(5));
        }
        assert!(all.join().unwrap());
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

        let hasty = JiraRuns::with_patience(Duration::from_millis(300));
        for number in 1..=3 {
            // Each gives its place back.
            let run = hasty.begin(Lane::List, number);
            let hung = hasty.execute(&run, &stage.env(&[FOREVER]), &["list"]);
            assert_eq!(hung.unwrap_err().code, "JIRA_TIMEOUT");
        }
        stage.wait_for_the_end();
    }

    #[test]
    fn kills_descendants() {
        const LEAVES: (&str, &str) = ("JIRA_CLI_LEAVES", "inside");
        let stage = Stage::new();
        let env = &stage.env(&[LEAVES, FOREVER]);
        let runs = &JiraRuns::default();
        let ends: [fn(&JiraRuns); 3] = [
            |runs| runs.cancel(1),
            |runs| drop(runs.begin(Lane::List, 3)),
            |runs| runs.close(),
        ];
        for (so_far, (number, end)) in (1..).zip([1, 2, 4].into_iter().zip(ends)) {
            let run = runs.begin(Lane::List, number);
            std::thread::scope(|scope| {
                let call = scope.spawn(|| runs.execute(&run, env, &["list"]));
                stage.wait_until("both", || stage.starts("descendant") == so_far);
                end(runs);
                assert_eq!(code(ended(call)), "JIRA_CANCELLED");
            });
            stage.wait_for_the_end();
        }

        let hasty = JiraRuns::with_patience(Duration::from_secs(1));
        let hung = hasty.execute(&hasty.begin(Lane::List, 1), env, &["list"]);
        assert_eq!(hung.unwrap_err().code, "JIRA_TIMEOUT");
        stage.wait_for_the_end();

        // One that is left behind keeps the pipes open. All that was said counts.
        let env = stage.env(&[LEAVES, ("JIRA_CLI_FILLS", "300000,0")]);
        let runs = JiraRuns::default();
        let run = runs.begin(Lane::List, 1);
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
        runs.close();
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
        let runs = JiraRuns::with_patience(Duration::from_secs(2));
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
            canonical(&std::env::home_dir().unwrap())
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
        let refused = ask("jira");
        assert_eq!(refused.status.code(), Some(1));
        assert_eq!(refused.stdout, b"");
        let said = String::from_utf8(refused.stderr).unwrap();
        assert!(
            said.starts_with("\u{2717} Error: unknown command"),
            "{said}"
        );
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
