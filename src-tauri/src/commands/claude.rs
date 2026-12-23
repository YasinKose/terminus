use std::path::Path;
use std::sync::Arc;

use serde::Serialize;
use tauri::{AppHandle, State};

use crate::claude::{
    config_dir, is_running, list_sessions, resume_command, session_of_process, ClaudeSessions,
};
use crate::pty::{resolve_env, CommandRun, PromptState, PtySession};
use crate::state::SharedAppState;
use crate::AppError;

/// The Claude Code sessions of a project, by id, name, folder and branch only.
#[tauri::command]
pub async fn claude_list_sessions(
    app: AppHandle,
    state: State<'_, SharedAppState>,
    project_id: String,
) -> Result<ClaudeSessions, AppError> {
    let state = Arc::clone(state.inner());
    blocking(move || list_project_sessions(&app, &state, &project_id)).await
}

async fn blocking<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, AppError> + Send + 'static,
) -> Result<T, AppError> {
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|error| AppError::Message(format!("Claude task failed: {error}")))?
}

fn list_project_sessions(
    app: &AppHandle,
    state: &SharedAppState,
    project_id: &str,
) -> Result<ClaudeSessions, AppError> {
    let project = state
        .with_repository(app, |repo| repo.get_project(project_id))?
        .ok_or_else(|| AppError::Message(format!("project not found: {project_id}")))?;
    let profile = state.with_repository(app, |repo| repo.resolve_profile_or_default(None))?;
    let env = match profile {
        Some(profile) => resolve_env(&profile, state.login_environment())?,
        None => state.login_environment().as_map().clone(),
    };
    let env = |key: &str| env.get(key).cloned().or_else(|| std::env::var(key).ok());
    let Some(config) = config_dir(env) else {
        return Ok(ClaudeSessions {
            available: false,
            sessions: Vec::new(),
        });
    };
    Ok(ClaudeSessions {
        available: true,
        sessions: list_sessions(&config, Path::new(&project.canonical_path)),
    })
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ClaudeResume {
    Started,
    /// Open in some terminal, here or elsewhere; nothing was typed.
    Running,
    /// The terminal does not wait for a command; nothing was typed.
    Busy,
    /// The user has begun to type something; nothing was typed.
    Unfinished,
    /// Claude no longer has the session, or its folder is gone.
    Missing,
}

/// Goes on with a Claude session in a terminal that waits at its prompt.
/// `unasked`: the user only opened the terminal.
#[tauri::command]
pub async fn claude_resume(
    state: State<'_, SharedAppState>,
    session_id: String,
    claude_id: String,
    unasked: bool,
) -> Result<ClaudeResume, AppError> {
    let session = state.sessions().get_session(&session_id)?;
    blocking(move || resume(&session, &claude_id, unasked)).await
}

fn resume(session: &PtySession, claude_id: &str, unasked: bool) -> Result<ClaudeResume, AppError> {
    let Some(config) = config_dir(|key| session.env(key)) else {
        return Ok(ClaudeResume::Missing);
    };
    if is_running(&config, claude_id) {
        return Ok(ClaudeResume::Running);
    }
    // The start-up files may change the folder, so that is only known now.
    let typed = match session.wait_for_prompt(unasked) {
        PromptState::Ready(typed) => typed,
        PromptState::Busy => return Ok(ClaudeResume::Busy),
        PromptState::Unfinished => return Ok(ClaudeResume::Unfinished),
    };
    let current_dir = session.current_dir();
    let Some(command) = resume_command(&config, claude_id, current_dir.as_deref()) else {
        return Ok(ClaudeResume::Missing);
    };
    // Each wait is long enough to open it in another terminal. Asked before a
    // begun command is dropped, and once more before typing.
    let still_closed = || !is_running(&config, claude_id);
    if !still_closed() {
        return Ok(ClaudeResume::Running);
    }
    Ok(
        match session.run_at_prompt(typed, &command, still_closed)? {
            CommandRun::Started => ClaudeResume::Started,
            CommandRun::Busy => ClaudeResume::Busy,
            CommandRun::Unfinished => ClaudeResume::Unfinished,
            CommandRun::Unwanted => ClaudeResume::Running,
        },
    )
}

/// The Claude session that a terminal has open now.
#[tauri::command(async)]
pub fn claude_session_of(
    state: State<'_, SharedAppState>,
    session_id: String,
) -> Result<Option<String>, AppError> {
    let session = state.sessions().get_session(&session_id)?;
    Ok(session.foreground_process_group().and_then(|process_id| {
        session_of_process(&config_dir(|key| session.env(key))?, process_id)
    }))
}
