use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, State};

use crate::claude::{
    config_dir, end_session, find_mentions, find_quotes, find_terminals, is_running, list_sessions,
    resume_command, search, session_of_process, ClaudeNow, ClaudeSessions, Mentions, OpenTerminal,
    ProjectFolders, Quotes, Remark, SearchAnswer, SearchError, SearchMatch,
};
use crate::pty::{resolve_env, CommandRun, PromptState, PtySession};
use crate::state::SharedAppState;
use crate::AppError;

/// The setting that adds `--dangerously-skip-permissions`.
const SKIP_PERMISSIONS: &str = "claude.skipPermissions";
/// What Claude needs to save its work and quit.
const END_PATIENCE: Duration = Duration::from_secs(5);

/// The Claude Code sessions of a project, by id, name, folder and branch only.
#[tauri::command]
pub async fn claude_list_sessions(
    app: AppHandle,
    state: State<'_, SharedAppState>,
    project_id: String,
) -> Result<ClaudeSessions, AppError> {
    let state = Arc::clone(state.inner());
    blocking(move || list_project_sessions(&app, &state, &project_id)).await
}

async fn blocking<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, AppError> + Send + 'static,
) -> Result<T, AppError> {
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|error| AppError::Message(format!("Claude task failed: {error}")))?
}

fn list_project_sessions(
    app: &AppHandle,
    state: &SharedAppState,
    project_id: &str,
) -> Result<ClaudeSessions, AppError> {
    let env = default_env(app, state)?;
    let (project, _) = project_folders(app, state, project_id, &env)?;
    let Some(config) = config_dir(from(&env)) else {
        return Ok(ClaudeSessions {
            available: false,
            sessions: Vec::new(),
        });
    };
    Ok(ClaudeSessions {
        available: true,
        sessions: list_sessions(&config, &project),
    })
}

/// With the name that the user gave the project.
fn project_folders(
    app: &AppHandle,
    state: &SharedAppState,
    project_id: &str,
    env: &HashMap<String, String>,
) -> Result<(ProjectFolders, String), AppError> {
    let projects = state.with_repository(app, |repo| repo.list_projects())?;
    let project = projects
        .iter()
        .find(|project| project.id == project_id)
        .ok_or_else(|| AppError::Message(format!("project not found: {project_id}")))?;
    let folders: Vec<PathBuf> = projects
        .iter()
        .map(|project| PathBuf::from(&project.canonical_path))
        .collect();
    let home = from(env)("HOME").map(PathBuf::from);
    let root = Path::new(&project.canonical_path);
    let folders = ProjectFolders::new(root, &folders, home.as_deref());
    Ok((folders, project.display_name.clone()))
}

/// What a new terminal with the default profile gets.
fn default_env(
    app: &AppHandle,
    state: &SharedAppState,
) -> Result<HashMap<String, String>, AppError> {
    let profile = state.with_repository(app, |repo| repo.resolve_profile_or_default(None))?;
    match profile {
        Some(profile) => resolve_env(&profile, state.login_environment()),
        None => Ok(state.login_environment().as_map().clone()),
    }
}

fn from(env: &HashMap<String, String>) -> impl Fn(&str) -> Option<String> + '_ {
    |key| env.get(key).cloned().or_else(|| std::env::var(key).ok())
}

/// Ends a session where it is open now, so that it can go on in Terminus.
/// False when it goes on there.
#[tauri::command]
pub async fn claude_end_session(
    app: AppHandle,
    state: State<'_, SharedAppState>,
    claude_id: String,
) -> Result<bool, AppError> {
    let state = Arc::clone(state.inner());
    blocking(move || {
        let config = config_dir(from(&default_env(&app, &state)?));
        Ok(config.is_some_and(|config| end_session(&config, &claude_id, END_PATIENCE)))
    })
    .await
}

#[derive(Debug, Clone, Serialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "state"
)]
pub enum ClaudeSearch {
    Found {
        matches: Vec<SearchMatch>,
        /// What Claude says about them.
        reply: Option<String>,
        /// The reply is what the user wants to know; there is nothing to open.
        is_answer: bool,
    },
    Cancelled,
    TimedOut,
    /// There is no `claude` program to ask.
    NoClaude,
    /// What Claude said instead of an answer.
    Failed {
        said: String,
    },
}

impl From<Result<SearchAnswer, SearchError>> for ClaudeSearch {
    fn from(answer: Result<SearchAnswer, SearchError>) -> Self {
        match answer {
            Ok(SearchAnswer {
                matches,
                reply,
                is_answer,
            }) => Self::Found {
                matches,
                reply,
                is_answer,
            },
            Err(SearchError::Cancelled) => Self::Cancelled,
            Err(SearchError::TimedOut) => Self::TimedOut,
            Err(SearchError::NoClaude) => Self::NoClaude,
            Err(SearchError::Failed(said)) => Self::Failed { said },
        }
    }
}

/// Asks the user's own Claude which of the sessions `among` fit `request`.
/// Sends their names, folders, branches and dates, and pieces of what the user
/// wrote in them. `number` is higher than that of any search before.
#[tauri::command]
pub async fn claude_search_sessions(
    app: AppHandle,
    state: State<'_, SharedAppState>,
    number: u64,
    project_id: String,
    request: String,
    among: HashSet<String>,
) -> Result<ClaudeSearch, AppError> {
    let state = Arc::clone(state.inner());
    let run = state.claude_search().begin(number);
    blocking(move || {
        let env = env_to_ask(&app, &state)?;
        let (project, name) = project_folders(&app, &state, &project_id, &env)?;
        let Some(config) = config_dir(from(&env)) else {
            return Ok(ClaudeSearch::NoClaude);
        };
        Ok(search(&run, &config, &project, &name, &among, &request, &env).into())
    })
    .await
}

fn env_to_ask(
    app: &AppHandle,
    state: &SharedAppState,
) -> Result<HashMap<String, String>, AppError> {
    let mut env = default_env(app, state)?;
    if let (false, Ok(path)) = (env.contains_key("PATH"), std::env::var("PATH")) {
        env.insert("PATH".into(), path);
    }
    Ok(env)
}

/// Asks the user's own Claude which of `terminals` fit `request`, or what it asks
/// about them. Sends what they hold about each, and pieces of what the user and
/// the Claude in it wrote. `before` is what was asked just before. `words` are
/// those that their `hits` count. `number` is as for a search.
#[tauri::command]
pub async fn claude_find_terminals(
    app: AppHandle,
    state: State<'_, SharedAppState>,
    number: u64,
    request: String,
    before: Vec<Remark>,
    words: Vec<String>,
    terminals: Vec<OpenTerminal>,
) -> Result<ClaudeSearch, AppError> {
    let state = Arc::clone(state.inner());
    let run = state.claude_search().begin(number);
    blocking(move || {
        let env = env_to_ask(&app, &state)?;
        let config = config_dir(from(&env));
        let config = config.as_deref();
        Ok(find_terminals(&run, config, &request, &before, &words, &terminals, &env).into())
    })
    .await
}

#[tauri::command]
pub fn claude_cancel_search(state: State<'_, SharedAppState>, number: u64) {
    state.claude_search().cancel(number);
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ClaudeResume {
    Started,
    /// Open in some terminal, here or elsewhere; nothing was typed.
    Running,
    /// The terminal does not wait for a command; nothing was typed.
    Busy,
    /// The user has begun to type something; nothing was typed.
    Unfinished,
    /// Claude no longer has the session, or its folder is gone.
    Missing,
}

/// Goes on with a Claude session in a terminal that waits at its prompt.
/// `unasked`: the user only opened the terminal.
#[tauri::command]
pub async fn claude_resume(
    app: AppHandle,
    state: State<'_, SharedAppState>,
    session_id: String,
    claude_id: String,
    unasked: bool,
) -> Result<ClaudeResume, AppError> {
    let state = Arc::clone(state.inner());
    let session = state.sessions().get_session(&session_id)?;
    blocking(move || {
        resume(&session, &claude_id, unasked, || {
            let setting = state.with_repository(&app, |repo| repo.setting(SKIP_PERMISSIONS))?;
            // Only when the user turned it on: Claude asks less with it.
            Ok(setting == Some(true.into()))
        })
    })
    .await
}

fn resume(
    session: &PtySession,
    claude_id: &str,
    unasked: bool,
    skips_permissions: impl FnOnce() -> Result<bool, AppError>,
) -> Result<ClaudeResume, AppError> {
    let Some(config) = config_dir(|key| session.env(key)) else {
        return Ok(ClaudeResume::Missing);
    };
    if is_running(&config, claude_id) {
        return Ok(ClaudeResume::Running);
    }
    // The start-up files may change the folder, so that is only known now.
    let typed = match session.wait_for_prompt(unasked) {
        PromptState::Ready(typed) => typed,
        PromptState::Busy => return Ok(ClaudeResume::Busy),
        PromptState::Unfinished => return Ok(ClaudeResume::Unfinished),
    };
    let current_dir = session.current_dir();
    // Waiting takes long enough to change the setting.
    let skip_permissions = skips_permissions()?;
    let Some(command) =
        resume_command(&config, claude_id, current_dir.as_deref(), skip_permissions)
    else {
        return Ok(ClaudeResume::Missing);
    };
    // Each wait is long enough to open it in another terminal. Asked before a
    // begun command is dropped, and once more before typing.
    let still_closed = || !is_running(&config, claude_id);
    if !still_closed() {
        return Ok(ClaudeResume::Running);
    }
    Ok(
        match session.run_at_prompt(typed, &command, still_closed)? {
            CommandRun::Started => ClaudeResume::Started,
            CommandRun::Busy => ClaudeResume::Busy,
            CommandRun::Unfinished => ClaudeResume::Unfinished,
            CommandRun::Unwanted => ClaudeResume::Running,
        },
    )
}

/// What was said with `text` in it, for each of the sessions `ids` that has it.
/// `number` is higher than that of any search before, which ends.
#[tauri::command]
pub async fn claude_find_text(
    app: AppHandle,
    state: State<'_, SharedAppState>,
    number: u64,
    ids: HashSet<String>,
    text: String,
) -> Result<HashMap<String, Quotes>, AppError> {
    let state = Arc::clone(state.inner());
    blocking(move || {
        let goes_on = state.latest_find().begin(number);
        let config = config_dir(from(&default_env(&app, &state)?));
        Ok(config.map_or_else(HashMap::new, |config| {
            find_quotes(&config, &ids, &text, goes_on)
        }))
    })
    .await
}

/// What each of the sessions `ids` says about the work `key`, if it names it.
/// `number` is as for [`claude_find_text`], which this ends too.
#[tauri::command]
pub async fn claude_find_mentions(
    app: AppHandle,
    state: State<'_, SharedAppState>,
    number: u64,
    ids: HashSet<String>,
    key: String,
) -> Result<HashMap<String, Mentions>, AppError> {
    let state = Arc::clone(state.inner());
    blocking(move || {
        let goes_on = state.latest_find().begin(number);
        let config = config_dir(from(&default_env(&app, &state)?));
        Ok(config.map_or_else(HashMap::new, |config| {
            find_mentions(&config, &ids, &key, goes_on)
        }))
    })
    .await
}

/// The Claude session that a terminal has open now, and what it does.
#[tauri::command(async)]
pub fn claude_session_of(
    state: State<'_, SharedAppState>,
    session_id: String,
) -> Result<Option<ClaudeNow>, AppError> {
    let session = state.sessions().get_session(&session_id)?;
    Ok(session.foreground_process_group().and_then(|process_id| {
        session_of_process(&config_dir(|key| session.env(key))?, process_id)
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn answers_with_the_names_the_page_knows() {
        let answer = ClaudeSearch::from(Ok(SearchAnswer {
            matches: vec![SearchMatch {
                id: "a".into(),
                why: None,
            }],
            reply: Some("It is merged.".into()),
            is_answer: true,
        }));
        assert_eq!(
            serde_json::to_value(answer).unwrap(),
            json!({
                "state": "found",
                "matches": [{ "id": "a", "why": null }],
                "reply": "It is merged.",
                "isAnswer": true,
            })
        );
        assert_eq!(
            serde_json::to_value(ClaudeSearch::TimedOut).unwrap(),
            json!({ "state": "timedOut" })
        );
    }
}
