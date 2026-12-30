use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, State};

use crate::claude::{
    count_keys, end_session, find_mentions, find_quotes, find_terminals, is_running, last_calls,
    list_sessions, recap, resume_command, search, session_of_process, Asker, Call, ClaudeNow,
    ClaudeSessions, Mentions, OpenTerminal, Place, ProjectFolders, Quotes, Recap, Remark,
    SearchAnswer, SearchError, SearchMatch, Tell,
};
#[cfg(windows)]
use crate::claude::{find_claude, first_command, folder_of, shell_of};
use crate::platform::{env_value, HOME};
use crate::pty::{resolve_env, CommandRun, PromptState, PtySession};
#[cfg(windows)]
use crate::pty::{SessionManager, TypedInput};
use crate::state::SharedAppState;
use crate::AppError;

/// The setting that adds `--dangerously-skip-permissions`.
const SKIP_PERMISSIONS: &str = "claude.skipPermissions";
/// What Claude needs to save its work and quit. On Windows a helper starts first.
const END_PATIENCE: Duration = Duration::from_secs(if cfg!(windows) { 10 } else { 5 });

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

pub(super) async fn blocking<T: Send + 'static>(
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
    let shell = DefaultShell::of(app, state)?;
    let config = shell.claude()?;
    let (project, _) = project_folders(app, state, project_id, &shell.env, config.as_ref())?;
    let Some(config) = config else {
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
    claude: Option<&Place>,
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
    let home = from(env)(HOME).map(PathBuf::from);
    let root = Path::new(&project.canonical_path);
    let folders = ProjectFolders::new(root, &folders, home.as_deref())
        .with_home(claude.and_then(Place::other_home).as_deref());
    Ok((folders, project.display_name.clone()))
}

/// What a new terminal with the default profile runs, and with what.
pub(super) struct DefaultShell {
    executable: Option<String>,
    args: Vec<String>,
    env: HashMap<String, String>,
}

impl DefaultShell {
    pub(super) fn of(app: &AppHandle, state: &SharedAppState) -> Result<Self, AppError> {
        let profile = state.with_repository(app, |repo| repo.resolve_profile_or_default(None))?;
        let Some(profile) = profile else {
            return Ok(Self {
                executable: None,
                args: Vec::new(),
                env: state.login_environment().as_map().clone(),
            });
        };
        Ok(Self {
            env: resolve_env(&profile, &state.login_environment())?,
            // One that cannot be read is told when a terminal opens with it.
            args: serde_json::from_str(&profile.args_json).unwrap_or_default(),
            executable: profile.executable,
        })
    }

    /// Where the Claude that runs there keeps its records.
    fn claude(&self) -> Result<Option<Place>, AppError> {
        Place::of(self.executable.as_deref(), &self.args, from(&self.env))
    }

    /// Whether to look there starts a system that does not run.
    fn is_asleep(&self) -> bool {
        Place::is_asleep(self.executable.as_deref(), &self.args, from(&self.env))
    }

    /// Asks the Claude that is found there.
    pub(super) fn asker(self) -> Asker {
        let mut env = self.env;
        if let (None, Ok(path)) = (env_value(&env, "PATH"), std::env::var("PATH")) {
            env.insert("PATH".into(), path);
        }
        Asker::of(self.executable.as_deref(), &self.args, env)
    }
}

/// Where the Claudes that the user has or had in terminals keep their records.
pub(super) struct ClaudePlaces {
    /// The ones that come first count, for a session with records in several.
    pub(super) places: Vec<Place>,
    /// One of them does not answer now.
    is_one_missing: bool,
}

impl ClaudePlaces {
    /// Those of a new terminal, of the ones that are open, and of this computer
    /// itself. `wakes`: a system that does not run may start for it.
    pub(super) fn of(
        app: &AppHandle,
        state: &SharedAppState,
        wakes: bool,
    ) -> Result<Self, AppError> {
        let shell = DefaultShell::of(app, state)?;
        let default = (wakes || !shell.is_asleep()).then(|| shell.claude());
        let open = state.sessions().running();
        let open = open.iter().map(|session| claude_of(session));
        // What a profile sets can be meant for another system.
        let here = Ok(Place::here(from(state.login_environment().as_map())));
        Ok(Self::from(default.into_iter().chain(open).chain([here])))
    }

    fn from(all: impl Iterator<Item = Result<Option<Place>, AppError>>) -> Self {
        let mut places: Vec<Place> = Vec::new();
        let mut is_one_missing = false;
        for place in all {
            match place {
                Ok(Some(place)) if places.iter().all(|known| **known != *place) => {
                    places.push(place);
                }
                Ok(_) => {}
                Err(_) => is_one_missing = true,
            }
        }
        Self {
            places,
            is_one_missing,
        }
    }
}

/// Where the Claude in a terminal keeps its records.
pub(super) fn claude_of(session: &PtySession) -> Result<Option<Place>, AppError> {
    let profile = session.profile();
    let env = |key: &str| session.env(key);
    Place::of(Some(&profile.executable), &profile.args, env)
}

/// Whether to look there starts a system that does not run.
pub(super) fn is_asleep(session: &PtySession) -> bool {
    let profile = session.profile();
    let env = |key: &str| session.env(key);
    Place::is_asleep(Some(&profile.executable), &profile.args, env)
}

fn from(env: &HashMap<String, String>) -> impl Fn(&str) -> Option<String> + '_ {
    |key| {
        env_value(env, key)
            .cloned()
            .or_else(|| std::env::var(key).ok())
    }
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
        let config = DefaultShell::of(&app, &state)?.claude()?;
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
        /// The user wants this passed on to one of the matches.
        tell: Option<Tell>,
    },
    Cancelled,
    TimedOut,
    /// There is no `claude` program to ask.
    NoClaude,
    /// This one is too old for this.
    Outdated {
        program: String,
    },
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
                tell,
            }) => Self::Found {
                matches,
                reply,
                is_answer,
                tell,
            },
            Err(SearchError::Cancelled) => Self::Cancelled,
            Err(SearchError::TimedOut) => Self::TimedOut,
            Err(SearchError::NoClaude) => Self::NoClaude,
            Err(SearchError::Outdated(program)) => Self::Outdated { program },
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
        let shell = DefaultShell::of(&app, &state)?;
        let config = shell.claude()?;
        let (project, name) =
            project_folders(&app, &state, &project_id, &shell.env, config.as_ref())?;
        let Some(config) = config else {
            return Ok(ClaudeSearch::NoClaude);
        };
        let asker = shell.asker();
        Ok(search(&run, &config, &project, &name, &among, &request, &asker).into())
    })
    .await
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
        let known = ClaudePlaces::of(&app, &state, true)?.places;
        let asker = DefaultShell::of(&app, &state)?.asker();
        Ok(find_terminals(&run, &known, &request, &before, &words, &terminals, &asker).into())
    })
    .await
}

#[tauri::command]
pub fn claude_cancel_search(state: State<'_, SharedAppState>, number: u64) {
    state.claude_search().cancel(number);
}

/// The last four are only for Windows. Nothing tells there whether a shell of
/// its own waits for a command, so it is started anew with the session, and
/// `Unfinished` is not for those.
#[allow(dead_code)]
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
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
    /// The user has typed something, which a new shell would forget.
    Used,
    /// Not known how this shell begins with a command, or it cannot go there.
    WrongShell,
    /// There is no `claude` program.
    NoClaude,
    /// The Linux of the terminal does not answer now; nothing was typed.
    NoAnswer,
}

/// Goes on with a Claude session in a terminal that waits at its prompt.
/// `unasked`: the user only opened the terminal. `start_over`: they know that
/// the shell begins anew.
#[tauri::command]
pub async fn claude_resume(
    app: AppHandle,
    state: State<'_, SharedAppState>,
    session_id: String,
    claude_id: String,
    unasked: bool,
    start_over: bool,
) -> Result<ClaudeResume, AppError> {
    let state = Arc::clone(state.inner());
    let session = state.sessions().get_session(&session_id)?;
    blocking(move || {
        let Some(claude_id) = crate::claude::canonical_id(&claude_id) else {
            return Ok(ClaudeResume::Missing);
        };
        let Some(mut claim) = state.claude_starts().claim(&claude_id, &session_id) else {
            return Ok(ClaudeResume::Running);
        };
        let skips_permissions = || {
            let setting = state.with_repository(&app, |repo| repo.setting(SKIP_PERMISSIONS))?;
            // Only when the user turned it on: Claude asks less with it.
            Ok(setting == Some(true.into()))
        };
        #[cfg(windows)]
        let result = if session.is_in_linux() {
            resume(&session, &claude_id, unasked, skips_permissions)
        } else {
            let is_agreed = start_over && !unasked;
            resume_in_new_shell(
                state.sessions(),
                &session,
                &claude_id,
                is_agreed,
                skips_permissions,
            )
        };
        #[cfg(not(windows))]
        let result = {
            let _ = start_over;
            resume(&session, &claude_id, unasked, skips_permissions)
        };
        match result {
            Ok(ClaudeResume::Started) => claim.has_started(),
            Err(AppError::WslNoAnswer) => return Ok(ClaudeResume::NoAnswer),
            _ => {}
        }
        result
    })
    .await
}

/// How long the start-up files of a shell may run programs.
#[cfg(windows)]
const START_PATIENCE: Duration = Duration::from_secs(8);

/// `is_agreed`: the user knows that the terminal forgets what was typed.
#[cfg(windows)]
fn resume_in_new_shell(
    sessions: &SessionManager,
    session: &Arc<PtySession>,
    claude_id: &str,
    is_agreed: bool,
    skips_permissions: impl FnOnce() -> Result<bool, AppError>,
) -> Result<ClaudeResume, AppError> {
    let env = |key: &str| session.env(key);
    let typed = session.typed();
    let place = claude_of(session)?.and_then(|config| {
        let folder = folder_of(&config, claude_id, &session.cwd)?;
        Some((config, folder))
    });
    let Some((config, folder)) = place else {
        return Ok(ClaudeResume::Missing);
    };
    let profile = session.profile();
    let Some(shell) = shell_of(&profile.executable, &profile.args) else {
        return Ok(ClaudeResume::WrongShell);
    };
    let Some(claude) = find_claude(env) else {
        return Ok(ClaudeResume::NoClaude);
    };
    let skip_permissions = skips_permissions()?;
    let first = first_command(shell, claude_id, &folder, &claude, skip_permissions);
    let Some(first) = first else {
        return Ok(ClaudeResume::WrongShell);
    };
    let deadline = std::time::Instant::now() + START_PATIENCE;
    while session.is_running() && !session.runs_nothing() {
        if std::time::Instant::now() >= deadline {
            return Ok(ClaudeResume::Busy);
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    if !session.is_running() {
        return Ok(ClaudeResume::Busy);
    }
    // Asked last: waiting takes long enough to open it elsewhere.
    if is_running(&config, claude_id) {
        return Ok(ClaudeResume::Running);
    }
    if !is_agreed && typed != TypedInput::default() {
        return Ok(ClaudeResume::Used);
    }
    let is_replaced = sessions.replace_shell(session, typed, &first, || session.runs_nothing())?;
    Ok(if is_replaced {
        ClaudeResume::Started
    } else if session.typed() != typed {
        ClaudeResume::Used
    } else {
        ClaudeResume::Busy
    })
}

/// In a terminal whose shell tells when it waits for a command.
fn resume(
    session: &PtySession,
    claude_id: &str,
    unasked: bool,
    skips_permissions: impl FnOnce() -> Result<bool, AppError>,
) -> Result<ClaudeResume, AppError> {
    let Some(config) = claude_of(session)? else {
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
    let current_dir = session.dir_at_prompt();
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
        // Only to end the one before.
        if ids.is_empty() || text.trim().is_empty() {
            return Ok(HashMap::new());
        }
        let known = ClaudePlaces::of(&app, &state, true)?.places;
        Ok(find_quotes(&known, &ids, &text, goes_on))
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
        if ids.is_empty() || key.trim().is_empty() {
            return Ok(HashMap::new());
        }
        let known = ClaudePlaces::of(&app, &state, true)?.places;
        Ok(find_mentions(&known, &ids, &key, goes_on))
    })
    .await
}

/// How many messages of the session `id` name each issue of the projects with these
/// `codes`. Nobody has asked for it, so it ends no search and wakes no system.
#[tauri::command]
pub async fn claude_count_keys(
    app: AppHandle,
    state: State<'_, SharedAppState>,
    id: String,
    codes: Vec<String>,
) -> Result<HashMap<String, u32>, AppError> {
    let state = Arc::clone(state.inner());
    blocking(move || {
        let known = ClaudePlaces::of(&app, &state, false)?.places;
        Ok(count_keys(&known, &id, &codes))
    })
    .await
}

/// What the work in the session `id`, which the terminal `session_id` has or
/// had open, is. None when there is no record of it.
#[tauri::command]
pub async fn claude_recap(
    app: AppHandle,
    state: State<'_, SharedAppState>,
    session_id: String,
    id: String,
) -> Result<Option<Recap>, AppError> {
    let state = Arc::clone(state.inner());
    blocking(move || {
        let find = |places: &[Place]| {
            recap(places, &id)
                .map_err(|error| AppError::Message(format!("record not readable: {error}")))
        };
        // The terminal can have been stopped, or had another profile before.
        let own = match state.sessions().get_session(&session_id) {
            Ok(session) => claude_of(&session)?,
            Err(_) => None,
        };
        if let Some(recap) = find(own.as_slice())? {
            return Ok(Some(recap));
        }
        let known = ClaudePlaces::of(&app, &state, true)?;
        match find(&known.places)? {
            None if known.is_one_missing => Err(AppError::WslNoAnswer),
            recap => Ok(recap),
        }
    })
    .await
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeHere {
    #[serde(flatten)]
    now: ClaudeNow,
    /// What it called the user for last.
    calls: Vec<Call>,
}

/// The Claude session that a terminal has open now, and what it does.
#[tauri::command]
pub async fn claude_session_of(
    state: State<'_, SharedAppState>,
    session_id: String,
) -> Result<Option<ClaudeHere>, AppError> {
    let session = state.sessions().get_session(&session_id)?;
    blocking(move || {
        let Some(process_id) = session.program_in_front() else {
            return Ok(None);
        };
        Ok(claude_of(&session)?.and_then(|config| {
            let now = session_of_process(&config, process_id)?;
            let calls = last_calls(&config, &now.id);
            Some(ClaudeHere { now, calls })
        }))
    })
    .await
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
            tell: Some(Tell {
                text: "Go on.".into(),
                is_own: true,
            }),
        }));
        assert_eq!(
            serde_json::to_value(answer).unwrap(),
            json!({
                "state": "found",
                "matches": [{ "id": "a", "why": null }],
                "reply": "It is merged.",
                "isAnswer": true,
                "tell": { "text": "Go on.", "isOwn": true },
            })
        );
        assert_eq!(
            serde_json::to_value(ClaudeSearch::TimedOut).unwrap(),
            json!({ "state": "timedOut" })
        );
    }

    #[test]
    fn keeps_each_place_once_and_knows_when_one_does_not_answer() {
        let place = |name: &str| Place::from(PathBuf::from(name));
        let all = |all: Vec<Result<Option<Place>, AppError>>| {
            let known = ClaudePlaces::from(all.into_iter());
            (known.places, known.is_one_missing)
        };
        assert_eq!(
            all(vec![
                Ok(Some(place("b"))),
                Ok(Some(place("a"))),
                Ok(None),
                Ok(Some(place("b"))),
            ]),
            (vec![place("b"), place("a")], false)
        );
        assert_eq!(
            all(vec![Err(AppError::WslNoAnswer), Ok(Some(place("a")))]),
            (vec![place("a")], true)
        );
    }

    /// With real shells and a program in the place of `claude.exe`.
    #[cfg(windows)]
    mod on_windows {
        use std::fs;
        use std::time::Instant;

        use tempfile::{tempdir, TempDir};

        use super::*;
        use crate::claude::end_session_outside;
        use crate::claude::stand_in;
        use crate::platform::without_verbatim_prefix;
        use crate::pty::{
            process_name, process_started_at, OpenSessionRequest, PtyEvent, ResolvedProfile,
            SessionManager,
        };

        const A: &str = "0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a01";
        /// A console asks where its cursor is.
        const WHERE: &str = "\x1b[6n";

        struct Setup {
            sessions: Arc<SessionManager>,
            base: PathBuf,
            _dir: TempDir,
        }

        fn setup() -> Setup {
            let dir = tempdir().unwrap();
            let base = without_verbatim_prefix(fs::canonicalize(dir.path()).unwrap());
            for folder in ["config/projects/x", "config/sessions", "a bin"] {
                fs::create_dir_all(base.join(folder)).unwrap();
            }
            fs::copy(stand_in::program(), base.join("a bin/claude.exe")).unwrap();
            Setup {
                sessions: Arc::new(SessionManager::new()),
                base,
                _dir: dir,
            }
        }

        impl Setup {
            /// A folder with session A.
            fn folder(&self, name: &str) -> PathBuf {
                let folder = self.base.join(name);
                fs::create_dir_all(&folder).unwrap();
                let line = json!({"type": "user", "cwd": folder, "entrypoint": "cli"});
                let record = format!("config/projects/x/{A}.jsonl");
                fs::write(self.base.join(record), line.to_string()).unwrap();
                folder
            }

            /// A terminal that answers its shell as the page does.
            fn open(&self, executable: &str, args: &[&str]) -> Arc<PtySession> {
                let system = |key: &str| std::env::var(key).unwrap_or_default();
                let path = format!("{};{}", self.base.join("a bin").display(), system("PATH"));
                let text = |path: PathBuf| path.to_string_lossy().into_owned();
                let env = HashMap::from([
                    // As Windows itself spells it.
                    ("Path".to_owned(), path),
                    (
                        "CLAUDE_CONFIG_DIR".to_owned(),
                        text(self.base.join("config")),
                    ),
                    (stand_in::NOTES.to_owned(), text(self.notes())),
                ]);
                let (sender, events) = std::sync::mpsc::channel();
                let sink = Arc::new(move |event: PtyEvent| {
                    let _ = sender.send(event);
                });
                let id = uuid::Uuid::new_v4().to_string();
                let request = OpenSessionRequest {
                    session_id: id.clone(),
                    profile: ResolvedProfile {
                        executable: executable.to_owned(),
                        args: args.iter().map(|arg| (*arg).to_owned()).collect(),
                        env,
                        cwd: self.base.clone(),
                    },
                    cols: 120,
                    rows: 30,
                };
                let sessions = Arc::downgrade(&self.sessions);
                let terminal = id.clone();
                std::thread::spawn(move || {
                    let mut said = String::new();
                    for event in events {
                        let PtyEvent::Output { data, .. } = event else {
                            continue;
                        };
                        let Some(sessions) = sessions.upgrade() else {
                            return;
                        };
                        // It can come in two parts.
                        said.push_str(&data);
                        while let Some(at) = said.find(WHERE) {
                            said.drain(..at + WHERE.len());
                            // Closed meanwhile, at the end of a test.
                            let _ = sessions.write(&terminal, "\x1b[1;1R");
                        }
                    }
                });
                self.sessions.open(request, sink).unwrap();
                self.sessions.get_session(&id).unwrap()
            }

            fn notes(&self) -> PathBuf {
                self.base.join("notes.txt")
            }

            fn resume(&self, session: &Arc<PtySession>, is_agreed: bool) -> ClaudeResume {
                resume_in_new_shell(&self.sessions, session, A, is_agreed, || Ok(false)).unwrap()
            }

            /// Where `claude.exe` ran, and with what.
            fn noted(&self) -> Vec<String> {
                wait_for("claude.exe", || {
                    let notes = fs::read_to_string(self.notes()).ok()?;
                    let lines: Vec<_> = notes.lines().map(str::to_owned).collect();
                    (lines.last()? == "end").then_some(lines)
                })
            }
        }

        fn wait_for<T>(what: &str, mut look: impl FnMut() -> Option<T>) -> T {
            let started = Instant::now();
            loop {
                if let Some(found) = look() {
                    return found;
                }
                assert!(started.elapsed() < Duration::from_secs(40), "no {what}");
                std::thread::sleep(Duration::from_millis(50));
            }
        }

        fn goes_on_in(shell: &str, folders: &[&str]) {
            let setup = setup();
            for name in folders {
                let folder = setup.folder(name);
                // The shells look in the current folder, too.
                let planted = format!("@echo planted> \"{}\"", setup.notes().display());
                fs::write(folder.join("claude.cmd"), planted).unwrap();
                let before = setup.open(shell, &[]);
                assert_eq!(setup.resume(&before, false), ClaudeResume::Started);
                assert_eq!(
                    setup.noted(),
                    [&*folder.to_string_lossy(), "--resume", A, "end"],
                    "{shell} in {name}"
                );
                assert!(!before.is_running());
                let id = &before.session_id;
                let now = setup.sessions.get_session(id).unwrap();
                let agent = wait_for("agent", || now.program_in_front());
                assert_eq!(process_name(agent).as_deref(), Some("claude.exe"));
                wait_for("title", || now.info().foreground_process_title);
                assert!(!now.runs_nothing());
                setup.sessions.close(id).unwrap();
                wait_for("end of claude", || {
                    process_name(agent).is_none().then_some(())
                });
                fs::remove_file(setup.notes()).unwrap();
            }
        }

        const FOLDERS: [&str; 8] = [
            "a b",
            "a !b! c",
            "x&y",
            "100%TEMP%",
            "it's $(1)",
            "a^b (1)",
            "Türkçe",
            "日本 ‘x’",
        ];

        #[test]
        fn goes_on_with_a_session_in_cmd() {
            goes_on_in("cmd.exe", &FOLDERS);
        }

        #[test]
        fn goes_on_with_a_session_in_powershell() {
            goes_on_in("powershell.exe", &FOLDERS);
        }

        #[test]
        fn asks_before_it_forgets_what_the_user_typed() {
            let setup = setup();
            setup.folder("shop");
            let session = setup.open("cmd.exe", &[]);
            let id = &session.session_id;
            setup.sessions.write(id, "echo x").unwrap();
            assert_eq!(setup.resume(&session, false), ClaudeResume::Used);
            assert!(session.is_running());
            assert_eq!(setup.resume(&session, true), ClaudeResume::Started);
            assert_eq!(setup.noted()[1..3], ["--resume", A]);
            setup.sessions.close(id).unwrap();
        }

        #[test]
        fn does_not_go_on_in_a_shell_that_has_ended() {
            let setup = setup();
            setup.folder("shop");
            let session = setup.open("cmd.exe", &[]);
            let id = &session.session_id;
            setup.sessions.write(id, "exit\r").unwrap();
            wait_for("end", || (!session.is_running()).then_some(()));
            assert_eq!(setup.resume(&session, true), ClaudeResume::Busy);
            assert!(!setup.notes().exists());
            setup.sessions.close(id).unwrap();
        }

        #[test]
        fn leaves_a_program_alone() {
            let setup = setup();
            setup.folder("shop");
            let session = setup.open("cmd.exe", &[]);
            let id = &session.session_id;
            let command = "ping -n 60 127.0.0.1 >nul\r";
            setup.sessions.write(id, command).unwrap();
            wait_for("ping", || (!session.runs_nothing()).then_some(()));
            assert_eq!(setup.resume(&session, true), ClaudeResume::Busy);
            assert!(session.is_running());
            setup.sessions.close(id).unwrap();
        }

        #[test]
        fn does_not_open_a_session_twice() {
            let setup = setup();
            setup.folder("shop");
            let mut elsewhere = std::process::Command::new(setup.base.join("a bin/claude.exe"))
                .env(stand_in::NOTES, setup.notes())
                .spawn()
                .unwrap();
            setup.noted();
            let file = format!("config/sessions/{}.json", elsewhere.id());
            let entry = json!({"sessionId": A, "kind": "interactive"});
            fs::write(setup.base.join(file), entry.to_string()).unwrap();
            let session = setup.open("cmd.exe", &[]);
            assert_eq!(setup.resume(&session, false), ClaudeResume::Running);
            elsewhere.kill().unwrap();
            elsewhere.wait().unwrap();
            assert_eq!(setup.resume(&session, false), ClaudeResume::Started);
            setup.sessions.close(&session.session_id).unwrap();
        }

        impl Setup {
            /// What a Claude writes about itself, which has session A.
            fn note(&self, claude: i32, entrypoint: &str) {
                let started = process_started_at(claude).unwrap();
                let since = started.duration_since(std::time::UNIX_EPOCH).unwrap();
                let ticks = (since.as_micros() + 11_644_473_600_000_000) * 10;
                let entry = json!({
                    "sessionId": A,
                    "kind": "interactive",
                    "entrypoint": entrypoint,
                    "procStart": ticks.to_string(),
                });
                let file = format!("config/sessions/{claude}.json");
                fs::write(self.base.join(file), entry.to_string()).unwrap();
            }

            /// Runs Claude in a terminal as the user would.
            fn run_claude(&self, session: &PtySession, command: &str) -> i32 {
                let line = format!("{command}\r");
                self.sessions.write(&session.session_id, &line).unwrap();
                self.noted();
                let claude = wait_for("claude", || session.program_in_front());
                self.note(claude, "cli");
                claude
            }

            /// As if this program were not the one that has the terminal.
            fn end_from_outside(&self, patience: Duration) -> bool {
                end_session_outside(&self.base.join("config").into(), A, patience, 0)
            }

            /// The shell takes another command. What is typed while it gets
            /// ready can be lost.
            fn answers(&self, session: &PtySession, name: &str) {
                let file = self.base.join(name);
                let line = format!("echo x > \"{}\"\r", file.display());
                let mut typed = None::<Instant>;
                wait_for(name, || {
                    if typed.map_or(true, |at| at.elapsed() > Duration::from_secs(3)) {
                        typed = Some(Instant::now());
                        self.sessions.write(&session.session_id, &line).unwrap();
                    }
                    file.exists().then_some(())
                });
            }
        }

        #[test]
        fn ends_a_claude_in_another_terminal_and_leaves_its_shell() {
            for shell in ["cmd.exe", "powershell.exe"] {
                let setup = setup();
                setup.folder("shop");
                let (session, other) = (setup.open(shell, &[]), setup.open(shell, &[]));
                let claude = setup.run_claude(&session, "claude");
                assert!(!end_session(
                    &setup.base.join("config").into(),
                    A,
                    END_PATIENCE
                ));
                assert!(setup.end_from_outside(END_PATIENCE), "{shell}");
                assert_eq!(process_name(claude), None);
                setup.answers(&session, &format!("{shell} of claude"));
                setup.answers(&other, &format!("other {shell}"));
                // It can go on here now.
                fs::remove_file(setup.notes()).unwrap();
                assert_eq!(setup.resume(&other, true), ClaudeResume::Started);
                assert_eq!(setup.noted()[1..3], ["--resume", A]);
                for session in [session, other] {
                    setup.sessions.close(&session.session_id).unwrap();
                }
            }
        }

        #[test]
        fn ends_a_claude_that_a_script_started() {
            let setup = setup();
            let script = "@echo off\r\n\"%~dp0claude.exe\" %*\r\n";
            fs::write(setup.base.join("a bin/from-npm.cmd"), script).unwrap();
            let session = setup.open("cmd.exe", &[]);
            setup.run_claude(&session, "from-npm");
            assert!(setup.end_from_outside(END_PATIENCE));
            assert!(session.is_running());
            setup.sessions.close(&session.session_id).unwrap();
        }

        #[test]
        fn never_forces_a_claude_to_end() {
            let setup = setup();
            let session = setup.open("cmd.exe", &[]);
            let claude = setup.run_claude(&session, "claude --stays");
            assert!(!setup.end_from_outside(Duration::from_secs(3)));
            assert_eq!(fs::read_to_string(setup.notes()).unwrap(), "asked");
            assert!(process_name(claude).is_some());
            setup.sessions.close(&session.session_id).unwrap();
        }

        #[test]
        fn leaves_a_claude_alone_when_another_program_would_end_with_it() {
            let setup = setup();
            let session = setup.open("cmd.exe", &[]);
            let id = &session.session_id;
            let server = "start \"\" /b ping -n 60 127.0.0.1 >nul\r";
            setup.sessions.write(id, server).unwrap();
            wait_for("ping", || (!session.runs_nothing()).then_some(()));
            let claude = setup.run_claude(&session, "claude");
            let started = Instant::now();
            assert!(!setup.end_from_outside(END_PATIENCE));
            assert!(started.elapsed() < END_PATIENCE, "it does not wait for it");
            assert!(process_name(claude).is_some());
            setup.sessions.close(id).unwrap();
        }

        #[test]
        fn leaves_the_claude_of_an_editor_alone() {
            let setup = setup();
            let session = setup.open("cmd.exe", &[]);
            let claude = setup.run_claude(&session, "claude");
            setup.note(claude, "claude-vscode");
            assert!(!setup.end_from_outside(END_PATIENCE));
            assert!(process_name(claude).is_some());
            setup.sessions.close(&session.session_id).unwrap();
        }

        #[test]
        fn says_what_is_missing() {
            let setup = setup();
            let session = setup.open("cmd.exe", &[]);
            assert_eq!(setup.resume(&session, false), ClaudeResume::Missing);
            setup.folder("shop");
            let other = setup.open("cmd.exe", &["/K", "echo x"]);
            assert_eq!(setup.resume(&other, false), ClaudeResume::WrongShell);
            assert!(session.is_running() && other.is_running());
            for session in [session, other] {
                setup.sessions.close(&session.session_id).unwrap();
            }
        }
    }

    /// With real shells of the user in the Linux that `wsl.exe` opens, and a
    /// script in the place of `claude`.
    #[cfg(windows)]
    mod in_wsl {
        use std::fs;
        use std::time::Instant;

        use tempfile::TempDir;

        use super::*;
        use crate::claude::SearchRuns;
        use crate::pty::{OpenSessionRequest, PtyEvent, ResolvedProfile, SessionManager};
        use crate::wsl::{System, Target};

        const A: &str = "0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a01";
        const WHERE: &str = "\x1b[6n";
        const WSL: &str = "wsl.exe";
        /// Writes what Claude writes about itself, or gives an answer.
        const CLAUDE: &str = r#"#!/bin/sh
if [ "$1" = -p ]; then
  cat >/dev/null
  printf '%s' '{"type":"result","structured_output":{"matches":[{"number":1,"why":"it is"}]}}'
  exit
fi
[ "$1" = --resume ] || exit 2
IFS= read -r stat <"/proc/$$/stat"
set -- "$2" ${stat##*) }
pwd >"$CLAUDE_CONFIG_DIR/started-in"
file="$CLAUDE_CONFIG_DIR/sessions/$$.json"
printf '{"sessionId":"%s","kind":"interactive","entrypoint":"cli","status":"idle","procStart":"%s"}' "$1" "${21}" >"$file"
trap 'rm -f "$file"; exit 0' INT TERM HUP
while [ -e "$file" ]; do sleep 0.2; done
"#;

        struct Setup {
            sessions: Arc<SessionManager>,
            system: Arc<System>,
            /// A folder in Linux, as Windows names it.
            base: PathBuf,
            bin: TempDir,
        }

        impl Drop for Setup {
            fn drop(&mut self) {
                self.sessions.close_all();
                let _ = fs::remove_dir_all(&self.base);
            }
        }

        fn setup() -> Setup {
            let system = Target::of(WSL, &[], |_| None).unwrap().system().unwrap();
            let base = format!("/tmp/terminus-{}", uuid::Uuid::new_v4());
            let base = system.to_windows(&base).unwrap();
            for folder in ["config/projects", "config/sessions"] {
                fs::create_dir_all(base.join(folder)).unwrap();
            }
            let bin = tempfile::tempdir().unwrap();
            fs::write(bin.path().join("claude"), CLAUDE).unwrap();
            Setup {
                sessions: Arc::new(SessionManager::new()),
                system,
                base,
                bin,
            }
        }

        fn wait_for<T>(what: &str, mut look: impl FnMut() -> Option<T>) -> T {
            let started = Instant::now();
            loop {
                if let Some(found) = look() {
                    return found;
                }
                assert!(started.elapsed() < Duration::from_secs(40), "no {what}");
                std::thread::sleep(Duration::from_millis(100));
            }
        }

        impl Setup {
            fn env(&self) -> HashMap<String, String> {
                let path = std::env::var("PATH").unwrap_or_default();
                let config = self.system.to_linux(&self.base.join("config"));
                HashMap::from([
                    (
                        "Path".into(),
                        format!("{};{path}", self.bin.path().display()),
                    ),
                    ("CLAUDE_CONFIG_DIR".into(), config.unwrap()),
                    ("WSLENV".into(), "CLAUDE_CONFIG_DIR".into()),
                ])
            }

            fn place(&self) -> Place {
                let place = Place::of(Some(WSL), &[], from(&self.env()));
                place.unwrap().expect("the folder of Claude")
            }

            /// A project with a conversation in it.
            fn folder(&self, name: &str, id: &str) -> PathBuf {
                let folder = self.base.join(name);
                fs::create_dir_all(&folder).unwrap();
                let there = self.system.to_linux(&folder).unwrap();
                let records = there.replace(|letter: char| !letter.is_ascii_alphanumeric(), "-");
                let records = self.base.join("config/projects").join(records);
                fs::create_dir_all(&records).unwrap();
                let line = |kind: &str, text: &str| {
                    json!({
                        "type": kind, "cwd": there, "entrypoint": "cli", "sessionId": id,
                        "timestamp": "2026-12-24T18:00:00.000Z",
                        "message": { "role": kind, "content": text },
                    })
                };
                let title = json!({ "type": "custom-title", "customTitle": "A test" });
                let lines = [
                    line("user", "Say hello"),
                    line("assistant", "Hello."),
                    title,
                ];
                let lines = lines.map(|line| line.to_string()).join("\n");
                fs::write(records.join(format!("{id}.jsonl")), lines + "\n").unwrap();
                folder
            }

            /// A terminal that answers its console as the page does.
            fn open(&self, cwd: &Path) -> Arc<PtySession> {
                let (sender, events) = std::sync::mpsc::channel();
                let sink = Arc::new(move |event: PtyEvent| {
                    let _ = sender.send(event);
                });
                let id = uuid::Uuid::new_v4().to_string();
                let request = OpenSessionRequest {
                    session_id: id.clone(),
                    profile: ResolvedProfile {
                        executable: WSL.into(),
                        args: vec![],
                        env: self.env(),
                        cwd: cwd.to_path_buf(),
                    },
                    cols: 120,
                    rows: 30,
                };
                let (sessions, terminal) = (Arc::downgrade(&self.sessions), id.clone());
                std::thread::spawn(move || {
                    let mut said = String::new();
                    for event in events {
                        let PtyEvent::Output { data, .. } = event else {
                            continue;
                        };
                        let Some(sessions) = sessions.upgrade() else {
                            return;
                        };
                        said.push_str(&data);
                        while let Some(at) = said.find(WHERE) {
                            said.drain(..at + WHERE.len());
                            let _ = sessions.write(&terminal, "\x1b[1;1R");
                        }
                    }
                });
                self.sessions.open(request, sink).unwrap();
                self.sessions.get_session(&id).unwrap()
            }

            fn press(&self, session: &PtySession, keys: &str) {
                self.sessions.write(&session.session_id, keys).unwrap();
            }

            /// The process of the Claude that has come up in a terminal.
            fn claude_in(&self, session: &PtySession, id: &str) -> i32 {
                let place = self.place();
                let claude = wait_for("claude", || {
                    let claude = session.program_in_front()?;
                    let now = session_of_process(&place, claude)?;
                    (now.id == id).then_some(claude)
                });
                wait_for("title", || session.info().foreground_process_title);
                claude
            }
        }

        fn resume_asked(session: &PtySession, id: &str) -> ClaudeResume {
            resume(session, id, false, || Ok(false)).unwrap()
        }

        fn has_no_title(session: &PtySession) -> Option<()> {
            let title = session.info().foreground_process_title;
            title.is_none().then_some(())
        }

        #[test]
        #[ignore = "needs WSL"]
        fn goes_on_with_a_session_at_the_prompt_and_leaves_the_shell_as_it_is() {
            let setup = setup();
            let place = setup.place();
            for name in ["shop", "it's a $(b) ğ"] {
                let folder = setup.folder(name, A);
                let session = setup.open(&setup.base);
                let resumed = resume(&session, A, true, || Ok(false)).unwrap();
                assert_eq!(resumed, ClaudeResume::Started, "{name}");
                setup.claude_in(&session, A);
                let started_in = fs::read_to_string(place.join("started-in")).unwrap();
                let there = setup.system.to_linux(&folder).unwrap();
                assert_eq!(started_in.trim_end(), there);
                assert!(is_running(&place, A));
                let project = ProjectFolders::new(&folder, &[], None);
                assert_eq!(list_sessions(&place, &project).len(), 0, "it is open here");
                let other = setup.open(&folder);
                assert_eq!(resume_asked(&other, A), ClaudeResume::Running);

                setup.press(&session, "\x03");
                wait_for("end of the title", || has_no_title(&session));
                assert!(session.is_running() && !is_running(&place, A));
                assert_eq!(list_sessions(&place, &project).len(), 1);
                // The same shell takes it again, and knows where it is.
                assert_eq!(resume_asked(&session, A), ClaudeResume::Started);
                setup.claude_in(&session, A);
                setup.press(&session, "\x03");
                wait_for("end of the title", || has_no_title(&session));
                assert!(session.is_running());
            }
        }

        #[test]
        #[ignore = "needs WSL"]
        fn a_claude_that_was_halted_leaves_the_terminal_to_the_shell() {
            let setup = setup();
            let folder = setup.folder("shop", A);
            let session = setup.open(&folder);
            let resumed = resume(&session, A, true, || Ok(false)).unwrap();
            assert_eq!(resumed, ClaudeResume::Started);
            let claude = setup.claude_in(&session, A);
            setup.press(&session, "\x1a");
            wait_for("end of the title", || has_no_title(&session));
            assert_ne!(session.program_in_front(), Some(claude));
            assert!(session.is_running());
            // It still has the conversation.
            assert_eq!(resume_asked(&session, A), ClaudeResume::Running);
            setup.press(&session, "fg\r");
            setup.claude_in(&session, A);
        }

        #[test]
        #[ignore = "needs WSL"]
        fn a_claude_in_a_terminal_of_its_own_is_not_that_of_this_one() {
            let setup = setup();
            let place = setup.place();
            let folder = setup.folder("shop", A);
            let session = setup.open(&folder);
            // As tmux and the terminals in an editor do.
            let command = format!(
                "setsid -f script -qc 'claude --resume {A}' /dev/null </dev/null >/dev/null 2>&1"
            );
            assert!(session.run_first(&command).unwrap());
            wait_for("claude", || is_running(&place, A).then_some(()));
            assert!(has_no_title(&session).is_some());
            let project = ProjectFolders::new(&folder, &[], None);
            let found = list_sessions(&place, &project);
            assert!(matches!(&found[..], [found] if found.running), "{found:?}");
            assert_eq!(resume_asked(&session, A), ClaudeResume::Running);
        }

        #[test]
        #[ignore = "needs WSL"]
        fn types_nothing_where_a_program_runs_or_the_user_types() {
            let setup = setup();
            let folder = setup.folder("shop", A);
            let session = setup.open(&folder);
            let is_ready = || matches!(session.wait_for_prompt(false), PromptState::Ready(_));
            wait_for("prompt", || is_ready().then_some(()));
            setup.press(&session, "sleep 9\r");
            std::thread::sleep(Duration::from_secs(1));
            assert_eq!(resume_asked(&session, A), ClaudeResume::Busy);
            assert!(!session.run_if_free("touch no").unwrap());
            wait_for("prompt", || is_ready().then_some(()));
            setup.press(&session, "echo ");
            assert_eq!(resume_asked(&session, A), ClaudeResume::Unfinished);
            assert!(!session.run_if_free("touch no").unwrap());
            assert!(!folder.join("no").exists());
        }

        #[test]
        #[ignore = "needs WSL"]
        fn runs_a_snippet_in_a_new_terminal_and_in_one_that_waits() {
            let setup = setup();
            let folder = setup.folder("shop", A);
            let session = setup.open(&folder);
            assert!(session
                .run_first("mkdir -p 'a b' && cd 'a b' && touch new")
                .unwrap());
            wait_for("file", || folder.join("a b/new").exists().then_some(()));
            let runs = || session.run_if_free("touch again").unwrap().then_some(());
            wait_for("prompt", runs);
            wait_for("file", || folder.join("a b/again").exists().then_some(()));
            // The shell tells where it is, too.
            wait_for("prompt", || {
                let state = session.wait_for_prompt(false);
                matches!(state, PromptState::Ready(_)).then_some(())
            });
            assert_eq!(session.last_dir(), folder.join("a b"));
        }

        #[test]
        #[ignore = "needs WSL"]
        fn finds_the_sessions_of_a_project_however_it_is_named() {
            let setup = setup();
            let folder = setup.folder("a shop", A);
            let place = setup.place();
            let other = folder.to_str().unwrap().replace("wsl.localhost", "wsl$");
            for root in [folder.as_path(), Path::new(&other)] {
                let project = ProjectFolders::new(root, &[], None);
                let project = project.with_home(place.other_home().as_deref());
                let found = list_sessions(&place, &project);
                assert_eq!(found.len(), 1, "{}", root.display());
                assert_eq!(found[0].title.as_deref(), Some("A test"));
                assert_eq!(Path::new(&found[0].cwd), folder);
                assert!(!found[0].running);
            }
        }

        #[test]
        #[ignore = "needs WSL"]
        fn asks_the_claude_there() {
            let setup = setup();
            let folder = setup.folder("shop", A);
            let found = search(
                &SearchRuns::default().begin(1),
                &setup.place(),
                &ProjectFolders::new(&folder, &[], None),
                "shop",
                &HashSet::from([A.to_owned()]),
                "where I said hello",
                &Asker::of(Some(WSL), &[], setup.env()),
            )
            .unwrap();
            assert_eq!(found.matches.len(), 1, "{found:?}");
            assert_eq!(found.matches[0].id, A);
        }

        #[test]
        #[ignore = "needs WSL"]
        fn a_missing_claude_is_told_as_such() {
            let setup = setup();
            let folder = setup.folder("shop", A);
            fs::remove_file(setup.bin.path().join("claude")).unwrap();
            let found = search(
                &SearchRuns::default().begin(1),
                &setup.place(),
                &ProjectFolders::new(&folder, &[], None),
                "shop",
                &HashSet::from([A.to_owned()]),
                "where I said hello",
                &Asker::of(Some(WSL), &[], setup.env()),
            );
            assert_eq!(found, Err(SearchError::NoClaude));
        }
    }
}
