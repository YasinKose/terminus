use std::path::PathBuf;
use std::sync::Arc;

use tauri::{AppHandle, State};

use crate::files::{chosen_editor, editors, find, open, open_folder, Editor};
use crate::platform::HOME;
use crate::pty::SessionManager;
use crate::state::SharedAppState;
use crate::AppError;

/// The setting that names the editor of the user.
const EDITOR: &str = "files.editor";
/// More than one line of output can hold.
const MAX_PATHS: usize = 64;

pub(super) async fn blocking<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, AppError> + Send + 'static,
) -> Result<T, AppError> {
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|error| AppError::Message(format!("file task failed: {error}")))?
}

/// Where the shell of a terminal is.
fn folder_of(sessions: &SessionManager, session_id: &str) -> Option<PathBuf> {
    Some(sessions.get_session(session_id).ok()?.last_dir())
}

fn home() -> Option<PathBuf> {
    std::env::var_os(HOME).map(PathBuf::from)
}

/// For every text the file that it names, seen from the folder of a terminal.
#[tauri::command]
pub async fn find_files(
    state: State<'_, SharedAppState>,
    session_id: String,
    paths: Vec<String>,
) -> Result<Vec<Option<String>>, AppError> {
    let state = Arc::clone(state.inner());
    blocking(move || {
        let folder = folder_of(state.sessions(), &session_id);
        let home = home();
        Ok(paths
            .iter()
            .take(MAX_PATHS)
            .map(|text| find(text, folder.as_deref(), home.as_deref()))
            .map(|path| path.and_then(|path| path.to_str().map(str::to_owned)))
            .collect())
    })
    .await
}

/// Shows a file in the editor of the user, or in its folder.
#[tauri::command]
pub async fn open_file(
    app: AppHandle,
    state: State<'_, SharedAppState>,
    path: String,
    line: Option<u32>,
    column: Option<u32>,
) -> Result<(), AppError> {
    let state = Arc::clone(state.inner());
    blocking(move || open(&path, line, column, editor_of_user(&app, &state)?)).await
}

fn editor_of_user(app: &AppHandle, state: &SharedAppState) -> Result<Editor, AppError> {
    let saved = state.with_repository(app, |repo| repo.setting(EDITOR))?;
    let id = saved.as_ref().and_then(|id| id.as_str());
    Ok(chosen_editor(id, &editors()))
}

/// Shows the folder that a terminal is in, in the editor of the user or in the
/// file manager.
#[tauri::command]
pub async fn open_session_folder(
    app: AppHandle,
    state: State<'_, SharedAppState>,
    session_id: String,
    in_editor: bool,
) -> Result<(), AppError> {
    let state = Arc::clone(state.inner());
    blocking(move || {
        let folder = folder_of(state.sessions(), &session_id)
            .ok_or_else(|| AppError::session_not_found("the terminal has no folder"))?;
        let editor = in_editor
            .then(|| editor_of_user(&app, &state))
            .transpose()?;
        open_folder(&folder, editor)
    })
    .await
}

/// The editors to choose from; the first one is used until then.
#[tauri::command]
pub fn list_editors() -> Vec<&'static str> {
    editors().into_iter().map(|editor| editor.id()).collect()
}
