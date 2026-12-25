use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::Arc;

use parking_lot::Mutex;
use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};

use super::events::PtyEvent;
use super::profile::{identifies_another_terminal, ResolvedProfile};
use super::prompt::TypedInput;
use super::session::{EventSink, PtySession, SessionInfo};
use crate::AppError;

#[derive(Debug, Clone)]
pub struct OpenSessionRequest {
    pub session_id: String,
    pub profile: ResolvedProfile,
    pub cols: u16,
    pub rows: u16,
}

/// What a shell does before it asks for a command, on top of its profile.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FirstCommand {
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
    pub cwd: PathBuf,
}

/// macOS sometimes fails to open two terminals at the same time.
static OPENING: Mutex<()> = Mutex::new(());

/// Clears the screen, and what was on it before.
const CLEAR: &str = "\x1b[H\x1b[2J\x1b[3J";

pub struct SessionManager {
    sessions: Mutex<HashMap<String, Arc<PtySession>>>,
}

impl SessionManager {
    pub fn new() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
        }
    }

    pub fn open(
        &self,
        request: OpenSessionRequest,
        sink: EventSink,
    ) -> Result<SessionInfo, AppError> {
        {
            let sessions = self.sessions.lock();
            if let Some(existing) = sessions.get(&request.session_id) {
                existing.set_sink(sink);
                return Ok(existing.info());
            }
        }

        let size = (request.cols, request.rows);
        let shell = NewShell::start(request.profile, None, size)?;
        // Held until it can be found: a console asks where its cursor is, and
        // waits for the answer.
        let mut sessions = self.sessions.lock();
        let session = shell.into_session(request.session_id.clone(), sink);
        let info = session.info();
        sessions.insert(request.session_id, session);
        Ok(info)
    }

    /// Ends the shell of a terminal, and puts one in its place that begins with
    /// `first`. False when the old one stays: the user has typed since `typed`,
    /// it has ended or is no longer the one of this terminal, or `is_wanted`,
    /// asked last, says no.
    pub fn replace_shell(
        &self,
        old: &Arc<PtySession>,
        typed: TypedInput,
        first: &FirstCommand,
        is_wanted: impl FnOnce() -> bool,
    ) -> Result<bool, AppError> {
        let id = &old.session_id;
        let info = old.info();
        let size = (info.cols, info.rows);
        let shell = NewShell::start(old.profile().clone(), Some(first), size)?;
        // To start one takes long enough for all of this to change.
        let is_wanted = is_wanted();
        let new = {
            let mut sessions = self.sessions.lock();
            let is_there = sessions
                .get(id)
                .is_some_and(|session| Arc::ptr_eq(session, old));
            let sink = (is_there && is_wanted)
                .then(|| old.give_way(typed))
                .flatten();
            let Some(sink) = sink else {
                drop(sessions);
                let nobody = Arc::new(|_| {});
                let unwanted = shell.into_session(id.clone(), nobody);
                // Its console asks where the cursor is before anything else.
                let _ = unwanted.write_input("\x1b[1;1R");
                unwanted.teardown_close();
                return Ok(false);
            };
            sink(PtyEvent::Output {
                session_id: id.clone(),
                seq: 0,
                data: CLEAR.to_owned(),
            });
            let new = shell.into_session(id.clone(), sink);
            sessions.insert(id.clone(), Arc::clone(&new));
            new
        };
        // Only now: a console takes no other size before it knows where its
        // cursor is, and the answer has to find it.
        let last = old.info();
        if (last.cols, last.rows) != size {
            new.catch_up(last.rows, last.cols);
        }
        old.teardown_close();
        Ok(true)
    }

    /// Asks the shell of a terminal, and the one that has just taken its place
    /// when `ask` says that there is one.
    fn on_current(
        &self,
        session_id: &str,
        ask: impl Fn(&PtySession) -> Result<bool, AppError>,
    ) -> Result<(), AppError> {
        let mut session = self.get_session(session_id)?;
        while !ask(&session)? {
            let next = self.get_session(session_id)?;
            if Arc::ptr_eq(&next, &session) {
                return Err(AppError::session_not_found(format!(
                    "the shell of {session_id} was given up"
                )));
            }
            session = next;
        }
        Ok(())
    }

    pub fn write(&self, session_id: &str, data: &str) -> Result<(), AppError> {
        self.on_current(session_id, |session| session.write_input(data))
    }

    /// Reports that the UI has parsed all output up to `seq`.
    pub fn ack_output(&self, session_id: &str, seq: u64) -> Result<(), AppError> {
        self.get_session(session_id)?.ack_output(seq);
        Ok(())
    }

    pub fn resize(&self, session_id: &str, rows: u16, cols: u16) -> Result<(), AppError> {
        let (rows, cols) = (rows.max(1), cols.max(1));
        self.on_current(session_id, |session| session.resize(rows, cols))
    }

    pub fn close(&self, session_id: &str) -> Result<(), AppError> {
        let session = {
            let mut sessions = self.sessions.lock();
            sessions.remove(session_id).ok_or_else(|| {
                AppError::session_not_found(format!("session not found: {session_id}"))
            })?
        };
        session.teardown_close();
        Ok(())
    }

    pub fn close_all(&self) {
        let sessions = std::mem::take(&mut *self.sessions.lock());
        for session in sessions.into_values() {
            session.teardown_close();
        }
    }

    pub fn current_dir(&self, session_id: &str) -> Result<Option<PathBuf>, AppError> {
        Ok(self.get_session(session_id)?.current_dir())
    }

    pub fn session_info(&self, session_id: &str) -> Option<SessionInfo> {
        self.sessions
            .lock()
            .get(session_id)
            .map(|session| session.info())
    }

    pub fn list_states(&self) -> Vec<SessionInfo> {
        self.sessions
            .lock()
            .values()
            .map(|session| session.info())
            .collect()
    }

    pub fn running(&self) -> Vec<Arc<PtySession>> {
        let sessions = self.sessions.lock();
        let running = sessions.values().filter(|session| session.is_running());
        running.cloned().collect()
    }

    /// Stays the same terminal even when it is restarted meanwhile.
    pub fn get_session(&self, session_id: &str) -> Result<Arc<PtySession>, AppError> {
        self.sessions
            .lock()
            .get(session_id)
            .cloned()
            .ok_or_else(|| AppError::session_not_found(format!("session not found: {session_id}")))
    }
}

/// A shell that was just started, and that nobody listens to yet.
struct NewShell {
    profile: ResolvedProfile,
    cwd: PathBuf,
    master: Box<dyn MasterPty + Send>,
    reader: Box<dyn Read + Send>,
    writer: Box<dyn Write + Send>,
    child: Box<dyn Child + Send + Sync>,
    cols: u16,
    rows: u16,
}

impl NewShell {
    fn start(
        #[cfg_attr(not(windows), allow(unused_mut))] mut profile: ResolvedProfile,
        first: Option<&FirstCommand>,
        (cols, rows): (u16, u16),
    ) -> Result<Self, AppError> {
        #[cfg(windows)]
        crate::wsl::mark(&mut profile);
        let (cols, rows) = (cols.max(1), rows.max(1));
        let pair = {
            let _alone = OPENING.lock();
            native_pty_system().openpty(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
        }
        .map_err(|e| AppError::Message(format!("openpty failed: {e}")))?;

        let mut cmd = CommandBuilder::new(&profile.executable);
        cmd.args(&profile.args);
        // The builder starts from the environment of Terminus itself.
        for (key, _) in std::env::vars_os() {
            if key.to_str().is_some_and(identifies_another_terminal) {
                cmd.env_remove(key);
            }
        }
        for (key, value) in &profile.env {
            cmd.env(key, value);
        }
        let mut cwd = profile.cwd.clone();
        if let Some(first) = first {
            cmd.args(&first.args);
            for (key, value) in &first.env {
                cmd.env(key, value);
            }
            cwd.clone_from(&first.cwd);
        }
        cmd.cwd(&cwd);

        let mut child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| AppError::Message(format!("spawn failed: {e}")))?;

        let ends = pair
            .master
            .try_clone_reader()
            .and_then(|reader| Ok((reader, pair.master.take_writer()?)));
        let (reader, writer) = match ends {
            Ok(ends) => ends,
            Err(error) => {
                let _ = child.kill();
                return Err(AppError::Message(format!("PTY has no ends: {error}")));
            }
        };
        Ok(Self {
            profile,
            cwd,
            master: pair.master,
            reader,
            writer,
            child,
            cols,
            rows,
        })
    }

    fn into_session(self, session_id: String, sink: EventSink) -> Arc<PtySession> {
        PtySession::new(
            session_id,
            self.cwd,
            self.profile,
            self.master,
            self.writer,
            self.child,
            self.cols,
            self.rows,
            sink,
            self.reader,
        )
    }
}

impl Default for SessionManager {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn a_shell_that_was_given_up_ends_the_search_for_the_one_after_it() {
        let manager = SessionManager::new();
        let profile = ResolvedProfile {
            executable: "/bin/cat".into(),
            args: vec![],
            env: HashMap::new(),
            cwd: std::env::temp_dir(),
        };
        let request = OpenSessionRequest {
            session_id: "s".into(),
            profile,
            cols: 80,
            rows: 24,
        };
        manager.open(request, Arc::new(|_| {})).unwrap();
        let session = manager.get_session("s").unwrap();
        // As when no shell could take its place after that.
        assert!(session.give_way(session.typed()).is_some());

        assert!(manager.write("s", "x").is_err());
        assert!(manager.resize("s", 30, 90).is_err());
        manager.close("s").unwrap();
    }
}
