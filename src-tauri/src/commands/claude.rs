use std::path::Path;
use std::sync::Arc;

use serde::Serialize;
use tauri::{AppHandle, State};

use crate::claude::{
    config_dir, is_running, list_sessions, resume_command, session_of_process, ClaudeSessions,
};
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
    let Some(config) = config_dir(state.login_environment()) else {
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
    /// The terminal runs another program; nothing was typed.
    Busy,
    /// Claude no longer has the session, or its folder is gone.
    Missing,
}

/// Goes on with a Claude session in a terminal that waits at its prompt.
#[tauri::command]
pub async fn claude_resume(
    state: State<'_, SharedAppState>,
    session_id: String,
    claude_id: String,
) -> Result<ClaudeResume, AppError> {
    let state = Arc::clone(state.inner());
    blocking(move || resume(&state, &session_id, &claude_id)).await
}

fn resume(
    state: &SharedAppState,
    session_id: &str,
    claude_id: &str,
) -> Result<ClaudeResume, AppError> {
    let Some(config) = config_dir(state.login_environment()) else {
        return Ok(ClaudeResume::Missing);
    };
    if is_running(&config, claude_id) {
        return Ok(ClaudeResume::Running);
    }
    let sessions = state.sessions();
    let current_dir = sessions.current_dir(session_id)?;
    let Some(command) = resume_command(&config, claude_id, current_dir.as_deref()) else {
        return Ok(ClaudeResume::Missing);
    };
    Ok(if sessions.run_at_prompt(session_id, &command)? {
        ClaudeResume::Started
    } else {
        ClaudeResume::Busy
    })
}

/// The Claude session that a terminal has open now.
#[tauri::command(async)]
pub fn claude_session_of(
    state: State<'_, SharedAppState>,
    session_id: String,
) -> Result<Option<String>, AppError> {
    let process_id = state.sessions().foreground_process(&session_id)?;
    Ok(process_id.and_then(|process_id| {
        session_of_process(&config_dir(state.login_environment())?, process_id)
    }))
}
