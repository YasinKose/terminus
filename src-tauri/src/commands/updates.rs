//! In-app updates from signed GitHub releases.
//!
//! The web view only gets these typed commands, never the updater plugin's own
//! permissions. Terminals are closed only after the new version is installed,
//! so a failed update leaves them running.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use parking_lot::Mutex;
use serde::Serialize;
use tauri::ipc::Channel;
use tauri::utils::config::BundleType;
use tauri::{AppHandle, State};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::state::SharedAppState;
use crate::AppError;

const CHECK_TIMEOUT: Duration = Duration::from_secs(20);
/// Aborts a stalled transfer without limiting how long a slow one may take.
const READ_TIMEOUT: Duration = Duration::from_secs(30);
const PROGRESS_STEP_BYTES: u64 = 256 * 1024;

#[derive(Default)]
pub struct UpdateState {
    pending: Mutex<Option<PendingUpdate>>,
    /// Held during a download or installation, so they never overlap.
    running: tauri::async_runtime::Mutex<()>,
}

struct PendingUpdate {
    update: Update,
    /// Set once the package is downloaded and its signature verified.
    package: Option<Arc<Vec<u8>>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheck {
    pub current_version: String,
    pub available: Option<AvailableUpdate>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AvailableUpdate {
    pub version: String,
    /// False when this copy cannot replace itself, e.g. a `.deb` install.
    pub installable: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    pub downloaded: u64,
    pub total: Option<u64>,
}

fn failed(error: tauri_plugin_updater::Error) -> AppError {
    AppError::update_failed(error.to_string())
}

/// Whether this copy may replace itself without a package manager.
fn can_self_update(bundle: Option<BundleType>, executable: &Path) -> bool {
    match bundle {
        // A bare binary also reports `App`; replacing it would hit its folder.
        Some(BundleType::App) => executable
            .parent()
            .is_some_and(|dir| dir.ends_with("Contents/MacOS")),
        Some(BundleType::AppImage | BundleType::Nsis) => true,
        _ => false,
    }
}

fn installable() -> bool {
    !tauri::is_dev()
        && tauri::process::current_binary(&tauri::Env::default())
            .is_ok_and(|path| can_self_update(tauri::utils::platform::bundle_type(), &path))
}

#[tauri::command]
pub async fn update_check(
    app: AppHandle,
    state: State<'_, UpdateState>,
) -> Result<UpdateCheck, AppError> {
    let _running = state.running.lock().await;
    let update = app
        .updater_builder()
        .timeout(CHECK_TIMEOUT)
        .configure_client(|client| client.read_timeout(READ_TIMEOUT))
        .build()
        .map_err(failed)?
        .check()
        .await
        .map_err(failed)?;

    let available = update.as_ref().map(|update| AvailableUpdate {
        version: update.version.clone(),
        installable: installable(),
    });
    let mut pending = state.pending.lock();
    let unchanged = matches!(
        (pending.as_ref(), update.as_ref()),
        (Some(known), Some(found)) if known.update.signature == found.signature
    );
    if !unchanged {
        *pending = update.map(|update| PendingUpdate {
            update,
            package: None,
        });
    }
    Ok(UpdateCheck {
        current_version: app.package_info().version.to_string(),
        available,
    })
}

#[tauri::command]
pub async fn update_download(
    state: State<'_, UpdateState>,
    on_progress: Channel<DownloadProgress>,
) -> Result<(), AppError> {
    let _running = state.running.lock().await;
    let update = {
        let pending = state.pending.lock();
        let pending = pending.as_ref().ok_or_else(no_update)?;
        if pending.package.is_some() {
            return Ok(());
        }
        pending.update.clone()
    };
    if !installable() {
        return Err(AppError::update_failed(
            "this copy of Terminus cannot update itself",
        ));
    }

    let mut downloaded = 0;
    let mut reported = 0;
    let package = update
        .download(
            |chunk, total| {
                downloaded += chunk as u64;
                if downloaded - reported >= PROGRESS_STEP_BYTES || Some(downloaded) == total {
                    reported = downloaded;
                    // The window may be gone; the download result still counts.
                    let _ = on_progress.send(DownloadProgress { downloaded, total });
                }
            },
            || {},
        )
        .await
        .map_err(failed)?;

    if let Some(pending) = state.pending.lock().as_mut() {
        pending.package = Some(Arc::new(package));
    }
    Ok(())
}

/// Installs the downloaded package and restarts. Returns only on failure.
#[tauri::command]
pub async fn update_install(
    app: AppHandle,
    state: State<'_, UpdateState>,
    app_state: State<'_, SharedAppState>,
) -> Result<(), AppError> {
    let _running = state.running.lock().await;
    let (update, package) = {
        let pending = state.pending.lock();
        let pending = pending.as_ref().ok_or_else(no_update)?;
        let package = pending.package.clone().ok_or_else(no_update)?;
        (pending.update.clone(), package)
    };

    let shared = app_state.inner().clone();
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if shared.database_path(&handle)?.exists() {
            shared.backup_database(&handle)?;
        }
        // On Windows this starts the installer and exits the process. Elsewhere the
        // app quits as always, and then waits for the same.
        if cfg!(windows) {
            shared.jira().let_change_be_sent();
        }
        update.install(package.as_slice()).map_err(failed)?;
        shared.sessions().close_all();
        Ok::<(), AppError>(())
    })
    .await
    .map_err(|error| AppError::update_failed(error.to_string()))??;

    app.restart()
}

fn no_update() -> AppError {
    AppError::update_failed("no update is ready")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_self_contained_installs_update_themselves() {
        let app = Path::new("/Applications/Terminus.app/Contents/MacOS/terminus");
        let bare = Path::new("/repo/target/release/terminus");
        assert!(can_self_update(Some(BundleType::App), app));
        assert!(!can_self_update(Some(BundleType::App), bare));
        assert!(can_self_update(Some(BundleType::AppImage), bare));
        assert!(can_self_update(Some(BundleType::Nsis), bare));
        assert!(!can_self_update(Some(BundleType::Deb), bare));
        assert!(!can_self_update(Some(BundleType::Rpm), bare));
        assert!(!can_self_update(None, bare));
    }
}
