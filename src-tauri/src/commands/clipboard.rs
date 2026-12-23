use std::sync::Arc;

use tauri::State;

use super::files::blocking;
use crate::state::SharedAppState;
use crate::AppError;

/// What the user wants to paste; null when it is not text.
#[tauri::command]
pub async fn read_clipboard_text(
    state: State<'_, SharedAppState>,
) -> Result<Option<String>, AppError> {
    let state = Arc::clone(state.inner());
    blocking(move || state.clipboard().text()).await
}

#[tauri::command]
pub async fn write_clipboard_text(
    state: State<'_, SharedAppState>,
    text: String,
) -> Result<(), AppError> {
    let state = Arc::clone(state.inner());
    blocking(move || state.clipboard().set_text(text)).await
}
