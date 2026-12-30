use std::path::PathBuf;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::{AppHandle, State};

use crate::persistence::ProfileRecord;
use crate::platform::without_verbatim_prefix;
use crate::pty::{
    resolve_profile, EventSink, OpenSessionRequest, PtyEvent, ResolveProfileInput, SessionInfo,
    SessionLifecycle,
};
use crate::state::SharedAppState;
use crate::AppError;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenPtyRequest {
    pub session_id: String,
    pub project_id: String,
    pub profile_id: Option<String>,
    pub cols: u16,
    pub rows: u16,
    pub initial_cwd: Option<String>,
    #[serde(default)]
    pub tmux_session: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WritePtyInput {
    pub session_id: String,
    pub data: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunInPtyInput {
    pub session_id: String,
    pub command: String,
    /// The terminal was opened for it, so its shell may still be starting.
    pub is_new: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AckPtyInput {
    pub session_id: String,
    pub seq: u64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResizePtyInput {
    pub session_id: String,
    pub rows: u16,
    pub cols: u16,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClosePtyInput {
    pub session_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PtySessionState {
    pub session_id: String,
    pub lifecycle: SessionLifecycle,
    pub cwd: String,
    pub cols: u16,
    pub rows: u16,
    pub foreground_process_title: Option<String>,
}

impl From<SessionInfo> for PtySessionState {
    fn from(info: SessionInfo) -> Self {
        Self {
            session_id: info.session_id,
            lifecycle: info.lifecycle,
            cwd: info.cwd.to_string_lossy().to_string(),
            cols: info.cols,
            rows: info.rows,
            foreground_process_title: info.foreground_process_title,
        }
    }
}

fn synthetic_default_profile() -> ProfileRecord {
    let args = crate::platform::default_shell_login_args();
    let args_json = serde_json::to_string(&args).unwrap_or_else(|_| "[]".into());
    ProfileRecord {
        id: "default".into(),
        name: "Default".into(),
        executable: Some(crate::platform::default_shell_executable()),
        args_json,
        env_json: "{}".into(),
        cwd_override: None,
        is_default: true,
    }
}

fn open_session_with_channel(
    app: &AppHandle,
    state: &SharedAppState,
    request: OpenPtyRequest,
    on_event: Channel<PtyEvent>,
) -> Result<PtySessionState, AppError> {
    let project = state.with_repository(app, |repo| {
        repo.get_project(&request.project_id)?
            .ok_or_else(|| AppError::Message(format!("project not found: {}", request.project_id)))
    })?;

    let project_root = PathBuf::from(&project.canonical_path);

    let profile = if let Some(session_name) = request
        .tmux_session
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        crate::tmux::tmux_profile(session_name, &project_root, &state.login_environment())?
    } else {
        let mut profile = state.with_repository(app, |repo| {
            Ok(repo
                .resolve_profile_or_default(request.profile_id.as_deref())?
                .unwrap_or_else(synthetic_default_profile))
        })?;
        // A folder saved with the layout may be gone by the next launch.
        if let Some(cwd) = request.initial_cwd.as_deref().and_then(validate_cwd_path) {
            profile.cwd_override = Some(cwd);
        }
        profile
    };
    let login_env = &state.login_environment();
    let resolved = resolve_profile(ResolveProfileInput {
        profile: &profile,
        project_root: &project_root,
        login_env,
        shell_override: None,
    })?;

    let channel = on_event;
    let sink: EventSink = Arc::new(move |event: PtyEvent| {
        let _ = channel.send(event);
    });

    let info = state.sessions().open(
        OpenSessionRequest {
            session_id: request.session_id,
            profile: resolved,
            cols: request.cols,
            rows: request.rows,
        },
        sink,
    )?;

    Ok(info.into())
}

#[tauri::command]
pub fn open_pty(
    app: AppHandle,
    state: State<'_, SharedAppState>,
    request: OpenPtyRequest,
    on_event: Channel<PtyEvent>,
) -> Result<PtySessionState, AppError> {
    open_session_with_channel(&app, &state, request, on_event)
}

#[tauri::command]
pub fn write_pty(state: State<'_, SharedAppState>, input: WritePtyInput) -> Result<(), AppError> {
    state.sessions().write(&input.session_id, &input.data)
}

/// Runs a command that the user chose. False when nothing was typed, because the
/// shell does not wait for one.
#[tauri::command]
pub async fn run_in_pty(
    state: State<'_, SharedAppState>,
    input: RunInPtyInput,
) -> Result<bool, AppError> {
    let session = state.sessions().get_session(&input.session_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        if input.is_new {
            session.run_first(&input.command)
        } else {
            session.run_if_free(&input.command)
        }
    })
    .await
    .map_err(|error| AppError::Message(format!("run in PTY task failed: {error}")))?
}

#[tauri::command]
pub fn ack_pty(state: State<'_, SharedAppState>, input: AckPtyInput) -> Result<(), AppError> {
    state.sessions().ack_output(&input.session_id, input.seq)
}

#[tauri::command]
pub fn resize_pty(state: State<'_, SharedAppState>, input: ResizePtyInput) -> Result<(), AppError> {
    state
        .sessions()
        .resize(&input.session_id, input.rows, input.cols)
}

#[tauri::command]
pub async fn close_pty(
    state: State<'_, SharedAppState>,
    input: ClosePtyInput,
) -> Result<(), AppError> {
    let state = Arc::clone(state.inner());
    tauri::async_runtime::spawn_blocking(move || state.sessions().close(&input.session_id))
        .await
        .map_err(|error| AppError::Message(format!("close PTY task failed: {error}")))?
}

#[tauri::command]
pub fn restart_pty(
    app: AppHandle,
    state: State<'_, SharedAppState>,
    request: OpenPtyRequest,
    on_event: Channel<PtyEvent>,
) -> Result<PtySessionState, AppError> {
    let _ = state.sessions().close(&request.session_id);
    open_session_with_channel(&app, &state, request, on_event)
}

#[tauri::command]
pub fn list_pty_states(state: State<'_, SharedAppState>) -> Result<Vec<PtySessionState>, AppError> {
    Ok(state
        .sessions()
        .list_states()
        .into_iter()
        .map(PtySessionState::from)
        .collect())
}

#[tauri::command]
pub fn session_cwd(
    state: State<'_, SharedAppState>,
    session_id: String,
) -> Result<Option<String>, AppError> {
    let cwd = state.sessions().current_dir(&session_id)?;
    Ok(cwd.and_then(|path| validate_cwd_path(&path.to_string_lossy())))
}

/// The shell of a terminal has said that it is in the folder `path`.
#[tauri::command]
pub fn validate_cwd(
    state: State<'_, SharedAppState>,
    session_id: String,
    path: String,
) -> Result<Option<String>, AppError> {
    let folder = validate_cwd_path(&path);
    if let Some(folder) = &folder {
        let session = state.sessions().get_session(&session_id)?;
        session.told_dir(PathBuf::from(folder));
    }
    Ok(folder)
}

pub fn validate_cwd_path(path: &str) -> Option<String> {
    let trimmed = path.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return None;
    }
    if trimmed.chars().any(|c| c.is_control()) {
        return None;
    }
    let candidate = PathBuf::from(trimmed);
    if !candidate.is_absolute() {
        return None;
    }
    let meta = std::fs::metadata(&candidate).ok()?;
    if !meta.is_dir() {
        return None;
    }
    let canonical = without_verbatim_prefix(std::fs::canonicalize(&candidate).ok()?);
    Some(canonical.to_string_lossy().to_string())
}

#[cfg(test)]
mod tests {
    use super::{validate_cwd_path, PtySessionState};
    use crate::pty::{SessionInfo, SessionLifecycle};
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn validate_cwd_accepts_existing_directory() {
        let dir = tempdir().expect("tempdir");
        let path = dir.path().to_string_lossy().to_string();
        let validated = validate_cwd_path(&path).expect("valid");
        assert!(
            validated.ends_with(dir.path().file_name().unwrap().to_str().unwrap())
                || validated == path
                || std::path::Path::new(&validated).exists()
        );
    }

    #[test]
    fn validate_cwd_rejects_missing_and_relative() {
        assert!(validate_cwd_path("relative/path").is_none());
        assert!(validate_cwd_path("/definitely/not/a/real/terminus/path/xyz").is_none());
        assert!(validate_cwd_path("").is_none());
        assert!(validate_cwd_path("/tmp\0evil").is_none());
    }

    #[test]
    fn validate_cwd_rejects_file() {
        let dir = tempdir().expect("tempdir");
        let file = dir.path().join("file.txt");
        fs::write(&file, b"x").expect("write");
        assert!(validate_cwd_path(&file.to_string_lossy()).is_none());
    }

    #[test]
    fn session_state_exposes_the_current_foreground_process_title() {
        let state = PtySessionState::from(SessionInfo {
            session_id: "agent".into(),
            lifecycle: SessionLifecycle::Running,
            cwd: std::env::temp_dir(),
            cols: 80,
            rows: 24,
            foreground_process_title: Some("Codex".into()),
        });

        assert_eq!(state.foreground_process_title.as_deref(), Some("Codex"));
    }
}
