use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender, SyncSender};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use parking_lot::RwLock;
use portable_pty::{Child, ChildKiller, MasterPty, PtySize};

use serde::Serialize;

use super::events::PtyEvent;
use super::output::{decode_utf8, FlowGate};
use super::process_title::{process_name, recognized_process_title};
use super::prompt::TypedInput;
#[cfg(unix)]
use super::prompt::{edits_a_line, is_known_shell};
use crate::AppError;

const READ_BUFFER_BYTES: usize = 8 * 1024;
/// Reads buffered between the reader and the emitter before the reader blocks.
const READ_QUEUE_LEN: usize = 256;
const COALESCE_MAX_BYTES: usize = 64 * 1024;
/// Minimum spacing between small output events while output keeps coming.
const COALESCE_WINDOW: Duration = Duration::from_millis(8);
const CLOSE_WAIT: Duration = Duration::from_millis(500);
const FORCE_CLOSE_WAIT: Duration = Duration::from_millis(500);
const THREAD_JOIN_WAIT: Duration = Duration::from_millis(250);
const PROCESS_POLL_INTERVAL: Duration = Duration::from_millis(250);
const PROMPT_POLL_INTERVAL: Duration = Duration::from_millis(20);
/// A prompt is complete once nothing was written for this long.
const PROMPT_SETTLE: Duration = Duration::from_millis(100);
const PROMPT_WAIT: Duration = Duration::from_secs(2);
/// Start-up files can take long, and nobody waits for the command.
const UNASKED_PROMPT_WAIT: Duration = Duration::from_secs(15);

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

pub struct PtySession {
    pub session_id: String,
    pub cwd: PathBuf,
    master: Mutex<Option<Box<dyn MasterPty + Send>>>,
    writer: Mutex<Option<Sender<Vec<u8>>>>,
    write_failed: AtomicBool,
    input: Mutex<TypedInput>,
    /// Set for the shell on top of what Terminus itself has.
    env: HashMap<String, String>,
    flow: FlowGate,
    child_killer: Mutex<Option<Box<dyn ChildKiller + Send + Sync>>>,
    child_process_id: Option<u32>,
    lifecycle: RwLock<SessionLifecycle>,
    cols: AtomicU64,
    rows: AtomicU64,
    seq: AtomicU64,
    sink: RwLock<EventSink>,
    closing: AtomicBool,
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
        env: HashMap<String, String>,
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
        let (write_tx, write_rx) = mpsc::channel::<Vec<u8>>();
        let session = Arc::new(Self {
            session_id: session_id.clone(),
            cwd,
            master: Mutex::new(Some(master)),
            writer: Mutex::new(Some(write_tx)),
            write_failed: AtomicBool::new(false),
            input: Mutex::new(TypedInput::default()),
            env,
            flow: FlowGate::default(),
            child_killer: Mutex::new(Some(child_killer)),
            child_process_id,
            lifecycle: RwLock::new(SessionLifecycle::Starting),
            cols: AtomicU64::new(cols as u64),
            rows: AtomicU64::new(rows as u64),
            seq: AtomicU64::new(0),
            sink: RwLock::new(sink),
            closing: AtomicBool::new(false),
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
                for data in write_rx {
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
            cols: self.cols.load(Ordering::Relaxed) as u16,
            rows: self.rows.load(Ordering::Relaxed) as u16,
            foreground_process_title: self.foreground_process_title.read().clone(),
        }
    }

    pub fn set_sink(&self, sink: EventSink) {
        *self.sink.write() = sink;
        self.flow.reset();
    }

    pub fn ack_output(&self, seq: u64) {
        self.flow.ack(seq);
    }

    pub(super) fn write_input(&self, data: &str) -> Result<(), AppError> {
        // Written under the lock, so nothing typed for the user comes between.
        let mut input = self.input.lock().expect("input");
        input.note(data);
        self.write_data(data)
    }

    /// Waits until the shell can take a command that the user did not type.
    /// `unasked`: the user did not ask for it now, so any key of theirs, also
    /// one from before, calls it off.
    pub fn wait_for_prompt(&self, unasked: bool) -> PromptState {
        let deadline = Instant::now()
            + if unasked {
                UNASKED_PROMPT_WAIT
            } else {
                PROMPT_WAIT
            };
        loop {
            let input = *self.input.lock().expect("input");
            if input.unfinished || (unasked && input.count > 0) {
                return PromptState::Unfinished;
            }
            if self.at_prompt() {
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
        {
            let mut input = self.input.lock().expect("input");
            if *input == typed && self.at_prompt() {
                self.write_data(&format!("{command}\r"))?;
                input.count += 1;
                return Ok(CommandRun::Started);
            }
        }
        Ok(self.why_not(typed))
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
        let Some(key) = self.interrupt_key() else {
            return Ok(false);
        };
        let output = || self.seq.load(Ordering::SeqCst);
        let before = output();
        {
            let input = self.input.lock().expect("input");
            if *input != typed || !self.at_prompt() {
                return Ok(false);
            }
            self.write_data(&char::from(key).to_string())?;
        }
        let deadline = Instant::now() + PROMPT_WAIT;
        // fish shows nothing when there was nothing to drop.
        let silent = self.shell_name().as_deref() == Some("fish");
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
            .send(data.as_bytes().to_vec())
            .map_err(|_| AppError::Message("write failed: PTY writer stopped".into()))
    }

    pub fn resize(&self, rows: u16, cols: u16) -> Result<(), AppError> {
        let guard = self.master.lock().expect("master");
        let master = guard.as_ref().ok_or_else(|| {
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
        self.rows.store(rows as u64, Ordering::Relaxed);
        self.cols.store(cols as u64, Ordering::Relaxed);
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
        let sink = self.sink.read().clone();
        sink(event);
    }

    fn monitor_foreground_process(&self) {
        let mut shell_was_in_front = true;
        loop {
            if self.closing.load(Ordering::Relaxed)
                || !matches!(*self.lifecycle.read(), SessionLifecycle::Running)
            {
                break;
            }

            let group = self.foreground_process_group();
            let title = group
                .and_then(process_name)
                .as_deref()
                .and_then(recognized_process_title)
                .map(str::to_owned);
            let shell_in_front = group.is_some()
                && group == self.child_process_id.and_then(|id| i32::try_from(id).ok());
            let told = self.update_foreground_process_title(title);
            // A program without a known name has ended as well.
            if shell_in_front && !shell_was_in_front && !told {
                self.emit_foreground_process(None);
            }
            shell_was_in_front = shell_in_front;
            thread::sleep(PROCESS_POLL_INTERVAL);
        }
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
        let process_id = i32::try_from(self.child_process_id?).ok()?;
        super::process_cwd::process_cwd(process_id)
    }

    /// What the shell was given for a variable when it started.
    pub fn env(&self, key: &str) -> Option<String> {
        self.env
            .get(key)
            .cloned()
            .or_else(|| std::env::var(key).ok())
    }

    fn is_running(&self) -> bool {
        matches!(*self.lifecycle.read(), SessionLifecycle::Running)
    }

    fn shell_name(&self) -> Option<String> {
        process_name(i32::try_from(self.child_process_id?).ok()?)
    }

    /// Whether the shell itself waits for a command, with nothing in front.
    fn at_prompt(&self) -> bool {
        #[cfg(unix)]
        {
            let shell = self
                .child_process_id
                .and_then(|process_id| i32::try_from(process_id).ok());
            shell.is_some()
                && self.foreground_process_group() == shell
                && self
                    .terminal_modes()
                    .is_some_and(|modes| edits_a_line(&modes))
                && self.shell_name().is_some_and(|name| is_known_shell(&name))
        }
        #[cfg(not(unix))]
        {
            false
        }
    }

    /// The key that interrupts, unless it was turned off.
    fn interrupt_key(&self) -> Option<u8> {
        #[cfg(unix)]
        {
            let key = self.terminal_modes()?.c_cc[libc::VINTR];
            (key != libc::_POSIX_VDISABLE && key.is_ascii()).then_some(key)
        }
        #[cfg(not(unix))]
        {
            None
        }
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
        let shell_process_group = self
            .child_process_id
            .and_then(|pid| i32::try_from(pid).ok());
        for process_group in [foreground_process_group, shell_process_group]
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
