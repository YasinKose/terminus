use tauri::{AppHandle, State};

use crate::keep_awake::{KeepAwake, KEEP_AWAKE_SETTING};
use crate::persistence::{BackupResult, BootstrapOutcome, RecoveryInfo};
use crate::state::SharedAppState;
use crate::AppError;

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResetDatabaseInput {
    pub force: bool,
}

/// Rust follows some of the saved settings itself, from the start.
fn follow_settings(mut outcome: BootstrapOutcome, keep_awake: &KeepAwake) -> BootstrapOutcome {
    if let BootstrapOutcome::Ready { state } = &mut outcome {
        // Terminus also opens when the system refuses this. The page then shows
        // it as off, which is true, and the next start tries it again.
        if let Err(error) = keep_awake.follow(state.settings.get(KEEP_AWAKE_SETTING)) {
            eprintln!("{error}");
            state
                .settings
                .insert(KEEP_AWAKE_SETTING.into(), false.into());
        }
    }
    outcome
}

#[tauri::command]
pub fn bootstrap_app(
    app: AppHandle,
    state: State<'_, SharedAppState>,
) -> Result<BootstrapOutcome, AppError> {
    let outcome = state.bootstrap_outcome(&app)?;
    Ok(follow_settings(outcome, state.keep_awake()))
}

#[tauri::command]
pub fn retry_bootstrap(
    app: AppHandle,
    state: State<'_, SharedAppState>,
) -> Result<BootstrapOutcome, AppError> {
    let outcome = state.retry_bootstrap(&app)?;
    Ok(follow_settings(outcome, state.keep_awake()))
}

#[tauri::command]
pub fn backup_database(
    app: AppHandle,
    state: State<'_, SharedAppState>,
) -> Result<BackupResult, AppError> {
    state.backup_database(&app)
}

#[tauri::command]
pub fn reset_database(
    app: AppHandle,
    state: State<'_, SharedAppState>,
    input: ResetDatabaseInput,
) -> Result<BootstrapOutcome, AppError> {
    let outcome = state.reset_database_cmd(&app, input.force)?;
    Ok(follow_settings(outcome, state.keep_awake()))
}

#[tauri::command]
pub fn reveal_database_dir(
    app: AppHandle,
    state: State<'_, SharedAppState>,
) -> Result<(), AppError> {
    state.reveal_database_dir(&app)
}

#[tauri::command]
pub fn recovery_status(
    app: AppHandle,
    state: State<'_, SharedAppState>,
) -> Result<RecoveryInfo, AppError> {
    state.recovery_info(&app)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::persistence::BootstrapState;
    use serde_json::json;

    fn opened(settings: &[(&str, serde_json::Value)]) -> BootstrapOutcome {
        let settings = settings
            .iter()
            .map(|(key, value)| ((*key).to_owned(), value.clone()))
            .collect();
        BootstrapOutcome::Ready {
            state: BootstrapState {
                projects: Vec::new(),
                workspaces: Vec::new(),
                profiles: Vec::new(),
                settings,
            },
        }
    }

    #[test]
    fn the_computer_stays_awake_from_the_start_unless_that_is_off() {
        let awake = KeepAwake::default();
        let unreadable = BootstrapOutcome::RecoveryRequired {
            error: "corrupt".into(),
            database_path: "t.db".into(),
            backup_available: false,
        };
        follow_settings(unreadable, &awake);
        assert!(!awake.is_on());
        follow_settings(opened(&[]), &awake);
        assert!(awake.is_on());
        follow_settings(opened(&[(KEEP_AWAKE_SETTING, json!(false))]), &awake);
        assert!(!awake.is_on());
    }
}
