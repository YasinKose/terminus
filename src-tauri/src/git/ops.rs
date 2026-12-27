use std::fs;
use std::io::ErrorKind;
use std::path::Path;

use git2::{
    build::CheckoutBuilder, BranchType, DiffOptions, ErrorCode, Index, IndexEntryExtendedFlag,
    ObjectType, Oid, Repository, Signature, StashFlags, Status, StatusOptions, StatusShow,
    Statuses,
};

use super::path::{open_repo_at, safe_rel_path};
use super::types::{
    GitBranchInfo, GitDiffResult, GitFileDocument, GitFileEntry, GitFileSource, GitStashInfo,
    GitStatusSnapshot, GitWorktree,
};
use super::worktrees::{branch_of, is_taken, root_of, worktrees};
use crate::AppError;

const MAX_SOURCE_FILE_BYTES: u64 = 2 * 1024 * 1024;
/// The newest stash. The older ones are only in its log.
const STASH: &str = "refs/stash";

fn map_git(err: git2::Error) -> AppError {
    AppError::git_op_failed(err.message())
}

fn status_label(status: Status) -> String {
    if status.contains(Status::CONFLICTED) {
        return "conflict".into();
    }
    if status.contains(Status::WT_NEW) || status.contains(Status::INDEX_NEW) {
        return "added".into();
    }
    if status.contains(Status::WT_DELETED) || status.contains(Status::INDEX_DELETED) {
        return "deleted".into();
    }
    if status.contains(Status::WT_RENAMED) || status.contains(Status::INDEX_RENAMED) {
        return "renamed".into();
    }
    if status.contains(Status::WT_MODIFIED)
        || status.contains(Status::INDEX_MODIFIED)
        || status.contains(Status::WT_TYPECHANGE)
        || status.contains(Status::INDEX_TYPECHANGE)
    {
        return "modified".into();
    }
    "unknown".into()
}

fn signature(repo: &Repository) -> Result<Signature<'static>, AppError> {
    let config = repo.config().map_err(map_git)?;
    let name = config.get_string("user.name").unwrap_or_default();
    let email = config.get_string("user.email").unwrap_or_default();
    if name.trim().is_empty() || email.trim().is_empty() {
        return Err(AppError::git_op_failed(
            "configure git user.name and user.email before committing or stashing",
        ));
    }
    Signature::now(name.trim(), email.trim()).map_err(map_git)
}

pub fn status(project_root: &Path) -> Result<GitStatusSnapshot, AppError> {
    let repo = match open_repo_at(project_root) {
        Ok(repo) => repo,
        Err(AppError::GitNotRepo(_)) => {
            return Ok(GitStatusSnapshot {
                is_repo: false,
                commit_key: String::new(),
                branch: None,
                detached_at: None,
                upstream: None,
                ahead: 0,
                behind: 0,
                files: Vec::new(),
                has_conflicts: false,
            });
        }
        Err(err) => return Err(err),
    };

    let branch = branch_of(&repo);
    let head = repo.head().ok().filter(|_| branch.is_none());
    let detached_at = head
        .and_then(|head| head.peel_to_commit().ok())
        .and_then(|commit| {
            Some(
                commit
                    .as_object()
                    .short_id()
                    .ok()?
                    .as_str()
                    .ok()?
                    .to_owned(),
            )
        });

    let mut upstream = None;
    let mut ahead = 0u32;
    let mut behind = 0u32;
    if let Ok(local) = repo.find_branch(branch.as_deref().unwrap_or(""), BranchType::Local) {
        if let Ok(up) = local.upstream() {
            upstream = up.name().ok().map(str::to_string);
            if let (Some(local_oid), Some(up_oid)) = (local.get().target(), up.get().target()) {
                if let Ok((a, b)) = repo.graph_ahead_behind(local_oid, up_oid) {
                    ahead = a as u32;
                    behind = b as u32;
                }
            }
        }
    }

    let mut opts = StatusOptions::new();
    opts.include_untracked(true)
        .recurse_untracked_dirs(true)
        .renames_head_to_index(true)
        .renames_index_to_workdir(true)
        // Background reads must not take the index lock from the user's git.
        .update_index(false);

    let statuses = repo.statuses(Some(&mut opts)).map_err(map_git)?;
    let mut files = Vec::new();
    let mut has_conflicts = false;
    let index = repo.index().map_err(map_git)?;

    for entry in statuses.iter() {
        let path = entry.path().unwrap_or("").replace('\\', "/");
        if path.is_empty() {
            continue;
        }
        let status = entry.status();
        // Another repository or worktree in here has a panel of its own.
        let is_nested = path.ends_with('/') && status.contains(Status::WT_NEW);
        if is_nested || (status == Status::WT_DELETED && is_left_out(&index, Path::new(&path))) {
            continue;
        }
        if status.contains(Status::CONFLICTED) {
            has_conflicts = true;
        }
        let staged = status.intersects(
            Status::INDEX_NEW
                | Status::INDEX_MODIFIED
                | Status::INDEX_DELETED
                | Status::INDEX_RENAMED
                | Status::INDEX_TYPECHANGE,
        );
        let untracked = status.contains(Status::WT_NEW);
        let unstaged = untracked
            || status.intersects(
                Status::WT_MODIFIED
                    | Status::WT_DELETED
                    | Status::WT_RENAMED
                    | Status::WT_TYPECHANGE
                    | Status::CONFLICTED,
            );

        files.push(GitFileEntry {
            path,
            status: status_label(status),
            staged,
            unstaged,
            untracked,
        });
    }

    files.sort_by(|a, b| a.path.cmp(&b.path));

    Ok(GitStatusSnapshot {
        is_repo: true,
        commit_key: commit_key(branch_of(&repo).as_deref(), head_id(&repo), &statuses)?,
        branch,
        detached_at,
        upstream,
        ahead,
        behind,
        files,
        has_conflicts,
    })
}

/// Another one as soon as a commit would be: on another branch, after another
/// commit, or of other content.
fn commit_key(
    branch: Option<&str>,
    head: Option<Oid>,
    statuses: &Statuses<'_>,
) -> Result<String, AppError> {
    let mut staged: Vec<Vec<u8>> = statuses
        .iter()
        .filter_map(|entry| entry.head_to_index())
        .map(|change| {
            let mut facts = Vec::new();
            for file in [change.old_file(), change.new_file()] {
                facts.extend(format!("{} {:?} ", file.id(), file.mode()).into_bytes());
                facts.extend(file.path_bytes().unwrap_or_default());
                facts.push(0);
            }
            facts
        })
        .collect();
    // Their order depends on what else has changed, staged or not.
    staged.sort();
    let mut facts = format!("{branch:?} {head:?}\n").into_bytes();
    facts.extend(staged.concat());
    let key = Oid::hash_object(ObjectType::Blob, &facts).map_err(map_git)?;
    Ok(key.to_string())
}

fn head_id(repo: &Repository) -> Option<Oid> {
    repo.head().ok()?.target()
}

/// Whether a sparse working tree does not have a file on purpose. libgit2 takes
/// it for deleted.
fn is_left_out(index: &Index, path: &Path) -> bool {
    left_out_flag(index, path) != 0
}

fn left_out_flag(index: &Index, path: &Path) -> u16 {
    let flags = index
        .get_path(path, 0)
        .map_or(0, |file| file.flags_extended);
    flags & IndexEntryExtendedFlag::SKIP_WORKTREE.bits()
}

pub fn diff_file(
    project_root: &Path,
    pathspec: &str,
    staged: bool,
) -> Result<GitDiffResult, AppError> {
    let repo = open_repo_at(project_root)?;
    let rel = safe_rel_path(project_root, pathspec)?;
    let rel_str = rel.to_string_lossy().replace('\\', "/");

    let mut opts = DiffOptions::new();
    opts.pathspec(&rel_str)
        .map_err(map_git)?
        .disable_pathspec_match(true);
    opts.context_lines(3).update_index(false);
    if !staged {
        opts.show_untracked_content(true)
            .recurse_untracked_dirs(true);
    }

    let diff = if staged {
        let head_tree = repo.head().ok().and_then(|h| h.peel_to_tree().ok());
        repo.diff_tree_to_index(head_tree.as_ref(), None, Some(&mut opts))
            .map_err(map_git)?
    } else {
        repo.diff_index_to_workdir(None, Some(&mut opts))
            .map_err(map_git)?
    };

    let mut patch = String::new();
    diff.print(git2::DiffFormat::Patch, |_delta, _hunk, line| {
        let origin = line.origin();
        if matches!(origin, '+' | '-' | ' ' | '\\') {
            patch.push(origin);
        }
        patch.push_str(std::str::from_utf8(line.content()).unwrap_or(""));
        true
    })
    .map_err(map_git)?;

    Ok(GitDiffResult {
        path: rel_str,
        staged,
        patch,
    })
}

fn decode_source(
    path: &str,
    bytes: Vec<u8>,
    source: GitFileSource,
) -> Result<GitFileDocument, AppError> {
    if bytes.len() as u64 > MAX_SOURCE_FILE_BYTES {
        return Err(AppError::git_op_failed(format!(
            "source file exceeds the 2 MiB preview limit: {path}"
        )));
    }
    if bytes.contains(&0) {
        return Err(AppError::git_op_failed(format!(
            "source preview requires a UTF-8 text file: {path}"
        )));
    }
    let byte_size = bytes.len();
    let content = String::from_utf8(bytes).map_err(|_| {
        AppError::git_op_failed(format!("source preview requires a UTF-8 text file: {path}"))
    })?;
    Ok(GitFileDocument {
        path: path.to_string(),
        content,
        byte_size,
        source,
    })
}

pub fn read_file(project_root: &Path, pathspec: &str) -> Result<GitFileDocument, AppError> {
    open_repo_at(project_root)?;
    let rel = safe_rel_path(project_root, pathspec)?;
    let rel_str = rel.to_string_lossy().replace('\\', "/");
    let absolute = project_root.join(&rel);

    match fs::metadata(&absolute) {
        Ok(metadata) => {
            if !metadata.is_file() {
                return Err(AppError::git_op_failed(format!(
                    "source path is not a file: {rel_str}"
                )));
            }
            if metadata.len() > MAX_SOURCE_FILE_BYTES {
                return Err(AppError::git_op_failed(format!(
                    "source file exceeds the 2 MiB preview limit: {rel_str}"
                )));
            }
            let bytes = fs::read(&absolute).map_err(|error| {
                AppError::git_op_failed(format!("read source file {rel_str}: {error}"))
            })?;
            return decode_source(&rel_str, bytes, GitFileSource::Worktree);
        }
        Err(error) if error.kind() == ErrorKind::NotFound => {}
        Err(error) => {
            return Err(AppError::git_op_failed(format!(
                "inspect source file {rel_str}: {error}"
            )));
        }
    }

    let bytes = read_head(project_root, &rel)?;
    decode_source(&rel_str, bytes, GitFileSource::Head)
}

/// A file as it is in the last commit. The caller has checked the path, which is
/// relative to the root.
pub fn read_head(project_root: &Path, path: &Path) -> Result<Vec<u8>, AppError> {
    let repo = open_repo_at(project_root)?;
    let shown = path.to_string_lossy().replace('\\', "/");
    let missing = |_| AppError::git_op_failed(format!("source file not found: {shown}"));
    let head = repo
        .head()
        .and_then(|reference| reference.peel_to_tree())
        .map_err(missing)?;
    let entry = head.get_path(path).map_err(missing)?;
    let blob = repo
        .find_blob(entry.id())
        .map_err(|_| AppError::git_op_failed(format!("source path is not a file: {shown}")))?;
    Ok(blob.content().to_vec())
}

pub fn stage_paths(project_root: &Path, paths: &[String]) -> Result<(), AppError> {
    let repo = open_repo_at(project_root)?;
    let mut index = repo.index().map_err(map_git)?;
    for path in paths {
        let rel = safe_rel_path(project_root, path)?;
        let abs = project_root.join(&rel);
        if abs.join(".git").exists() && index.get_path(&rel, 0).is_none() {
            return Err(AppError::git_path_denied(format!(
                "{path} is a repository of its own"
            )));
        }
        if abs.exists() {
            index.add_path(&rel).map_err(map_git)?;
        } else if !is_left_out(&index, &rel) {
            index.remove_path(&rel).map_err(map_git)?;
        }
    }
    index.write().map_err(map_git)?;
    Ok(())
}

pub fn unstage_paths(project_root: &Path, paths: &[String]) -> Result<(), AppError> {
    let repo = open_repo_at(project_root)?;
    let head = repo.head().ok();
    let head_tree = head.and_then(|h| h.peel_to_tree().ok());
    let mut index = repo.index().map_err(map_git)?;

    for path in paths {
        let rel = safe_rel_path(project_root, path)?;
        let rel_str = rel.to_string_lossy().to_string();
        match &head_tree {
            Some(tree) => match tree.get_path(&rel) {
                Ok(entry) => {
                    let entry_index = git2::IndexEntry {
                        ctime: git2::IndexTime::new(0, 0),
                        mtime: git2::IndexTime::new(0, 0),
                        dev: 0,
                        ino: 0,
                        mode: entry.filemode() as u32,
                        uid: 0,
                        gid: 0,
                        file_size: 0,
                        id: entry.id(),
                        flags: 0,
                        flags_extended: left_out_flag(&index, &rel),
                        path: rel_str.into_bytes(),
                    };
                    index.add(&entry_index).map_err(map_git)?;
                }
                Err(_) => {
                    let _ = index.remove_path(&rel);
                }
            },
            None => {
                let _ = index.remove_path(&rel);
            }
        }
    }
    index.write().map_err(map_git)?;
    Ok(())
}

/// Commits what is staged, as long as that is what the user has seen: `key` comes
/// with the status. Claude works in the same folder, and can stage more or go to
/// another branch at any moment.
pub fn commit(project_root: &Path, message: &str, key: &str) -> Result<String, AppError> {
    let message = message.trim();
    if message.is_empty() {
        return Err(AppError::git_op_failed("commit message is required"));
    }
    let repo = open_repo_at(project_root)?;
    let mut index = repo.index().map_err(map_git)?;
    let mut staged = StatusOptions::new();
    staged
        .show(StatusShow::Index)
        .renames_head_to_index(true)
        // What is compared is what the commit is made of.
        .no_refresh(true);
    // Read once: what comes in between must not become the parent of this.
    let (branch, head) = (branch_of(&repo), head_id(&repo));
    let statuses = repo.statuses(Some(&mut staged)).map_err(map_git)?;
    if commit_key(branch.as_deref(), head, &statuses)? != key {
        return Err(AppError::GitChanged);
    }
    let tree_oid = index.write_tree().map_err(map_git)?;
    let tree = repo.find_tree(tree_oid).map_err(map_git)?;
    let sig = signature(&repo)?;

    let parent = head
        .map(|id| repo.find_commit(id))
        .transpose()
        .map_err(map_git)?;
    let parents: Vec<&git2::Commit<'_>> = parent.iter().collect();

    // Not onto a branch that is checked out just now. That another commit has
    // come before it, libgit2 finds out itself.
    let onto = branch.map_or("HEAD".to_owned(), |name| format!("refs/heads/{name}"));
    let oid = repo
        .commit(Some(&onto), &sig, &sig, message, &tree, &parents)
        .map_err(|error| match error.code() {
            ErrorCode::Modified => AppError::GitChanged,
            _ => map_git(error),
        })?;

    Ok(oid.to_string())
}

pub fn list_branches(project_root: &Path) -> Result<Vec<GitBranchInfo>, AppError> {
    let repo = open_repo_at(project_root)?;
    let current = branch_of(&repo);
    let own_root = root_of(&repo);
    let elsewhere: Vec<GitWorktree> = worktrees(project_root)
        .into_iter()
        .filter(|tree| own_root.as_deref() != Some(Path::new(&tree.root)))
        .collect();

    let mut out = Vec::new();
    let branches = repo.branches(None).map_err(map_git)?;
    for item in branches {
        let (branch, branch_type) = item.map_err(map_git)?;
        // One unreadable (non-UTF-8) name must not hide the other branches.
        let name = match branch.name() {
            Ok(name) if !name.is_empty() => name.to_string(),
            _ => continue,
        };
        let is_remote = branch_type == BranchType::Remote;
        let is_current = !is_remote && current.as_deref() == Some(name.as_str());
        let open_in = elsewhere
            .iter()
            .find(|tree| !is_remote && tree.branch.as_ref() == Some(&name))
            .map(|tree| tree.root.clone());
        out.push(GitBranchInfo {
            name,
            is_current,
            is_remote,
            open_in,
        });
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(out)
}

pub fn checkout_branch(project_root: &Path, name: &str) -> Result<(), AppError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::git_op_failed("branch name is required"));
    }
    let repo = open_repo_at(project_root)?;
    // Found out only after the files have been changed otherwise.
    if is_taken(&repo, name) {
        return Err(AppError::git_op_failed(format!(
            "branch {name} is checked out in another worktree"
        )));
    }
    let branch = repo.find_branch(name, BranchType::Local).map_err(map_git)?;
    let reference = branch.into_reference();
    let reference_name = reference.name().map_err(map_git)?.to_string();
    let object = reference.peel(ObjectType::Commit).map_err(map_git)?;
    repo.checkout_tree(&object, Some(CheckoutBuilder::new().safe()))
        .map_err(map_git)?;
    repo.set_head(&reference_name).map_err(map_git)?;
    Ok(())
}

pub fn create_branch(project_root: &Path, name: &str, checkout: bool) -> Result<(), AppError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::git_op_failed("branch name is required"));
    }
    let repo = open_repo_at(project_root)?;
    let commit = repo
        .head()
        .map_err(map_git)?
        .peel_to_commit()
        .map_err(map_git)?;
    repo.branch(name, &commit, false).map_err(map_git)?;
    if checkout {
        checkout_branch(project_root, name)?;
    }
    Ok(())
}

pub fn stash_list(project_root: &Path) -> Result<Vec<GitStashInfo>, AppError> {
    let mut repo = open_repo_at(project_root)?;
    let mut out = Vec::new();
    repo.stash_foreach(|index, message, id| {
        out.push(GitStashInfo {
            index,
            id: id.to_string(),
            message: message.to_string(),
        });
        true
    })
    .map_err(map_git)?;
    Ok(out)
}

pub fn stash_push(project_root: &Path, message: Option<&str>) -> Result<(), AppError> {
    let repo = open_repo_at(project_root)?;
    let sig = signature(&repo)?;
    let msg = message.unwrap_or("WIP from Terminus");
    let mut repo = repo;
    // A change right after the last checkout can leave a file with the size and
    // the time that the index knows. libgit2 would stash it without that change
    // and then undo it. Writing the index marks such files to be read.
    repo.index()
        .and_then(|mut index| index.write())
        .map_err(map_git)?;
    repo.stash_save(&sig, msg, Some(StashFlags::INCLUDE_UNTRACKED))
        .map_err(map_git)?;
    Ok(())
}

/// Takes one stash back. All working trees share them, and another one can make
/// or take some at any moment. libgit2 knows them only by their place in the
/// list, so nobody else gets to change that meanwhile.
pub fn stash_pop(project_root: &Path, id: &str) -> Result<(), AppError> {
    let repo = open_repo_at(project_root)?;
    let mut change = repo.transaction().map_err(map_git)?;
    change.lock_ref(STASH).map_err(map_git)?;
    let mut list = repo.reflog(STASH).map_err(map_git)?;
    let place = list
        .iter()
        .position(|stash| stash.id_new().to_string() == id)
        .ok_or_else(|| AppError::git_op_failed("the stash is not there any more"))?;
    open_repo_at(project_root)?
        .stash_apply(place, None)
        .map_err(map_git)?;

    // As libgit2 drops one, which would want the lock for itself.
    list.remove(place, true).map_err(map_git)?;
    let newest = list.get(0).map(|stash| stash.id_new());
    change.set_reflog(STASH, list).map_err(map_git)?;
    match newest {
        None => change.remove(STASH),
        Some(newest) if place == 0 => change.set_target(STASH, newest, None, ""),
        Some(_) => Ok(()),
    }
    .map_err(map_git)?;
    change.commit().map_err(map_git)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;
    use tempfile::tempdir;

    fn init_repo() -> (tempfile::TempDir, PathBuf) {
        let dir = tempdir().expect("tempdir");
        let path = dir.path().to_path_buf();
        let repo = Repository::init(&path).expect("init");
        {
            let mut config = repo.config().expect("config");
            config.set_str("user.name", "Test").expect("name");
            config
                .set_str("user.email", "test@example.com")
                .expect("email");
        }
        let file = path.join("README.md");
        fs::write(&file, "hello\n").expect("write");
        {
            let mut index = repo.index().expect("index");
            index.add_path(Path::new("README.md")).expect("add");
            index.write().expect("write index");
            let oid = index.write_tree().expect("tree");
            let tree = repo.find_tree(oid).expect("find tree");
            let sig = Signature::now("Test", "test@example.com").expect("sig");
            repo.commit(Some("HEAD"), &sig, &sig, "init", &tree, &[])
                .expect("commit");
        }
        (dir, path)
    }

    fn key(path: &Path) -> String {
        status(path).unwrap().commit_key
    }

    #[test]
    fn status_reports_modified_file() {
        let (_dir, path) = init_repo();
        fs::write(path.join("README.md"), "changed\n").expect("write");
        let snap = status(&path).expect("status");
        assert!(snap.is_repo);
        assert_eq!(
            snap.branch.as_deref(),
            Some("master").or(Some("main")).or(snap.branch.as_deref())
        );
        assert!(snap
            .files
            .iter()
            .any(|f| f.path == "README.md" && f.unstaged));
    }

    #[test]
    fn leaves_a_branch_alone_that_is_open_in_another_worktree() {
        let setup = crate::git::worktrees::tests::setup();
        let branches = list_branches(&setup.shop).unwrap();
        let fix = branches.iter().find(|branch| branch.name == "fix").unwrap();
        assert_eq!(fix.open_in.as_deref().map(Path::new), Some(&*setup.fix));
        let main = branches.iter().find(|branch| branch.name == "main");
        assert_eq!(main.unwrap().open_in, None);

        fs::write(setup.fix.join("src/a.txt"), "two\n").unwrap();
        stage_paths(&setup.fix, &["src/a.txt".into()]).unwrap();
        let repo = Repository::open(&setup.fix).unwrap();
        let mut config = repo.config().unwrap();
        config.set_str("user.name", "Test").unwrap();
        config.set_str("user.email", "test@example.com").unwrap();
        commit(&setup.fix, "two", &key(&setup.fix)).unwrap();

        // Neither while it is rebased there, when no branch is checked out.
        let rebase = repo.path().join("rebase-merge");
        fs::create_dir(&rebase).unwrap();
        fs::write(rebase.join("head-name"), "refs/heads/fix\n").unwrap();
        let head = repo.head().unwrap().target().unwrap();
        repo.set_head_detached(head).unwrap();
        let detached = status(&setup.fix).unwrap();
        assert_eq!(detached.branch, None);
        assert!(head.to_string().starts_with(&detached.detached_at.unwrap()));

        assert!(checkout_branch(&setup.shop, "fix").is_err());
        let kept = fs::read_to_string(setup.shop.join("src/a.txt")).unwrap();
        assert_eq!(kept.trim(), "one");
        assert!(status(&setup.shop).unwrap().files.is_empty());
    }

    #[test]
    fn never_takes_another_worktree_for_a_file() {
        let setup = crate::git::worktrees::tests::setup();
        let repo = Repository::open(&setup.shop).unwrap();
        let inside = setup.shop.join(".claude/worktrees");
        fs::create_dir_all(&inside).unwrap();
        repo.worktree("inner", &inside.join("inner"), None).unwrap();
        fs::write(setup.shop.join("new.txt"), "new\n").unwrap();

        let paths: Vec<String> = status(&setup.shop)
            .unwrap()
            .files
            .into_iter()
            .map(|file| file.path)
            .collect();
        assert_eq!(paths, ["new.txt"]);
        let nested = [".claude/worktrees/inner".to_owned()];
        assert!(stage_paths(&setup.shop, &nested).is_err());
    }

    #[test]
    fn does_not_miss_what_a_sparse_worktree_leaves_out() {
        let (_dir, path) = init_repo();
        let repo = Repository::open(&path).unwrap();
        let mut index = repo.index().unwrap();
        let mut entry = index.get_path(Path::new("README.md"), 0).unwrap();
        entry.flags_extended |= IndexEntryExtendedFlag::SKIP_WORKTREE.bits();
        index.add(&entry).unwrap();
        index.write().unwrap();
        fs::remove_file(path.join("README.md")).unwrap();

        assert!(status(&path).unwrap().files.is_empty());
        stage_paths(&path, &["README.md".into()]).unwrap();
        assert!(status(&path).unwrap().files.is_empty());

        // Somebody has staged a change of it all the same.
        let mut index = Repository::open(&path).unwrap().index().unwrap();
        let mut entry = index.get_path(Path::new("README.md"), 0).unwrap();
        entry.id = repo.blob(b"other\n").unwrap();
        index.add(&entry).unwrap();
        index.write().unwrap();
        assert!(status(&path).unwrap().files[0].staged);
        unstage_paths(&path, &["README.md".into()]).unwrap();
        assert!(status(&path).unwrap().files.is_empty());
    }

    #[test]
    fn takes_back_only_the_stash_that_was_shown() {
        let (_dir, path) = init_repo();
        for text in ["one\n", "two\n", "three\n"] {
            fs::write(path.join("README.md"), text).unwrap();
            stash_push(&path, None).unwrap();
        }
        let stashes = stash_list(&path).unwrap();
        assert_eq!(stashes.len(), 3);
        let left = |expected: &[&GitStashInfo]| {
            let ids: Vec<_> = stash_list(&path)
                .unwrap()
                .into_iter()
                .map(|s| s.id)
                .collect();
            let expected: Vec<_> = expected.iter().map(|stash| stash.id.clone()).collect();
            assert_eq!(ids, expected);
        };
        let take = |stash: &GitStashInfo, text: &str| {
            stash_pop(&path, &stash.id).unwrap();
            let now = fs::read_to_string(path.join("README.md")).unwrap();
            assert_eq!(now.trim(), text);
            assert!(stash_pop(&path, &stash.id).is_err());
            let repo = Repository::open(&path).unwrap();
            let mut clean = CheckoutBuilder::new();
            repo.checkout_head(Some(clean.force())).unwrap();
        };
        // One in the middle, the newest and the last.
        take(&stashes[1], "two");
        left(&[&stashes[0], &stashes[2]]);
        take(&stashes[0], "three");
        left(&[&stashes[2]]);
        take(&stashes[2], "one");
        left(&[]);
        stash_push(&path, None).unwrap_err();
        fs::write(path.join("README.md"), "four\n").unwrap();
        stash_push(&path, None).unwrap();
        assert_eq!(stash_list(&path).unwrap().len(), 1);
    }

    #[test]
    fn stashes_a_change_that_only_its_content_shows() {
        let (_dir, path) = init_repo();
        let file = path.join("README.md");
        let repo = Repository::open(&path).unwrap();
        // The time of the last change of its data cannot be set by a test.
        let mut config = repo.config().unwrap();
        config.set_bool("core.trustctime", false).unwrap();
        // As when all of it happens within one step of a coarse clock.
        let then = fs::metadata(&file).unwrap().modified().unwrap();
        fs::write(&file, "three\n").unwrap();
        for changed in [file.clone(), path.join(".git/index")] {
            let changed = fs::File::options().write(true).open(changed).unwrap();
            changed.set_modified(then).unwrap();
        }

        stash_push(&path, None).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap().trim(), "hello");
        let stash = stash_list(&path).unwrap().remove(0);
        stash_pop(&path, &stash.id).unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap().trim(), "three");
    }

    #[test]
    fn keeps_a_stash_that_does_not_fit() {
        let (_dir, path) = init_repo();
        fs::write(path.join("README.md"), "one\n").unwrap();
        stash_push(&path, None).unwrap();
        let stash = stash_list(&path).unwrap().remove(0);
        fs::write(path.join("README.md"), "in the way\n").unwrap();

        assert!(stash_pop(&path, &stash.id).is_err());
        assert_eq!(stash_list(&path).unwrap()[0].id, stash.id);
        let text = fs::read_to_string(path.join("README.md")).unwrap();
        assert_eq!(text.trim(), "in the way");
        // Nor is the list left locked.
        stash_push(&path, None).unwrap();
    }

    #[test]
    fn reading_status_and_diff_leaves_the_index_untouched() {
        let (_dir, path) = init_repo();
        let index = path.join(".git/index");
        // Same content with a new timestamp makes the index entry stale.
        let file = fs::File::options()
            .write(true)
            .open(path.join("README.md"))
            .expect("open");
        file.set_modified(std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000_000))
            .expect("touch");
        let before = fs::read(&index).expect("read index");

        status(&path).expect("status");
        diff_file(&path, "README.md", false).expect("diff");

        assert_eq!(fs::read(&index).expect("read index"), before);
    }

    #[test]
    fn stage_and_commit() {
        let (_dir, path) = init_repo();
        fs::write(path.join("README.md"), "v2\n").expect("write");
        stage_paths(&path, &["README.md".into()]).expect("stage");
        let oid = commit(&path, "update", &key(&path)).expect("commit");
        assert!(!oid.is_empty());
        let snap = status(&path).expect("status");
        assert!(snap.files.is_empty());
    }

    #[test]
    fn commits_only_what_the_user_has_seen() {
        let (_dir, path) = init_repo();
        let write = |text: &str| {
            fs::write(path.join("README.md"), text).unwrap();
            stage_paths(&path, &["README.md".into()]).unwrap();
        };
        let repo = Repository::open(&path).unwrap();
        let head = || repo.head().unwrap().target().unwrap();
        let start = head();
        write("two\n");
        let seen = key(&path);
        fs::write(path.join("notes.txt"), "not staged\n").unwrap();
        assert_eq!(key(&path), seen);
        let refused = |seen: &str| {
            let error = commit(&path, "update", seen).unwrap_err();
            assert!(matches!(error, AppError::GitChanged));
            assert_eq!(head(), start);
        };

        // The same file, with other content.
        write("three\n");
        refused(&seen);
        write("two\n");
        // The same content, on another branch.
        create_branch(&path, "other", true).unwrap();
        refused(&seen);

        // Neither does a change that is not staged move the staged ones.
        for name in ["a.txt", "b.txt"] {
            fs::write(path.join(name), name.repeat(20)).unwrap();
            stage_paths(&path, &[name.into()]).unwrap();
        }
        commit(&path, "two files", &key(&path)).unwrap();
        let start = head();
        for name in ["a.txt", "b.txt"] {
            fs::write(path.join(name), name.repeat(21)).unwrap();
            stage_paths(&path, &[name.into()]).unwrap();
        }
        let seen = key(&path);
        fs::rename(path.join("a.txt"), path.join("z.txt")).unwrap();
        assert_eq!(key(&path), seen);

        commit(&path, "update", &seen).unwrap();
        assert_ne!(head(), start);
        assert_eq!(branch_of(&repo).as_deref(), Some("other"));
        assert_eq!(key(&path), key(&path));
    }

    #[test]
    fn commits_with_and_without_a_branch() {
        let (_dir, path) = init_repo();
        let repo = Repository::open(&path).unwrap();
        repo.set_head_detached(repo.head().unwrap().target().unwrap())
            .unwrap();
        fs::write(path.join("README.md"), "two\n").unwrap();
        stage_paths(&path, &["README.md".into()]).unwrap();
        let made = commit(&path, "loose", &key(&path)).unwrap();
        assert_eq!(repo.head().unwrap().target().unwrap().to_string(), made);
        assert!(repo.head_detached().unwrap());

        // The first one of a repository.
        let dir = tempdir().unwrap();
        let repo = Repository::init(dir.path()).unwrap();
        let mut config = repo.config().unwrap();
        config.set_str("user.name", "Test").unwrap();
        config.set_str("user.email", "test@example.com").unwrap();
        fs::write(dir.path().join("a.txt"), "a\n").unwrap();
        stage_paths(dir.path(), &["a.txt".into()]).unwrap();
        let made = commit(dir.path(), "first", &key(dir.path())).unwrap();
        assert_eq!(repo.head().unwrap().target().unwrap().to_string(), made);
    }

    #[test]
    fn unstage_restores_the_head_version_in_the_index() {
        let (_dir, path) = init_repo();
        fs::write(path.join("README.md"), "v2\n").expect("write");
        stage_paths(&path, &["README.md".into()]).expect("stage");
        assert!(status(&path)
            .expect("staged status")
            .files
            .iter()
            .any(|file| file.path == "README.md" && file.staged));

        unstage_paths(&path, &["README.md".into()]).expect("unstage");

        let file = status(&path)
            .expect("unstaged status")
            .files
            .into_iter()
            .find(|file| file.path == "README.md")
            .expect("README status");
        assert!(!file.staged);
        assert!(file.unstaged);
    }

    #[test]
    fn commit_requires_configured_git_author() {
        let (_dir, path) = init_repo();
        let repo = Repository::open(&path).expect("open");
        let mut config = repo.config().expect("config");
        config.set_str("user.name", "").expect("blank name");
        config.set_str("user.email", "").expect("blank email");
        drop(config);
        fs::write(path.join("README.md"), "v2\n").expect("write");
        stage_paths(&path, &["README.md".into()]).expect("stage");

        let error = commit(&path, "update", &key(&path)).expect_err("author is required");

        assert!(error.to_string().contains("user.name"));
        assert!(error.to_string().contains("user.email"));
    }

    #[test]
    fn non_repo_status_is_soft() {
        let dir = tempdir().expect("tempdir");
        let snap = status(dir.path()).expect("status");
        assert!(!snap.is_repo);
    }

    #[test]
    fn checkout_preserves_dirty_worktree_changes() {
        let (_dir, path) = init_repo();
        create_branch(&path, "feature", false).expect("create branch");
        fs::write(path.join("README.md"), "local work\n").expect("write local change");

        checkout_branch(&path, "feature").expect("checkout");

        assert_eq!(
            fs::read_to_string(path.join("README.md")).expect("read"),
            "local work\n"
        );
    }

    #[test]
    fn checkout_rejects_non_branch_revisions() {
        let (_dir, path) = init_repo();
        let err = checkout_branch(&path, "HEAD").expect_err("HEAD is not a local branch name");
        assert!(matches!(err, AppError::GitOpFailed(_)));
    }

    #[test]
    fn untracked_file_diff_includes_file_content() {
        let (_dir, path) = init_repo();
        fs::write(path.join("notes.txt"), "draft line\n").expect("write");

        let diff = diff_file(&path, "notes.txt", false).expect("diff");

        assert!(diff.patch.contains("draft line"));
    }

    #[test]
    fn file_diff_treats_pathspec_metacharacters_literally() {
        let (_dir, path) = init_repo();
        fs::write(path.join("foo[1].txt"), "bracket file\n").expect("write bracket file");
        fs::write(path.join("foo1.txt"), "plain file\n").expect("write plain file");

        let diff = diff_file(&path, "foo[1].txt", false).expect("diff literal path");

        assert!(diff.patch.contains("bracket file"));
        assert!(!diff.patch.contains("plain file"));
        assert!(!diff.patch.contains("foo1.txt"));
    }

    #[test]
    fn source_file_reads_the_worktree_version() {
        let (_dir, path) = init_repo();
        fs::write(path.join("README.md"), "working copy\n").expect("write");

        let source = read_file(&path, "README.md").expect("read source");

        assert_eq!(source.path, "README.md");
        assert_eq!(source.content, "working copy\n");
        assert_eq!(source.source, GitFileSource::Worktree);
        assert_eq!(source.byte_size, 13);
    }

    #[test]
    fn source_file_falls_back_to_head_for_a_deleted_worktree_file() {
        let (_dir, path) = init_repo();
        fs::remove_file(path.join("README.md")).expect("delete");

        let source = read_file(&path, "README.md").expect("read from head");

        assert_eq!(source.content, "hello\n");
        assert_eq!(source.source, GitFileSource::Head);
    }

    #[test]
    fn source_file_rejects_binary_content_and_path_escape() {
        let (_dir, path) = init_repo();
        fs::write(path.join("binary.dat"), [0, 159, 146, 150]).expect("write binary");

        let binary = read_file(&path, "binary.dat").expect_err("binary rejected");
        assert!(binary.to_string().contains("UTF-8"));

        let escaped = read_file(&path, "../secret.txt").expect_err("escape rejected");
        assert!(matches!(escaped, AppError::GitPathDenied(_)));
    }
}
