use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitFileEntry {
    pub path: String,
    pub status: String,
    pub staged: bool,
    pub unstaged: bool,
    pub untracked: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitBranchInfo {
    pub name: String,
    pub is_current: bool,
    pub is_remote: bool,
    /// The other working tree that has it checked out, where alone it can be.
    pub open_in: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitWorktree {
    pub root: String,
    /// Of its folder.
    pub name: String,
    pub branch: Option<String>,
    /// The one that the repository was made with.
    pub is_main: bool,
}

/// What the panel is about.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitPlace {
    /// None when the work is in no repository.
    pub root: Option<String>,
    /// All working trees of the same repository.
    pub worktrees: Vec<GitWorktree>,
    /// Where the work of the terminal is, when another one was asked for.
    pub work: Option<GitWorktree>,
    /// The terminal is in no repository; this is the one of the project.
    pub is_of_project: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStashInfo {
    pub index: usize,
    /// The numbers move with every other one that is made.
    pub id: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStatusSnapshot {
    pub is_repo: bool,
    /// What a commit must be given, so that it is the one that the user sees.
    pub commit_key: String,
    pub branch: Option<String>,
    /// The short name of the commit when no branch is checked out.
    pub detached_at: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub files: Vec<GitFileEntry>,
    pub has_conflicts: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitDiffResult {
    pub path: String,
    pub staged: bool,
    pub patch: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum GitFileSource {
    Worktree,
    Head,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitFileDocument {
    pub path: String,
    pub content: String,
    pub byte_size: usize,
    pub source: GitFileSource,
}
