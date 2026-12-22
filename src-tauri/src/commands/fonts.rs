use std::sync::Arc;

use tauri::ipc::Response;
use tauri::State;

use crate::fonts::{FontCatalog, ResolvedFont};
use crate::AppError;

pub type SharedFontCatalog = Arc<FontCatalog>;

/// Font scans touch hundreds of files, so they run off the main thread.
async fn run_blocking<T: Send + 'static>(
    work: impl FnOnce() -> T + Send + 'static,
) -> Result<T, AppError> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| AppError::Message(format!("font task failed: {error}")))
}

#[tauri::command]
pub async fn list_terminal_fonts(
    catalog: State<'_, SharedFontCatalog>,
) -> Result<Vec<String>, AppError> {
    let catalog = Arc::clone(&catalog);
    run_blocking(move || catalog.list()).await
}

#[tauri::command]
pub async fn resolve_terminal_font(
    catalog: State<'_, SharedFontCatalog>,
    family: String,
) -> Result<Option<ResolvedFont>, AppError> {
    let catalog = Arc::clone(&catalog);
    run_blocking(move || catalog.resolve(&family)).await?
}

#[tauri::command]
pub async fn read_terminal_font_face(
    catalog: State<'_, SharedFontCatalog>,
    family: String,
    weight: u16,
    italic: bool,
) -> Result<Response, AppError> {
    let catalog = Arc::clone(&catalog);
    run_blocking(move || catalog.read_face(&family, weight, italic))
        .await?
        .map(Response::new)
}
