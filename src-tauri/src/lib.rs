mod app_error;
mod claude;
mod clipboard;
mod commands;
mod files;
mod fonts;
pub mod git;
mod jira;
mod keep_awake;
#[cfg(any(windows, all(test, target_os = "linux")))]
mod linux;
mod notifier;
pub mod persistence;
mod pipes;
pub mod platform;
mod project_files;
pub mod pty;
#[cfg(target_os = "macos")]
mod quit_menu;
pub mod snippets;
mod state;
pub mod tasks;
mod text_files;
pub mod tmux;
#[cfg(windows)]
mod wsl;

pub use app_error::{AppError, ErrorPayload};
#[cfg(windows)]
pub use claude::quit_helper;

use serde::Serialize;
use state::{managed_state, SharedAppState};
use tauri::Manager;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthCheckResponse {
    pub version: String,
    pub platform: String,
}

#[tauri::command]
fn health_check() -> HealthCheckResponse {
    HealthCheckResponse {
        version: env!("CARGO_PKG_VERSION").to_string(),
        platform: std::env::consts::OS.to_string(),
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = quit_menu::install(builder);
    #[cfg(not(target_os = "macos"))]
    let builder = builder.plugin(tauri_plugin_notification::init());
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            commands::clean_jira_prompts(app.handle());
            commands::listen_for_clicks(app.handle())
        })
        .manage(managed_state())
        .manage(commands::SharedFontCatalog::default())
        .manage(commands::UpdateState::default())
        .manage(commands::NotificationState::default())
        .invoke_handler(tauri::generate_handler![
            health_check,
            commands::load_bootstrap_state,
            commands::bootstrap_app,
            commands::retry_bootstrap,
            commands::backup_database,
            commands::reset_database,
            commands::reveal_database_dir,
            commands::recovery_status,
            commands::add_project,
            commands::remove_project,
            commands::rename_project,
            commands::ensure_default_workspace,
            commands::set_last_active_workspace,
            commands::save_workspace,
            commands::save_two_workspaces,
            commands::delete_workspace,
            commands::default_workspace_label,
            commands::open_pty,
            commands::write_pty,
            commands::run_in_pty,
            commands::ack_pty,
            commands::resize_pty,
            commands::close_pty,
            commands::restart_pty,
            commands::list_pty_states,
            commands::validate_cwd,
            commands::session_cwd,
            commands::save_profile,
            commands::delete_profile,
            commands::save_setting,
            commands::list_terminal_fonts,
            commands::resolve_terminal_font,
            commands::read_terminal_font_face,
            commands::git_locate,
            commands::git_status,
            commands::git_diff_file,
            commands::git_stage,
            commands::git_unstage,
            commands::git_commit,
            commands::git_branches,
            commands::git_checkout,
            commands::git_create_branch,
            commands::git_stash_list,
            commands::git_stash_push,
            commands::git_stash_pop,
            commands::editor_list_folder,
            commands::editor_read_text,
            commands::editor_write_text,
            commands::editor_look,
            commands::snippets_list,
            commands::snippets_create,
            commands::snippets_update,
            commands::snippets_delete,
            commands::snippets_scan_makefile,
            commands::snippets_import_makefile,
            commands::tasks_load_board,
            commands::tasks_save_board,
            commands::tmux_detect,
            commands::tmux_list_sessions,
            commands::claude_list_sessions,
            commands::claude_resume,
            commands::claude_find_mentions,
            commands::claude_count_keys,
            commands::claude_recap,
            commands::claude_session_of,
            commands::claude_find_text,
            commands::claude_end_session,
            commands::claude_search_sessions,
            commands::claude_find_terminals,
            commands::claude_cancel_search,
            commands::claude_look,
            commands::claude_type,
            commands::claude_answers,
            commands::claude_explain,
            commands::jira_check,
            commands::jira_list,
            commands::jira_issue,
            commands::jira_titles,
            commands::jira_statuses,
            commands::jira_move,
            commands::jira_cancel,
            commands::jira_start,
            commands::open_web_url,
            commands::find_files,
            commands::open_file,
            commands::list_editors,
            commands::open_session_folder,
            commands::read_clipboard_text,
            commands::write_clipboard_text,
            commands::notify_terminal,
            commands::update_check,
            commands::update_download,
            commands::update_install,
        ])
        .build(tauri::generate_context!())
        .expect("error while running Terminus")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                // They would go on by themselves, for an answer nobody reads.
                let state = app.state::<SharedAppState>();
                state.claude_search().cancel_all();
                state.jira().close();
                state.clipboard().close();
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::persistence::{default_workspace_name, Repository};
    use crate::state::AppState;
    use tempfile::tempdir;

    #[test]
    fn health_check_reports_version() {
        let response = health_check();
        assert_eq!(response.version, env!("CARGO_PKG_VERSION"));
        assert!(!response.platform.is_empty());
    }

    #[test]
    fn capabilities_deny_shell_and_broad_fs() {
        let raw = include_str!("../capabilities/default.json");
        assert!(!raw.contains("shell:"));
        assert!(!raw.contains("fs:"));
        assert!(!raw.contains("allow-execute"));
        assert!(!raw.contains("updater:"));
        assert!(!raw.contains("notification:"));
    }

    #[test]
    fn app_error_is_public_contract() {
        let payload: ErrorPayload = AppError::Message("x".into()).into();
        assert_eq!(payload.code, "APP_ERROR");
        assert!(payload.recoverable);
    }

    #[test]
    fn default_workspace_name_is_stable() {
        assert_eq!(default_workspace_name(), "Workspace 1");
    }

    #[test]
    fn ensure_default_workspace_creates_once() {
        let dir = tempdir().expect("tempdir");
        let db = dir.path().join("t.db");
        let repo = Repository::open(&db).expect("open");
        let project = repo
            .add_project(dir.path(), "Demo", "#fff")
            .expect("add project");

        let ws1 = repo.ensure_default_workspace(&project.id).expect("ensure");
        assert_eq!(ws1.name, "Workspace 1");
        let ws2 = repo
            .ensure_default_workspace(&project.id)
            .expect("ensure again");
        assert_eq!(ws1.id, ws2.id);

        let updated = repo.get_project(&project.id).expect("get").expect("exists");
        assert_eq!(
            updated.last_active_workspace_id.as_deref(),
            Some(ws1.id.as_str())
        );
    }

    #[test]
    fn app_state_open_at_loads_bootstrap() {
        let dir = tempdir().expect("tempdir");
        let db = dir.path().join("state.db");
        let app_state = AppState::new();
        app_state.open_at(&db).expect("open_at");
        app_state
            .with_open_repository(|repo| {
                let state = repo.load_bootstrap_state()?;
                assert!(state.projects.is_empty());
                Ok(())
            })
            .expect("bootstrap");
    }
}
