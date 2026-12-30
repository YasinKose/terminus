use tauri::State;

use crate::state::SharedAppState;
use crate::tmux::{detect, list_sessions, TmuxDetect, TmuxSession};
use crate::AppError;

#[tauri::command]
pub fn tmux_detect(state: State<'_, SharedAppState>) -> Result<TmuxDetect, AppError> {
    Ok(detect(&state.login_environment()))
}

#[tauri::command]
pub fn tmux_list_sessions(state: State<'_, SharedAppState>) -> Result<Vec<TmuxSession>, AppError> {
    list_sessions(&state.login_environment())
}
