use std::path::{Path, PathBuf};
use std::sync::Arc;

use tauri::{AppHandle, Manager, State};

use crate::jira::{
    can_start, clean_prompts, launch, project_is_gone, JiraContext, JiraIssue, JiraPage, JiraRef,
    JiraStatus, JiraTab, PROMPT_LIFE,
};
use crate::state::{AppState, SharedAppState};
use crate::{AppError, ErrorPayload};

/// Asks `acli` whose Jira it is. Each `number` is higher than those before, and
/// ends the request of its kind that still runs.
#[tauri::command]
pub async fn jira_check(
    state: State<'_, SharedAppState>,
    number: u64,
) -> Result<JiraContext, ErrorPayload> {
    blocking(state, move |state| {
        state.jira().check(&state.login_environment(), number)
    })
    .await
}

/// The issues of a tab. `context` is from the last check. With `force` nothing is
/// taken from what is remembered.
#[tauri::command]
pub async fn jira_list(
    state: State<'_, SharedAppState>,
    context: JiraContext,
    tab: JiraTab,
    force: bool,
    number: u64,
) -> Result<JiraPage, ErrorPayload> {
    blocking(state, move |state| {
        let env = &state.login_environment();
        state.jira().list(env, &context, tab, force, number)
    })
    .await
}

/// All that is shown of an issue.
#[tauri::command]
pub async fn jira_issue(
    state: State<'_, SharedAppState>,
    context: JiraContext,
    key: String,
    number: u64,
) -> Result<JiraIssue, ErrorPayload> {
    blocking(state, move |state| {
        let env = &state.login_environment();
        state.jira().issue(env, &context, &key, number)
    })
    .await
}

/// The titles of at most five issues, for a terminal that can be about one of them.
/// Those that there are not are missing.
#[tauri::command]
pub async fn jira_titles(
    state: State<'_, SharedAppState>,
    context: JiraContext,
    keys: Vec<String>,
    number: u64,
) -> Result<Vec<JiraRef>, ErrorPayload> {
    blocking(state, move |state| {
        let env = &state.login_environment();
        state.jira().titles(env, &context, &keys, number)
    })
    .await
}

/// The statuses that issues like `key` can have, as far as others have them.
#[tauri::command]
pub async fn jira_statuses(
    state: State<'_, SharedAppState>,
    context: JiraContext,
    key: String,
    number: u64,
) -> Result<Vec<JiraStatus>, ErrorPayload> {
    blocking(state, move |state| {
        let env = &state.login_environment();
        state.jira().statuses(env, &context, &key, number)
    })
    .await
}

/// Changes something in Jira: gives the issue `key` one of those statuses, after
/// the user has confirmed it. `jira_cancel` does not end that, but then nobody
/// looks whether it has worked.
#[tauri::command]
pub async fn jira_move(
    state: State<'_, SharedAppState>,
    context: JiraContext,
    key: String,
    status: String,
    number: u64,
) -> Result<JiraStatus, ErrorPayload> {
    blocking(state, move |state| {
        let env = &state.login_environment();
        state.jira().change(env, &context, &key, &status, number)
    })
    .await
}

/// Ends the requests with a number up to `through`. Not on the main thread: it
/// waits for one that is just being started.
#[tauri::command]
pub async fn jira_cancel(
    state: State<'_, SharedAppState>,
    through: u64,
) -> Result<(), ErrorPayload> {
    blocking(state, move |state| {
        state.jira().cancel(through);
        Ok(())
    })
    .await
}

/// Starts Claude with `text`, for the issue `key`, in the terminal `session_id`
/// that was just opened in the project `project_id`. Gives the id of its session
/// once it runs, which can take more than ten minutes: it can ask the user
/// something there first. Nothing is typed when the user has begun to use the
/// terminal.
#[tauri::command]
pub async fn jira_start(
    state: State<'_, SharedAppState>,
    app: AppHandle,
    session_id: String,
    project_id: String,
    key: String,
    text: String,
) -> Result<String, ErrorPayload> {
    can_start()?;
    // Now: another shell can take its place while this waits.
    let session = state.sessions().get_session(&session_id)?;
    blocking(state, move |state| {
        let project = state.with_repository(&app, |repo| repo.get_project(&project_id))?;
        let project = project.ok_or_else(project_is_gone)?;
        let root = Path::new(&project.canonical_path);
        launch(state, session, root, &prompts_folder(&app)?, &key, &text)
    })
    .await
}

/// Where the texts lie that are on their way to Claude.
fn prompts_folder(app: &AppHandle) -> Result<PathBuf, AppError> {
    let data = app.path().app_data_dir();
    let data = data.map_err(|e| AppError::Message(format!("no folder for data: {e}")))?;
    Ok(data.join("jira-prompts"))
}

/// At the start of the app: one that was killed can have left some. It was killed
/// just before when they are new, or it runs beside this one, which only time tells.
pub fn clean_jira_prompts(app: &AppHandle) {
    // The next start tries it again.
    let tell = |error: String| eprintln!("texts for Claude could not be removed: {error}");
    let clean = move |folder: &Path| {
        clean_prompts(folder).unwrap_or_else(|error| {
            tell(error.to_string());
            false
        })
    };
    let folder = match prompts_folder(app) {
        Ok(folder) => folder,
        Err(error) => return tell(error.to_string()),
    };
    if clean(&folder) {
        std::thread::spawn(move || {
            std::thread::sleep(PROMPT_LIFE);
            clean(&folder);
        });
    }
}

async fn blocking<T: Send + 'static>(
    state: State<'_, SharedAppState>,
    task: impl FnOnce(&AppState) -> Result<T, ErrorPayload> + Send + 'static,
) -> Result<T, ErrorPayload> {
    let state = Arc::clone(state.inner());
    let done = tauri::async_runtime::spawn_blocking(move || task(&state)).await;
    done.unwrap_or_else(|_| {
        Err(ErrorPayload {
            code: "JIRA_PROCESS",
            // Its reason could hold a text of Jira.
            message: "the work for Jira has stopped unexpectedly".into(),
            details: None,
            recoverable: true,
        })
    })
}
