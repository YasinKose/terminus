use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender, SyncSender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use parking_lot::RwLock;
use portable_pty::{Child, ChildKiller, MasterPty, PtySize};

use serde::Serialize;

use super::events::PtyEvent;
use super::output::{decode_utf8, FlowGate};
#[cfg(unix)]
use super::process_title::process_name;
use super::process_title::recognized_process_title;
use super::profile::ResolvedProfile;
use super::prompt::TypedInput;
#[cfg(unix)]
use super::prompt::{edits_a_line, is_known_shell};
#[cfg(windows)]
use super::windows_processes::{all_processes, process_started_at, recent_processes};
use crate::platform::env_value;
use crate::AppError;

const READ_BUFFER_BYTES: usize = 8 * 1024;
/// Reads buffered between the reader and the emitter before the reader blocks.
const READ_QUEUE_LEN: usize = 256;
const COALESCE_MAX_BYTES: usize = 64 * 1024;
/// Minimum spacing between small output events while output keeps coming.
const COALESCE_WINDOW: Duration = Duration::from_millis(8);
const CLOSE_WAIT: Duration = Duration::from_millis(500);
const FORCE_CLOSE_WAIT: Duration = Duration::from_millis(500);
/// What a program may take to save its work after the shell around it has ended.
#[cfg(unix)]
const SAVE_WAIT: Duration = Duration::from_secs(5);
const THREAD_JOIN_WAIT: Duration = Duration::from_millis(250);
const PROCESS_POLL_INTERVAL: Duration = Duration::from_millis(250);
/// For a program that does not read what it gets.
const WRITE_PATIENCE: Duration = Duration::from_secs(2);
const PROMPT_POLL_INTERVAL: Duration = Duration::from_millis(20);
/// A prompt is complete once nothing was written for this long.
const PROMPT_SETTLE: Duration = Duration::from_millis(100);
/// On Windows a Linux inside it is asked, which can have to start before that.
const PROMPT_WAIT: Duration = Duration::from_secs(if cfg!(windows) { 5 } else { 2 });
/// Start-up files can take long, and nobody waits for the command.
pub const UNASKED_PROMPT_WAIT: Duration = Duration::from_secs(if cfg!(windows) { 20 } else { 15 });
/// Tenths of a second that Linux waits for the prompt before it answers.
#[cfg(windows)]
const LOOKS_IN_LINUX: u32 = 10;
/// Before the shell there is looked for again.
#[cfg(windows)]
const START_POLL_INTERVAL: Duration = Duration::from_millis(300);

/// Tells the page. It must not wait for the manager, which can hold its locks
/// while it tells something itself.
pub type EventSink = Arc<dyn Fn(PtyEvent) + Send + Sync>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SessionLifecycle {
    Starting,
    Running,
    Exited { code: Option<i32> },
    Error { message: String },
    Closing,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub session_id: String,
    pub lifecycle: SessionLifecycle,
    pub cwd: PathBuf,
    pub cols: u16,
    pub rows: u16,
    pub foreground_process_title: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PromptState {
    Ready(TypedInput),
    /// A program or a question has the terminal, or no known shell runs in it.
    Busy,
    /// The user has typed something that is not finished.
    Unfinished,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CommandRun {
    Started,
    Busy,
    Unfinished,
    /// The caller no longer wants it.
    Unwanted,
}

/// What has the terminal.
struct Front {
    /// Of a known agent.
    title: Option<String>,
    is_shell: bool,
}

/// A shell that waits for a command.
struct Prompt {
    shell: String,
    /// The key that makes it drop what stands there, unless it was turned off.
    interrupt: Option<u8>,
}

/// How long after the last output a program can still begin or end.
#[cfg(windows)]
const LAST_CHANGE: Duration = Duration::from_millis(500);
/// It means reading files of the other system, and the first look has to find
/// the shell there.
#[cfg(windows)]
const LAST_CHANGE_IN_LINUX: Duration = Duration::from_secs(3);
#[cfg(windows)]
const LINUX_POLL_INTERVAL: Duration = Duration::from_secs(1);

/// When to look again at what runs in a terminal.
#[cfg(windows)]
#[derive(Default)]
struct Looked {
    seq: Option<u64>,
    due: Option<Instant>,
    /// Not before, in a Linux inside Windows.
    next: Option<Instant>,
    /// Looks in a row that have failed there.
    misses: u32,
}

/// As [`PtySession::front`]. A look that fails says nothing, and is repeated.
#[cfg(windows)]
fn look_in_linux(looked: &mut Looked, linux: &crate::wsl::Here) -> Option<Front> {
    let due = looked.due?;
    let now = Instant::now();
    if looked.next.is_some_and(|next| now < next) {
        return None;
    }
    let in_front = linux.in_front();
    looked.misses = in_front.as_ref().map_or(looked.misses + 1, |_| 0);
    // Up to 16 times as long, when there is nothing to be found.
    let pause = LINUX_POLL_INTERVAL * (1 << looked.misses.saturating_sub(3).min(4));
    looked.next = Some(Instant::now() + pause);
    let (_, name) = in_front?;
    if now >= due {
        looked.due = None;
    }
    Some(Front {
        title: name
            .as_deref()
            .and_then(recognized_process_title)
            .map(str::to_owned),
        is_shell: name.is_none(),
    })
}

/// For the thread that writes.
struct Typing {
    data: Vec<u8>,
    condition: Option<Condition>,
}

struct Condition {
    still: Box<dyn FnOnce() -> bool + Send>,
    /// By whoever comes first: the thread that writes, or the one that waits
    /// and gives up.
    is_settled: Arc<AtomicBool>,
    written: Sender<bool>,
}

pub struct PtySession {
    pub session_id: String,
    pub cwd: PathBuf,
    /// Where the shell itself has said that it is.
    told_dir: Mutex<Option<PathBuf>>,
    master: Mutex<Option<Box<dyn MasterPty + Send>>>,
    writer: Mutex<Option<Sender<Typing>>>,
    write_failed: AtomicBool,
    input: Mutex<TypedInput>,
    /// How the user wants the shell to be.
    profile: ResolvedProfile,
    #[cfg(windows)]
    linux: Option<crate::wsl::Here>,
    flow: FlowGate,
    child_killer: Mutex<Option<Box<dyn ChildKiller + Send + Sync>>>,
    child_process_id: Option<u32>,
    lifecycle: RwLock<SessionLifecycle>,
    cols: AtomicU64,
    rows: AtomicU64,
    seq: AtomicU64,
    sink: RwLock<EventSink>,
    closing: AtomicBool,
    /// Another shell takes its place.
    is_replaced: AtomicBool,
    /// Somebody gave it a size since it started.
    has_own_size: AtomicBool,
    exit_emitted: AtomicBool,
    foreground_process_title: RwLock<Option<String>>,
    reader_join: Mutex<Option<JoinHandle<()>>>,
    emitter_join: Mutex<Option<JoinHandle<()>>>,
    waiter_join: Mutex<Option<JoinHandle<()>>>,
    process_monitor_join: Mutex<Option<JoinHandle<()>>>,
}

impl PtySession {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        session_id: String,
        cwd: PathBuf,
        profile: ResolvedProfile,
        master: Box<dyn MasterPty + Send>,
        mut writer: Box<dyn Write + Send>,
        child: Box<dyn Child + Send + Sync>,
        cols: u16,
        rows: u16,
        sink: EventSink,
        mut reader: Box<dyn Read + Send>,
    ) -> Arc<Self> {
        let child_process_id = child.process_id();
        let child_killer = child.clone_killer();
        let (write_tx, write_rx) = mpsc::channel::<Typing>();
        let session = Arc::new(Self {
            session_id: session_id.clone(),
            cwd,
            told_dir: Mutex::new(None),
            master: Mutex::new(Some(master)),
            writer: Mutex::new(Some(write_tx)),
            write_failed: AtomicBool::new(false),
            input: Mutex::new(TypedInput::default()),
            #[cfg(windows)]
            linux: crate::wsl::Here::of(&profile),
            profile,
            flow: FlowGate::default(),
            child_killer: Mutex::new(Some(child_killer)),
            child_process_id,
            lifecycle: RwLock::new(SessionLifecycle::Starting),
            cols: AtomicU64::new(cols as u64),
            rows: AtomicU64::new(rows as u64),
            seq: AtomicU64::new(0),
            sink: RwLock::new(sink),
            closing: AtomicBool::new(false),
            is_replaced: AtomicBool::new(false),
            has_own_size: AtomicBool::new(false),
            exit_emitted: AtomicBool::new(false),
            foreground_process_title: RwLock::new(None),
            reader_join: Mutex::new(None),
            emitter_join: Mutex::new(None),
            waiter_join: Mutex::new(None),
            process_monitor_join: Mutex::new(None),
        });

        {
            let mut life = session.lifecycle.write();
            *life = SessionLifecycle::Running;
        }
        session.emit(PtyEvent::Started {
            session_id: session_id.clone(),
            cwd: session.cwd.clone(),
        });

        let (read_tx, read_rx) = mpsc::sync_channel::<Vec<u8>>(READ_QUEUE_LEN);
        let reader_handle = thread::Builder::new()
            .name(format!("pty-reader-{}", session_id))
            .spawn(move || read_loop(&mut reader, &read_tx))
            .expect("spawn reader");

        let emitter_session = Arc::clone(&session);
        let emitter_handle = thread::Builder::new()
            .name(format!("pty-emitter-{}", session_id))
            .spawn(move || emitter_session.emit_loop(&read_rx))
            .expect("spawn emitter");

        // Writes block while the child is not reading. A dedicated thread keeps
        // them ordered without ever stalling the caller (the UI main thread).
        // It holds no session reference: dropping the sender ends it.
        let writer_session = Arc::downgrade(&session);
        thread::Builder::new()
            .name(format!("pty-writer-{}", session_id))
            .spawn(move || {
                for Typing { data, condition } in write_rx {
                    let mut written = None;
                    if let Some(condition) = condition {
                        if condition.is_settled.swap(true, Ordering::SeqCst) {
                            continue;
                        }
                        if !(condition.still)() {
                            let _ = condition.written.send(false);
                            continue;
                        }
                        written = Some(condition.written);
                    }
                    if writer
                        .write_all(&data)
                        .and_then(|()| writer.flush())
                        .is_err()
                    {
                        if let Some(session) = writer_session.upgrade() {
                            session.write_failed.store(true, Ordering::SeqCst);
                        }
                        break;
                    }
                    if let Some(written) = written {
                        let _ = written.send(true);
                    }
                }
            })
            .expect("spawn writer");

        let waiter_session = Arc::clone(&session);
        let waiter_handle = thread::Builder::new()
            .name(format!("pty-wait-{}", session_id))
            .spawn(move || {
                waiter_session.wait_child(child);
            })
            .expect("spawn waiter");

        let monitor_session = Arc::clone(&session);
        let monitor_handle = thread::Builder::new()
            .name(format!("pty-process-monitor-{}", session_id))
            .spawn(move || {
                monitor_session.monitor_foreground_process();
            })
            .expect("spawn process monitor");

        *session.reader_join.lock().expect("reader_join") = Some(reader_handle);
        *session.emitter_join.lock().expect("emitter_join") = Some(emitter_handle);
        *session.waiter_join.lock().expect("waiter_join") = Some(waiter_handle);
        *session
            .process_monitor_join
            .lock()
            .expect("process_monitor_join") = Some(monitor_handle);

        session
    }

    pub fn info(&self) -> SessionInfo {
        SessionInfo {
            session_id: self.session_id.clone(),
            lifecycle: self.lifecycle.read().clone(),
            cwd: self.cwd.clone(),
            cols: self.cols.load(Ordering::SeqCst) as u16,
            rows: self.rows.load(Ordering::SeqCst) as u16,
            foreground_process_title: self.foreground_process_title.read().clone(),
        }
    }

    pub fn set_sink(&self, sink: EventSink) {
        self.swap_sink(sink);
    }

    fn swap_sink(&self, sink: EventSink) -> EventSink {
        let before = std::mem::replace(&mut *self.sink.write(), sink);
        self.flow.reset();
        before
    }

    /// Falls silent for a shell that takes its place, which gets the sink. None
    /// when this one stays: it has ended, or the user has typed since `typed`.
    pub(super) fn give_way(&self, typed: TypedInput) -> Option<EventSink> {
        let input = self.input.lock().expect("input");
        // Held as well, so it cannot end in between.
        let lifecycle = self.lifecycle.read();
        if *input != typed || *lifecycle != SessionLifecycle::Running {
            return None;
        }
        self.is_replaced.store(true, Ordering::SeqCst);
        Some(self.swap_sink(Arc::new(|_| {})))
    }

    /// What the user has typed since the shell started.
    pub fn typed(&self) -> TypedInput {
        *self.input.lock().expect("input")
    }

    pub fn ack_output(&self, seq: u64) {
        self.flow.ack(seq);
    }

    /// False when another shell has taken its place, which should get it.
    pub(super) fn write_input(&self, data: &str) -> Result<bool, AppError> {
        // Written under the lock, so nothing typed for the user comes between.
        let mut input = self.input.lock().expect("input");
        if self.is_replaced.load(Ordering::SeqCst) {
            return Ok(false);
        }
        input.note(data);
        self.write_data(data).map(|()| true)
    }

    /// Waits until the shell can take a command that the user did not type.
    /// `unasked`: the user did not ask for it now, so any key of theirs, also
    /// one from before, calls it off.
    pub fn wait_for_prompt(&self, unasked: bool) -> PromptState {
        let patience = if unasked {
            UNASKED_PROMPT_WAIT
        } else {
            PROMPT_WAIT
        };
        self.wait_for_prompt_until(unasked, Instant::now() + patience)
    }

    /// The same, for those who may have to wait for another one after it.
    pub fn wait_for_prompt_until(&self, unasked: bool, deadline: Instant) -> PromptState {
        loop {
            let input = *self.input.lock().expect("input");
            if input.unfinished || (unasked && input.count > 0) {
                return PromptState::Unfinished;
            }
            if self.comes_to_prompt() {
                return PromptState::Ready(input);
            }
            if Instant::now() >= deadline || !self.is_running() {
                return PromptState::Busy;
            }
            thread::sleep(PROMPT_POLL_INTERVAL);
        }
    }

    /// Runs a command at the prompt that `wait_for_prompt` found. Types nothing
    /// when the user has typed since, or when a program has the terminal.
    /// `wanted` is asked last, as a new prompt can take a while.
    pub fn run_at_prompt(
        &self,
        typed: TypedInput,
        command: &str,
        wanted: impl FnOnce() -> bool,
    ) -> Result<CommandRun, AppError> {
        // Enter does not always end a command: a quote may still be open.
        if typed.count > 0 && !self.interrupt_prompt(typed)? {
            return Ok(self.why_not(typed));
        }
        if !wanted() {
            return Ok(CommandRun::Unwanted);
        }
        Ok(if self.type_command(typed, command)? {
            CommandRun::Started
        } else {
            self.why_not(typed)
        })
    }

    /// False when nothing was typed, as [`Self::hold_prompt`] says.
    fn type_command(&self, typed: TypedInput, command: &str) -> Result<bool, AppError> {
        let Some(mut input) = self.hold_prompt(typed) else {
            return Ok(false);
        };
        self.write_data(&format!("{command}\r"))?;
        input.count += 1;
        Ok(true)
    }

    /// While this is held, nothing that the user types comes between the shell
    /// that waits for a command and what is written then. None when it does not
    /// wait for one, or when they have typed since `typed`.
    fn hold_prompt(&self, typed: TypedInput) -> Option<MutexGuard<'_, TypedInput>> {
        // What Windows tells takes too long to hold up what somebody types.
        #[cfg(windows)]
        let is_free = self.takes_commands();
        let input = self.input.lock().expect("input");
        #[cfg(not(windows))]
        let is_free = self.takes_commands();
        let is_same = *input == typed && !self.is_replaced.load(Ordering::SeqCst);
        (is_free && is_same).then_some(input)
    }

    /// Runs what the user chose just now, while they look at this terminal. False
    /// when nothing was typed: a program has the terminal, or something stands
    /// on the line already.
    pub fn run_if_free(&self, command: &str) -> Result<bool, AppError> {
        self.run_if(command, |input| !input.unfinished)
    }

    fn run_if(
        &self,
        command: &str,
        fits: impl FnOnce(&TypedInput) -> bool,
    ) -> Result<bool, AppError> {
        let typed = self.typed();
        Ok(fits(&typed) && self.type_command(typed, command)?)
    }

    fn why_not(&self, typed: TypedInput) -> CommandRun {
        if *self.input.lock().expect("input") == typed {
            CommandRun::Busy
        } else {
            CommandRun::Unfinished
        }
    }

    /// Makes the shell drop what it has read so far. False when it does not
    /// answer with a new prompt.
    fn interrupt_prompt(&self, typed: TypedInput) -> Result<bool, AppError> {
        let Some(Prompt {
            shell,
            interrupt: Some(key),
        }) = self.prompt()
        else {
            return Ok(false);
        };
        let output = || self.seq.load(Ordering::SeqCst);
        let before = output();
        {
            let Some(_input) = self.hold_prompt(typed) else {
                return Ok(false);
            };
            self.write_data(&char::from(key).to_string())?;
        }
        let deadline = Instant::now() + PROMPT_WAIT;
        // fish shows nothing when there was nothing to drop.
        let silent = shell == "fish";
        let silent_until = Instant::now() + PROMPT_SETTLE * 3;
        while output() == before {
            let now = Instant::now();
            if silent && now >= silent_until {
                return Ok(self.at_prompt());
            }
            if now >= deadline || !self.is_running() {
                return Ok(false);
            }
            thread::sleep(PROMPT_POLL_INTERVAL);
        }
        let mut last = (output(), Instant::now());
        while Instant::now() < deadline && self.is_running() {
            if output() != last.0 {
                last = (output(), Instant::now());
            } else if last.1.elapsed() >= PROMPT_SETTLE && self.at_prompt() {
                return Ok(true);
            }
            thread::sleep(PROMPT_POLL_INTERVAL);
        }
        Ok(false)
    }

    pub fn write_data(&self, data: &str) -> Result<(), AppError> {
        self.send(Typing {
            data: data.as_bytes().to_vec(),
            condition: None,
        })
    }

    /// Writes what the user has sent from elsewhere in the app, if they have
    /// done nothing here since [`TypedInput::acts`] was `acts`. `still` is asked
    /// right before it is written. Gives the new number, also while the program
    /// does not read it yet, or None when nothing was written, and nothing will
    /// be.
    pub fn write_if(
        &self,
        data: &str,
        acts: u64,
        still: impl FnOnce() -> bool + Send + 'static,
    ) -> Result<Option<u64>, AppError> {
        let is_settled = Arc::new(AtomicBool::new(false));
        let (written, result) = mpsc::channel();
        let acts = {
            let mut input = self.input.lock().expect("input");
            if self.is_replaced.load(Ordering::SeqCst) || input.acts() != acts {
                return Ok(None);
            }
            self.send(Typing {
                data: data.as_bytes().to_vec(),
                condition: Some(Condition {
                    still: Box::new(still),
                    is_settled: Arc::clone(&is_settled),
                    written,
                }),
            })?;
            // Whatever comes of it, nobody can write on what was seen before.
            input.note(data);
            input.acts()
        };
        let failed = || AppError::Message("write failed: PTY writer stopped".into());
        match result.recv_timeout(WRITE_PATIENCE) {
            Ok(is_written) => return Ok(is_written.then_some(acts)),
            Err(RecvTimeoutError::Disconnected) => return Err(failed()),
            Err(RecvTimeoutError::Timeout) => {}
        }
        // The program does not read what was written before. It must not get
        // this one later, when it means something else.
        if !is_settled.swap(true, Ordering::SeqCst) {
            return Ok(None);
        }
        match result.recv_timeout(WRITE_PATIENCE) {
            Ok(is_written) => Ok(is_written.then_some(acts)),
            // On its way, and nobody can take it back.
            Err(RecvTimeoutError::Timeout) => Ok(Some(acts)),
            Err(RecvTimeoutError::Disconnected) => Err(failed()),
        }
    }

    fn send(&self, typing: Typing) -> Result<(), AppError> {
        if self.closing.load(Ordering::SeqCst) {
            return Err(AppError::session_not_found(format!(
                "session {} is closing",
                self.session_id
            )));
        }
        if self.write_failed.load(Ordering::SeqCst) {
            return Err(AppError::Message(format!(
                "write failed: session {} no longer accepts input",
                self.session_id
            )));
        }
        let guard = self.writer.lock().expect("writer");
        let writer = guard.as_ref().ok_or_else(|| {
            AppError::session_not_found(format!("session {} has no writer", self.session_id))
        })?;
        writer
            .send(typing)
            .map_err(|_| AppError::Message("write failed: PTY writer stopped".into()))
    }

    /// False when another shell has taken its place, which may not know it.
    pub(super) fn resize(&self, rows: u16, cols: u16) -> Result<bool, AppError> {
        let result = {
            let master = self.master.lock().expect("master");
            self.has_own_size.store(true, Ordering::SeqCst);
            self.resize_to(master.as_deref(), rows, cols)
        };
        if self.is_replaced.load(Ordering::SeqCst) {
            return Ok(false);
        }
        result.map(|()| true)
    }

    /// Takes the size that the shell before it had last, unless it was given one
    /// itself. Keeps the one it has when it cannot.
    pub(super) fn catch_up(&self, rows: u16, cols: u16) {
        let master = self.master.lock().expect("master");
        if !self.has_own_size.load(Ordering::SeqCst) {
            let _ = self.resize_to(master.as_deref(), rows, cols);
        }
    }

    fn resize_to(
        &self,
        master: Option<&(dyn MasterPty + Send)>,
        rows: u16,
        cols: u16,
    ) -> Result<(), AppError> {
        let master = master.ok_or_else(|| {
            AppError::session_not_found(format!("session {} has no master", self.session_id))
        })?;
        master
            .resize(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| AppError::Message(format!("resize failed: {e}")))?;
        self.rows.store(rows as u64, Ordering::SeqCst);
        self.cols.store(cols as u64, Ordering::SeqCst);
        Ok(())
    }

    pub fn teardown_close(&self) {
        if self
            .closing
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            self.join_threads_bounded(THREAD_JOIN_WAIT);
            return;
        }

        {
            let mut life = self.lifecycle.write();
            *life = SessionLifecycle::Closing;
        }
        self.flow.close();

        let foreground_process_group = self.foreground_process_group();
        {
            let mut writer = self.writer.lock().expect("writer");
            *writer = None;
        }
        {
            let mut master = self.master.lock().expect("master");
            *master = None;
        }

        self.request_graceful_shutdown(foreground_process_group);
        if !self.wait_for_waiter(CLOSE_WAIT) {
            self.force_shutdown(foreground_process_group);
            self.wait_for_waiter(FORCE_CLOSE_WAIT);
        }
        #[cfg(unix)]
        if let (Some(group), Some(shell)) = (
            foreground_process_group.filter(|group| *group > 0),
            self.shell_process(),
        ) {
            thread::spawn(move || end_leftovers(group, shell, SAVE_WAIT));
        }

        self.join_threads_bounded(THREAD_JOIN_WAIT);
    }

    fn wait_child(&self, mut child: Box<dyn Child + Send + Sync>) {
        let status = child.wait().ok();
        *self.child_killer.lock().expect("child_killer") = None;
        if self.closing.load(Ordering::SeqCst) {
            return;
        }
        let code = status.map(|s| s.exit_code() as i32);
        self.finish_exit(code);
    }

    fn finish_exit(&self, code: Option<i32>) {
        if self
            .exit_emitted
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return;
        }

        {
            self.update_foreground_process_title(None);
            let mut life = self.lifecycle.write();
            *life = SessionLifecycle::Exited { code };
        }

        self.emit(PtyEvent::Exited {
            session_id: self.session_id.clone(),
            code,
        });
    }

    /// Sends output as soon as it arrives when the session was idle, and
    /// batches it once events would otherwise follow each other too closely.
    fn emit_loop(&self, reads: &Receiver<Vec<u8>>) {
        let mut pending: Vec<u8> = Vec::new();
        let mut last_emit: Option<Instant> = None;

        while let Ok(chunk) = reads.recv() {
            pending.extend_from_slice(&chunk);
            let window_end = last_emit.map(|at| at + COALESCE_WINDOW);
            while pending.len() < COALESCE_MAX_BYTES {
                let wait = window_end
                    .map(|end| end.saturating_duration_since(Instant::now()))
                    .unwrap_or_default();
                match reads.recv_timeout(wait) {
                    Ok(chunk) => pending.extend_from_slice(&chunk),
                    Err(RecvTimeoutError::Timeout | RecvTimeoutError::Disconnected) => break,
                }
            }
            self.emit_output(decode_utf8(&mut pending));
            last_emit = Some(Instant::now());
        }

        self.emit_output(String::from_utf8_lossy(&pending).into_owned());
    }

    fn emit_output(&self, data: String) {
        if data.is_empty() {
            return;
        }
        self.flow.wait_for_capacity();
        let seq = self.seq.fetch_add(1, Ordering::SeqCst) + 1;
        self.flow.sent(seq, data.len());
        self.emit(PtyEvent::Output {
            session_id: self.session_id.clone(),
            seq,
            data,
        });
    }

    fn emit(&self, event: PtyEvent) {
        // Held meanwhile, so nothing comes after the sink was given away.
        let sink = self.sink.read();
        sink(event);
    }

    fn monitor_foreground_process(&self) {
        let mut shell_was_in_front = true;
        #[cfg(windows)]
        let mut looked = Looked::default();
        loop {
            if self.closing.load(Ordering::Relaxed)
                || !matches!(*self.lifecycle.read(), SessionLifecycle::Running)
            {
                break;
            }

            #[cfg(not(windows))]
            let front = Some(self.front());
            #[cfg(windows)]
            let front = self.front(&mut looked);
            let Some(Front {
                title,
                is_shell: shell_in_front,
            }) = front
            else {
                thread::sleep(PROCESS_POLL_INTERVAL);
                continue;
            };
            let told = self.update_foreground_process_title(title);
            // A program without a known name has ended as well.
            if shell_in_front && !shell_was_in_front && !told {
                self.emit_foreground_process(None);
            }
            shell_was_in_front = shell_in_front;
            thread::sleep(PROCESS_POLL_INTERVAL);
        }
    }

    #[cfg(not(windows))]
    fn front(&self) -> Front {
        let group = self.foreground_process_group();
        Front {
            title: group
                .and_then(process_name)
                .as_deref()
                .and_then(recognized_process_title)
                .map(str::to_owned),
            is_shell: group.is_some() && group == self.shell_process(),
        }
    }

    /// None while nothing can have changed, or when Windows does not tell.
    #[cfg(windows)]
    fn front(&self, looked: &mut Looked) -> Option<Front> {
        let seq = self.seq.load(Ordering::SeqCst);
        if looked.seq != Some(seq) {
            looked.seq = Some(seq);
            let last_change = if self.linux.is_some() {
                LAST_CHANGE_IN_LINUX
            } else {
                LAST_CHANGE
            };
            let now = Instant::now();
            looked.due = Some(now + last_change);
            // There can be something to be found now.
            looked.misses = 0;
            let soon = now + LINUX_POLL_INTERVAL;
            looked.next = looked.next.map(|next| next.min(soon));
        }
        if let Some(linux) = &self.linux {
            return look_in_linux(looked, linux);
        }
        // A program that begins or ends writes something, or its shell does.
        let due = looked.due?;
        let shell = self.shell_process()?;
        let processes = recent_processes()?;
        if processes.taken >= due {
            looked.due = None;
        }
        Some(Front {
            title: processes
                .agent_in(shell, process_started_at)
                .map(|(_, title)| title.to_owned()),
            is_shell: !processes.runs_anything(shell, process_started_at),
        })
    }

    fn shell_process(&self) -> Option<i32> {
        i32::try_from(self.child_process_id?).ok()
    }

    /// The process of the agent that runs here, or of whatever has the terminal.
    /// In a Linux inside Windows, the number that it has there.
    pub fn program_in_front(&self) -> Option<i32> {
        #[cfg(not(windows))]
        {
            self.foreground_process_group()
        }
        #[cfg(windows)]
        {
            if let Some(linux) = &self.linux {
                // To look there after its end could start the system again.
                let in_front = self.is_running().then(|| linux.in_front()).flatten();
                return in_front.map(|(process_id, _)| process_id);
            }
            let (agent, _) =
                recent_processes()?.agent_in(self.shell_process()?, process_started_at)?;
            Some(agent)
        }
    }

    /// Nothing runs in the shell. False when Windows does not tell, as about one
    /// in Linux.
    #[cfg(windows)]
    pub(crate) fn runs_nothing(&self) -> bool {
        if self.linux.is_some() {
            return false;
        }
        self.shell_process().is_some_and(|shell| {
            all_processes()
                .is_some_and(|processes| !processes.runs_anything(shell, process_started_at))
        })
    }

    /// False when there is nothing new to tell.
    fn update_foreground_process_title(&self, title: Option<String>) -> bool {
        {
            let mut current = self.foreground_process_title.write();
            if *current == title {
                return false;
            }
            *current = title.clone();
        }
        self.emit_foreground_process(title);
        true
    }

    fn emit_foreground_process(&self, title: Option<String>) {
        self.emit(PtyEvent::ForegroundProcess {
            session_id: self.session_id.clone(),
            title,
        });
    }

    fn waiter_finished(&self) -> bool {
        match self.waiter_join.lock().expect("waiter_join").as_ref() {
            Some(handle) => handle.is_finished(),
            None => true,
        }
    }

    fn wait_for_waiter(&self, timeout: Duration) -> bool {
        let deadline = Instant::now() + timeout;
        while !self.waiter_finished() {
            if Instant::now() >= deadline {
                return false;
            }
            thread::sleep(Duration::from_millis(10));
        }
        true
    }

    /// Where the shell is now, which moves with `cd`, unlike the start folder.
    pub fn current_dir(&self) -> Option<PathBuf> {
        if !self.is_running() {
            return None;
        }
        super::process_cwd::process_cwd(self.shell_process()?)
    }

    /// Notes where the shell says that it is.
    pub fn told_dir(&self, folder: PathBuf) {
        *self.told_dir.lock().expect("told dir") = Some(folder);
    }

    /// Where a shell is that waits for a command. One in a Linux inside Windows
    /// has told it then.
    pub fn dir_at_prompt(&self) -> Option<PathBuf> {
        #[cfg(windows)]
        return self.told_dir.lock().expect("told dir").clone();
        #[cfg(not(windows))]
        self.current_dir()
    }

    /// Where the shell is, as far as anybody knows. Windows does not tell that,
    /// nor does a shell that has ended.
    pub fn last_dir(&self) -> PathBuf {
        self.current_dir()
            .or_else(|| self.told_dir.lock().expect("told dir").clone())
            .unwrap_or_else(|| self.cwd.clone())
    }

    /// What the shell was given for a variable when it started.
    pub fn env(&self, key: &str) -> Option<String> {
        env_value(&self.profile.env, key)
            .cloned()
            .or_else(|| std::env::var(key).ok())
    }

    pub fn profile(&self) -> &ResolvedProfile {
        &self.profile
    }

    pub(crate) fn is_running(&self) -> bool {
        matches!(*self.lifecycle.read(), SessionLifecycle::Running)
    }

    /// In a Linux inside Windows, where a shell tells more than others there.
    #[cfg(windows)]
    pub(crate) fn is_in_linux(&self) -> bool {
        self.linux.is_some()
    }

    /// The shell itself, when it waits for a command with nothing in front.
    #[cfg(unix)]
    fn prompt(&self) -> Option<Prompt> {
        let shell = self.shell_process()?;
        if self.foreground_process_group() != Some(shell) {
            return None;
        }
        let modes = self.terminal_modes().filter(edits_a_line)?;
        let key = modes.c_cc[libc::VINTR];
        Some(Prompt {
            shell: process_name(shell).filter(|name| is_known_shell(name))?,
            interrupt: (key != libc::_POSIX_VDISABLE && key.is_ascii()).then_some(key),
        })
    }

    /// Only a shell in Linux tells that.
    #[cfg(windows)]
    fn prompt(&self) -> Option<Prompt> {
        self.prompt_in_linux(1)
    }

    /// Notes where the shell is, too.
    #[cfg(windows)]
    fn prompt_in_linux(&self, looks: u32) -> Option<Prompt> {
        const CTRL_C: u8 = 3;
        let (prompt, folder) = self.linux.as_ref()?.prompt(looks)?;
        *self.told_dir.lock().expect("told dir") = folder;
        Some(Prompt {
            shell: prompt.shell,
            interrupt: prompt.is_interrupted_by_ctrl_c.then_some(CTRL_C),
        })
    }

    /// Whether the shell tells that it waits for a command.
    pub(crate) fn at_prompt(&self) -> bool {
        self.prompt().is_some()
    }

    /// Whether a command would reach the shell now, as far as anybody can tell.
    fn takes_commands(&self) -> bool {
        #[cfg(windows)]
        if self.linux.is_none() {
            // Nothing tells there whether the shell itself asks for something.
            // What it gets before its first prompt waits for that.
            return self.seq.load(Ordering::SeqCst) > 0 && self.runs_nothing();
        }
        self.at_prompt()
    }

    /// The same, for those who ask again and again. Where that takes long, it
    /// waits there for a moment.
    fn comes_to_prompt(&self) -> bool {
        #[cfg(windows)]
        if let Some(linux) = &self.linux {
            if linux.has_started() {
                return self.prompt_in_linux(LOOKS_IN_LINUX).is_some();
            }
            thread::sleep(START_POLL_INTERVAL);
            return false;
        }
        self.takes_commands()
    }

    /// Waits for the first prompt of a new shell and runs a command there. False
    /// when the user began to use it before, or it never got that far.
    pub fn run_first(&self, command: &str) -> Result<bool, AppError> {
        let deadline = Instant::now() + UNASKED_PROMPT_WAIT;
        while self.typed().count == 0 && self.is_running() && Instant::now() < deadline {
            if self.comes_to_prompt() && self.run_if(command, |input| input.count == 0)? {
                return Ok(true);
            }
            thread::sleep(PROMPT_POLL_INTERVAL);
        }
        Ok(false)
    }

    #[cfg(unix)]
    fn terminal_modes(&self) -> Option<libc::termios> {
        let master = self.master.lock().expect("master");
        let fd = master.as_ref()?.as_raw_fd()?;
        // SAFETY: termios is plain data for which all zeroes is valid.
        let mut modes: libc::termios = unsafe { std::mem::zeroed() };
        // SAFETY: `master` keeps `fd` open during the call, which writes one
        // termios into the struct above.
        (unsafe { libc::tcgetattr(fd, &mut modes) } == 0).then_some(modes)
    }

    /// The process group that has the terminal now.
    pub fn foreground_process_group(&self) -> Option<i32> {
        #[cfg(unix)]
        {
            return self
                .master
                .lock()
                .expect("master")
                .as_ref()
                .and_then(|master| master.process_group_leader());
        }
        #[cfg(not(unix))]
        {
            None
        }
    }

    fn request_graceful_shutdown(&self, foreground_process_group: Option<i32>) {
        if self.waiter_finished() {
            return;
        }
        #[cfg(unix)]
        {
            self.signal_process_groups(foreground_process_group, libc::SIGHUP);
        }
        if let Some(killer) = self.child_killer.lock().expect("child_killer").as_mut() {
            let _ = killer.kill();
        }
    }

    fn force_shutdown(&self, foreground_process_group: Option<i32>) {
        if self.waiter_finished() {
            return;
        }
        #[cfg(unix)]
        {
            self.signal_process_groups(foreground_process_group, libc::SIGKILL);
        }
        #[cfg(not(unix))]
        if let Some(killer) = self.child_killer.lock().expect("child_killer").as_mut() {
            let _ = killer.kill();
        }
    }

    #[cfg(unix)]
    fn signal_process_groups(&self, foreground_process_group: Option<i32>, signal: i32) {
        // portable-pty starts the shell as a session leader. Interactive
        // programs such as Codex may move into a separate foreground group,
        // so both groups must receive the shutdown signal.
        for process_group in [foreground_process_group, self.shell_process()]
            .into_iter()
            .flatten()
        {
            if process_group <= 0 {
                continue;
            }
            // SAFETY: a negative, validated PID asks kill(2) to signal the
            // process group owned by this PTY session.
            unsafe {
                libc::kill(-process_group, signal);
            }
        }
    }

    fn join_threads_bounded(&self, timeout: Duration) {
        let deadline = Instant::now() + timeout;
        let handles = [
            self.reader_join.lock().expect("reader_join").take(),
            self.emitter_join.lock().expect("emitter_join").take(),
            self.waiter_join.lock().expect("waiter_join").take(),
            self.process_monitor_join
                .lock()
                .expect("process_monitor_join")
                .take(),
        ];
        for handle in handles.into_iter().flatten() {
            while !handle.is_finished() && Instant::now() < deadline {
                thread::sleep(Duration::from_millis(10));
            }
            if handle.is_finished() {
                let _ = handle.join();
            }
            // Dropping an unfinished handle detaches it instead of freezing
            // the application if a platform PTY fails to unblock.
        }
    }
}

fn read_loop(reader: &mut Box<dyn Read + Send>, reads: &SyncSender<Vec<u8>>) {
    let mut buf = [0u8; READ_BUFFER_BYTES];
    loop {
        match reader.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                if reads.send(buf[..n].to_vec()).is_err() {
                    break;
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(_) => break,
        }
    }
}

/// A shell ends at once, but what ran in it can go on although it was told to
/// end as well: it saves its work, or takes no notice.
#[cfg(unix)]
fn end_leftovers(process_group: i32, shell: i32, patience: Duration) {
    let deadline = Instant::now() + patience;
    // SAFETY: kill(2) with a negative, validated id is for a process group;
    // signal 0 only asks whether it is there.
    let signal = |signal| unsafe { libc::kill(-process_group, signal) } == 0;
    // Another program can get the number of one that has ended, but never in the
    // session of this shell. The first of a group can end before the others.
    // SAFETY: getsid(2) only reads.
    let is_ours = || [-1, shell].contains(&unsafe { libc::getsid(process_group) });
    while is_ours() && signal(0) {
        if Instant::now() >= deadline {
            signal(libc::SIGKILL);
            return;
        }
        thread::sleep(Duration::from_millis(50));
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::process::CommandExt;

    #[test]
    fn leaves_a_program_alone_that_only_got_the_number() {
        let mut program = std::process::Command::new("/bin/sleep")
            .arg("30")
            .process_group(0)
            .spawn()
            .unwrap();
        let group = program.id() as i32;
        let shell = unsafe { libc::getsid(0) };
        end_leftovers(group, shell + 1, Duration::ZERO);
        assert!(program.try_wait().unwrap().is_none());
        end_leftovers(group, shell, Duration::ZERO);
        assert!(!program.wait().unwrap().success());
    }
}
