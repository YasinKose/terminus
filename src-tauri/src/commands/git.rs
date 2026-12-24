use std::collections::HashMap;
use std::path::{Path, PathBuf};

use parking_lot::Mutex;
use tauri::{AppHandle, State};

use crate::claude::{config_dir, last_work_places, session_of_process, work_places, WorkPlaces};
use crate::git::{
    checkout_branch, commit, create_branch, diff_file, family_at, list_branches, locate, read_file,
    resolve_project_path, stage_paths, stash_list, stash_pop, stash_push, status, unstage_paths,
    worktree_at, worktrees, GitBranchInfo, GitDiffResult, GitFileDocument, GitPlace, GitStashInfo,
    GitStatusSnapshot, GitWorktree,
};
use crate::platform::HOME;
use crate::pty::PtySession;
use crate::state::SharedAppState;
use crate::AppError;

use super::claude::{default_env, from};
use super::pty::validate_cwd_path;

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitRootInput {
    pub root: String,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitPathsInput {
    pub root: String,
    pub paths: Vec<String>,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitDiffInput {
    pub root: String,
    pub path: String,
    pub staged: bool,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitFileInput {
    pub root: String,
    pub path: String,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitInput {
    pub root: String,
    pub message: String,
    /// Of the status that the user sees.
    pub key: String,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitBranchNameInput {
    pub root: String,
    pub name: String,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCreateBranchInput {
    pub root: String,
    pub name: String,
    pub checkout: bool,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStashPushInput {
    pub root: String,
    pub message: Option<String>,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStashPopInput {
    pub root: String,
    pub id: String,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitLocateInput {
    pub project_id: String,
    /// The terminal that the user is in.
    pub session_id: Option<String>,
    /// The Claude Code session that this terminal had last.
    pub claude: Option<String>,
    /// Where the shell of a terminal was that the user has stopped.
    pub folder: Option<String>,
    /// The user wants this one, as long as it is there, wherever they are.
    pub pinned: Option<String>,
}

/// The working trees that the page was told of, and of which repository they
/// were. It names no others.
#[derive(Default)]
pub struct GitRoots(Mutex<HashMap<PathBuf, PathBuf>>);

impl GitRoots {
    fn learn(&self, trees: &[GitWorktree]) {
        let Some(family) = trees
            .first()
            .and_then(|tree| family_at(Path::new(&tree.root)))
        else {
            return;
        };
        let roots = trees.iter().map(|tree| PathBuf::from(&tree.root));
        self.0
            .lock()
            .extend(roots.map(|root| (root, family.clone())));
    }

    /// Not when another repository has come to its place.
    fn known(&self, root: &str) -> Result<PathBuf, AppError> {
        let root = PathBuf::from(root);
        let family = self.0.lock().get(&root).cloned();
        if family.is_some() && family_at(&root) == family {
            Ok(root)
        } else {
            Err(AppError::git_path_denied("unknown working tree"))
        }
    }
}

/// The folder that a terminal is in, and those of the work of its Claude.
/// `claude` is the session that it had last, which can have ended.
fn places_of(session: &PtySession, claude: Option<&str>) -> WorkPlaces {
    let shell = session.last_dir();
    let config = config_dir(|key| session.env(key));
    let running = session
        .program_in_front()
        .and_then(|process_id| session_of_process(config.as_deref()?, process_id));
    let mut places = match (config, running, claude) {
        (Some(config), Some(now), _) => work_places(&config, &now.id),
        (Some(config), None, Some(id)) => last_work_places(&config, id, &shell),
        _ => WorkPlaces::default(),
    };
    places.folder.get_or_insert(shell);
    places
}

/// The same for a terminal that was stopped in `folder`.
fn places_left(config: Option<&Path>, folder: &Path, claude: Option<&str>) -> WorkPlaces {
    let mut places = match (config, claude) {
        (Some(config), Some(id)) => last_work_places(config, id, folder),
        _ => WorkPlaces::default(),
    };
    places.folder.get_or_insert_with(|| folder.to_path_buf());
    places
}

/// Which working tree the panel is about: the one in which the work of a
/// terminal is, or the one that the user has pinned.
#[tauri::command(async)]
pub fn git_locate(
    app: AppHandle,
    state: State<'_, SharedAppState>,
    input: GitLocateInput,
) -> Result<GitPlace, AppError> {
    let project = state.with_repository(&app, |repo| {
        repo.get_project(&input.project_id)?
            .ok_or_else(|| AppError::Message(format!("project not found: {}", input.project_id)))
    })?;
    let project = resolve_project_path(&project.canonical_path)?;
    let home = std::env::var_os(HOME).map(PathBuf::from);
    let pinned = input
        .pinned
        .and_then(|root| state.git_roots().known(&root).ok());
    let session = input
        .session_id
        .and_then(|id| state.sessions().get_session(&id).ok());
    let claude = input.claude.as_deref();
    let folder = input.folder.as_deref().and_then(validate_cwd_path);
    let places = match (session, folder) {
        (Some(session), _) => places_of(&session, claude),
        (None, Some(folder)) => {
            let env = default_env(&app, &state)?;
            let config = config_dir(from(&env));
            places_left(config.as_deref(), Path::new(&folder), claude)
        }
        (None, None) => WorkPlaces::default(),
    };
    let work = locate(
        places.folder.as_deref(),
        &places.touched,
        &project,
        home.as_deref(),
    );
    let shown = pinned.or_else(|| work.as_ref().map(|work| work.root.clone()));
    let Some(shown) = shown else {
        return Ok(GitPlace {
            root: None,
            worktrees: Vec::new(),
            work: None,
            is_of_project: false,
        });
    };
    let worktrees = worktrees(&shown);
    state.git_roots().learn(&worktrees);
    let root = worktrees
        .iter()
        .find(|tree| Path::new(&tree.root) == shown)
        .map(|tree| tree.root.clone());
    let is_of_project = matches!(&work, Some(work) if work.is_of_project && work.root == shown);
    let elsewhere = work.filter(|work| !work.is_of_project && work.root != shown);
    Ok(GitPlace {
        root,
        worktrees,
        work: elsewhere.and_then(|work| worktree_at(&work.root)),
        is_of_project,
    })
}

#[tauri::command(async)]
pub fn git_status(
    state: State<'_, SharedAppState>,
    input: GitRootInput,
) -> Result<GitStatusSnapshot, AppError> {
    let root = state.git_roots().known(&input.root)?;
    status(&root)
}

#[tauri::command(async)]
pub fn git_diff_file(
    state: State<'_, SharedAppState>,
    input: GitDiffInput,
) -> Result<GitDiffResult, AppError> {
    let root = state.git_roots().known(&input.root)?;
    diff_file(&root, &input.path, input.staged)
}

#[tauri::command(async)]
pub fn git_read_file(
    state: State<'_, SharedAppState>,
    input: GitFileInput,
) -> Result<GitFileDocument, AppError> {
    let root = state.git_roots().known(&input.root)?;
    read_file(&root, &input.path)
}

#[tauri::command(async)]
pub fn git_stage(state: State<'_, SharedAppState>, input: GitPathsInput) -> Result<(), AppError> {
    let root = state.git_roots().known(&input.root)?;
    stage_paths(&root, &input.paths)
}

#[tauri::command(async)]
pub fn git_unstage(state: State<'_, SharedAppState>, input: GitPathsInput) -> Result<(), AppError> {
    let root = state.git_roots().known(&input.root)?;
    unstage_paths(&root, &input.paths)
}

#[tauri::command(async)]
pub fn git_commit(
    state: State<'_, SharedAppState>,
    input: GitCommitInput,
) -> Result<String, AppError> {
    let root = state.git_roots().known(&input.root)?;
    commit(&root, &input.message, &input.key)
}

#[tauri::command(async)]
pub fn git_branches(
    state: State<'_, SharedAppState>,
    input: GitRootInput,
) -> Result<Vec<GitBranchInfo>, AppError> {
    let root = state.git_roots().known(&input.root)?;
    list_branches(&root)
}

#[tauri::command(async)]
pub fn git_checkout(
    state: State<'_, SharedAppState>,
    input: GitBranchNameInput,
) -> Result<(), AppError> {
    let root = state.git_roots().known(&input.root)?;
    checkout_branch(&root, &input.name)
}

#[tauri::command(async)]
pub fn git_create_branch(
    state: State<'_, SharedAppState>,
    input: GitCreateBranchInput,
) -> Result<(), AppError> {
    let root = state.git_roots().known(&input.root)?;
    create_branch(&root, &input.name, input.checkout)
}

#[tauri::command(async)]
pub fn git_stash_list(
    state: State<'_, SharedAppState>,
    input: GitRootInput,
) -> Result<Vec<GitStashInfo>, AppError> {
    let root = state.git_roots().known(&input.root)?;
    stash_list(&root)
}

#[tauri::command(async)]
pub fn git_stash_push(
    state: State<'_, SharedAppState>,
    input: GitStashPushInput,
) -> Result<(), AppError> {
    let root = state.git_roots().known(&input.root)?;
    stash_push(&root, input.message.as_deref())
}

#[tauri::command(async)]
pub fn git_stash_pop(
    state: State<'_, SharedAppState>,
    input: GitStashPopInput,
) -> Result<(), AppError> {
    let root = state.git_roots().known(&input.root)?;
    stash_pop(&root, &input.id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stopped_terminal_is_where_it_was() {
        let folder = Path::new("/shop-fix");
        let places = places_left(None, folder, Some("x"));
        assert_eq!(places.folder.as_deref(), Some(folder));
        assert!(places.touched.is_empty());
        let config = tempfile::tempdir().unwrap();
        let places = places_left(Some(config.path()), folder, None);
        assert_eq!(places.folder.as_deref(), Some(folder));
    }

    #[test]
    fn takes_only_the_working_trees_that_it_has_named() {
        let dir = tempfile::tempdir().unwrap();
        let shop = dir.path().join("shop");
        let init = || git2::Repository::init(&shop).unwrap();
        init();
        let root = shop.to_str().unwrap();
        let roots = GitRoots::default();
        assert!(roots.known(root).is_err());
        roots.learn(&[GitWorktree {
            root: root.into(),
            name: "shop".into(),
            branch: None,
            is_main: true,
        }]);
        assert_eq!(roots.known(root).unwrap(), shop);
        assert!(roots.known(&format!("{root}/..")).is_err());
        assert!(roots.known(dir.path().to_str().unwrap()).is_err());

        // It goes away, and a working tree of another repository comes there.
        std::fs::rename(&shop, dir.path().join("away")).unwrap();
        assert!(roots.known(root).is_err());
        let other = git2::Repository::init(dir.path().join("other")).unwrap();
        let sign = git2::Signature::now("Test", "test@example.com").unwrap();
        let tree = other.treebuilder(None).unwrap().write().unwrap();
        let tree = other.find_tree(tree).unwrap();
        other
            .commit(Some("HEAD"), &sign, &sign, "init", &tree, &[])
            .unwrap();
        other.worktree("shop", &shop, None).unwrap();
        assert!(family_at(&shop).is_some());
        assert!(roots.known(root).is_err());
    }
}
