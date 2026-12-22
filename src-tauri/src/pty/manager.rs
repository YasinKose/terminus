use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use parking_lot::Mutex;
use portable_pty::{native_pty_system, CommandBuilder, PtySize};

use super::profile::{identifies_another_terminal, ResolvedProfile};
use super::session::{EventSink, PtySession, SessionInfo};
use crate::AppError;

/// Time a shell needs to show a new prompt after Ctrl-C.
const PROMPT_RESET: Duration = Duration::from_millis(200);

#[derive(Debug, Clone)]
pub struct OpenSessionRequest {
    pub session_id: String,
    pub profile: ResolvedProfile,
    pub cols: u16,
    pub rows: u16,
}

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

        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows: request.rows.max(1),
                cols: request.cols.max(1),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| AppError::Message(format!("openpty failed: {e}")))?;

        let mut cmd = CommandBuilder::new(&request.profile.executable);
        for arg in &request.profile.args {
            cmd.arg(arg);
        }
        cmd.cwd(&request.profile.cwd);
        // The builder starts from the environment of Terminus itself.
        for (key, _) in std::env::vars_os() {
            if key.to_str().is_some_and(identifies_another_terminal) {
                cmd.env_remove(key);
            }
        }
        for (key, value) in &request.profile.env {
            cmd.env(key, value);
        }

        let child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| AppError::Message(format!("spawn failed: {e}")))?;

        let reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| AppError::Message(format!("clone reader failed: {e}")))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|e| AppError::Message(format!("take writer failed: {e}")))?;

        let session = PtySession::new(
            request.session_id.clone(),
            request.profile.cwd.clone(),
            pair.master,
            writer,
            child,
            request.cols.max(1),
            request.rows.max(1),
            sink,
            reader,
        );

        let info = session.info();
        self.sessions
            .lock()
            .insert(request.session_id, Arc::clone(&session));
        Ok(info)
    }

    pub fn write(&self, session_id: &str, data: &str) -> Result<(), AppError> {
        let session = self.get_session(session_id)?;
        session.write_input(data)
    }

    /// Runs a command at the prompt, or nothing when a program has the
    /// terminal. What the user left unfinished there is dropped first, so it
    /// can never run together with the command.
    pub fn run_at_prompt(&self, session_id: &str, command: &str) -> Result<bool, AppError> {
        let session = self.get_session(session_id)?;
        if !session.shell_in_front() {
            return Ok(false);
        }
        session.hold_input(|| {
            if session.was_typed_in() {
                session.write_data("\x03")?;
                thread::sleep(PROMPT_RESET);
                if !session.shell_in_front() {
                    return Ok(false);
                }
            }
            session.write_data(&format!("{command}\r"))?;
            Ok(true)
        })
    }

    /// Reports that the UI has parsed all output up to `seq`.
    pub fn ack_output(&self, session_id: &str, seq: u64) -> Result<(), AppError> {
        self.get_session(session_id)?.ack_output(seq);
        Ok(())
    }

    pub fn resize(&self, session_id: &str, rows: u16, cols: u16) -> Result<(), AppError> {
        let session = self.get_session(session_id)?;
        session.resize(rows.max(1), cols.max(1))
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

    /// The process group that has the terminal now.
    pub fn foreground_process(&self, session_id: &str) -> Result<Option<i32>, AppError> {
        Ok(self.get_session(session_id)?.foreground_process_group())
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

    fn get_session(&self, session_id: &str) -> Result<Arc<PtySession>, AppError> {
        self.sessions
            .lock()
            .get(session_id)
            .cloned()
            .ok_or_else(|| AppError::session_not_found(format!("session not found: {session_id}")))
    }
}

impl Default for SessionManager {
    fn default() -> Self {
        Self::new()
    }
}
