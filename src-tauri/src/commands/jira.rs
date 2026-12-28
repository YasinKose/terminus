use std::sync::Arc;

use tauri::State;

use crate::jira::{JiraContext, JiraIssue, JiraPage, JiraTab};
use crate::state::{AppState, SharedAppState};
use crate::ErrorPayload;

/// Asks `acli` whose Jira it is. Each `number` is higher than those before, and
/// ends the request of its kind that still runs.
#[tauri::command]
pub async fn jira_check(
    state: State<'_, SharedAppState>,
    number: u64,
) -> Result<JiraContext, ErrorPayload> {
    blocking(state, move |state| {
        state.jira().check(state.login_environment(), number)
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
        let env = state.login_environment();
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
        let env = state.login_environment();
        state.jira().issue(env, &context, &key, number)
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
            message: "the work with acli has stopped unexpectedly".into(),
            details: None,
            recoverable: true,
        })
    })
}
