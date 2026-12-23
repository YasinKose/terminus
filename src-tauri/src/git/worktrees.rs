//! Which working tree a terminal is about, and which others its repository has.

use std::fs;
use std::path::{Path, PathBuf};

use git2::Repository;

use super::types::GitWorktree;

/// The working tree that `folder` is in, or the nearest folder above it that is
/// still there.
fn repository_at(folder: &Path) -> Option<Repository> {
    let there = folder.ancestors().find(|folder| folder.is_dir())?;
    let repo = Repository::discover(there).ok()?;
    repo.workdir()?;
    Some(repo)
}

/// All working trees of a repository have this in common.
fn family(repo: &Repository) -> PathBuf {
    real(repo.commondir())
}

/// The same for the working tree at `root`, if there is one.
pub fn family_at(root: &Path) -> Option<PathBuf> {
    Some(family(&Repository::open(root).ok()?))
}

/// The way that a page and the user write it, without a slash at the end.
pub(super) fn root_of(repo: &Repository) -> Option<PathBuf> {
    Some(repo.workdir()?.components().collect())
}

fn real(path: &Path) -> PathBuf {
    path.canonicalize().unwrap_or_else(|_| path.to_owned())
}

/// Some keep their settings in a repository that is all of their home folder.
/// Work somewhere below it is not about that, unless it is the project itself.
fn is_too_wide(repo: &Repository, project: &Path, home: Option<&Path>) -> bool {
    let Some((root, home)) = root_of(repo).zip(home) else {
        return false;
    };
    let root = real(&root);
    real(home).starts_with(&root) && root != real(project)
}

/// A working tree, and what it was found by.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Located {
    pub root: PathBuf,
    /// The terminal is in no repository; this is the one of the project.
    pub is_of_project: bool,
}

/// The working tree that the work is in. `touched` are the folders of the work,
/// the newest first. One of another repository than that of `folder` counts only
/// when `folder` is in none. That of `project` when there is no other.
pub fn locate(
    folder: Option<&Path>,
    touched: &[PathBuf],
    project: &Path,
    home: Option<&Path>,
) -> Option<Located> {
    let repository_at =
        |place: &Path| repository_at(place).filter(|repo| !is_too_wide(repo, project, home));
    let own = folder.and_then(repository_at);
    let family_of_own = own.as_ref().map(family);
    let worked_in = touched
        .iter()
        .filter_map(|place| repository_at(place))
        .find(|repo| {
            family_of_own
                .as_ref()
                .map_or(true, |own| family(repo) == *own)
        });
    let of_terminal = worked_in.or(own);
    let is_of_project = of_terminal.is_none();
    Some(Located {
        root: root_of(&of_terminal.or_else(|| repository_at(project))?)?,
        is_of_project,
    })
}

/// What is in the folders of all working trees of a repository, the first one
/// made comes first, and whether it is that. Those whose folder is gone are left
/// out.
fn opened(repo: &Repository) -> Vec<(Repository, bool)> {
    let main = Repository::open(repo.commondir())
        .ok()
        .filter(|main| !main.is_bare());
    let names = repo.worktrees().ok();
    let others = names
        .iter()
        .flat_map(|names| names.iter())
        .filter_map(|name| repo.find_worktree(name.ok()?).ok())
        .filter_map(|tree| Repository::open(tree.path()).ok());
    main.map(|main| (main, true))
        .into_iter()
        .chain(others.map(|other| (other, false)))
        .collect()
}

/// Every working tree of the repository that `root` is one of, the first one
/// made comes first.
pub fn worktrees(root: &Path) -> Vec<GitWorktree> {
    let Some(repo) = repository_at(root) else {
        return Vec::new();
    };
    let own_family = family(&repo);
    let mut found: Vec<GitWorktree> = opened(&repo)
        .iter()
        // Another repository can have come to where one was.
        .filter(|(tree, _)| family(tree) == own_family)
        .filter_map(|(tree, is_main)| worktree(tree, *is_main))
        .collect();
    found.sort_by(|a, b| (!a.is_main, &a.name).cmp(&(!b.is_main, &b.name)));
    // A submodule keeps its data elsewhere, and is no working tree of that.
    let own = root_of(&repo);
    if let Some(own) = own.filter(|own| found.iter().all(|tree| Path::new(&tree.root) != own)) {
        found.extend(worktree(&repo, false).filter(|tree| Path::new(&tree.root) == own));
    }
    found
}

/// Whether `branch` is checked out in another working tree. Like libgit2 it goes
/// by what is in the folders now, whosever that is.
pub(super) fn is_taken(repo: &Repository, branch: &str) -> bool {
    let own = root_of(repo);
    opened(repo)
        .iter()
        .filter(|(tree, _)| root_of(tree) != own)
        .filter_map(|(tree, _)| checked_out(tree))
        .any(|taken| taken == branch)
}

/// The working tree at `root`, for its name.
pub fn worktree_at(root: &Path) -> Option<GitWorktree> {
    let repo = Repository::open(root).ok()?;
    worktree(&repo, !repo.is_worktree())
}

fn worktree(repo: &Repository, is_main: bool) -> Option<GitWorktree> {
    let root = root_of(repo)?;
    if !root.is_dir() {
        return None;
    }
    Some(GitWorktree {
        name: root.file_name()?.to_string_lossy().into_owned(),
        // No other name leads there.
        root: root.to_str()?.to_owned(),
        branch: checked_out(repo),
        is_main,
    })
}

fn checked_out(repo: &Repository) -> Option<String> {
    branch_of(repo).or_else(|| rebased_branch(repo))
}

/// Also when it has no commit yet. None when no branch is checked out.
pub(super) fn branch_of(repo: &Repository) -> Option<String> {
    let head = repo.find_reference("HEAD").ok()?;
    let name = head.symbolic_target().ok()??;
    Some(name.strip_prefix("refs/heads/")?.to_owned())
}

/// No branch is checked out during a rebase, but the one that it is about is
/// not free either.
fn rebased_branch(repo: &Repository) -> Option<String> {
    ["rebase-merge", "rebase-apply"].iter().find_map(|state| {
        let name = fs::read_to_string(repo.path().join(state).join("head-name")).ok()?;
        Some(name.trim().strip_prefix("refs/heads/")?.to_owned())
    })
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use tempfile::TempDir;

    /// A repository with one commit and a second working tree on `fix`.
    pub(in crate::git) struct Setup {
        _dir: TempDir,
        pub base: PathBuf,
        pub shop: PathBuf,
        pub fix: PathBuf,
    }

    pub(in crate::git) fn setup() -> Setup {
        let dir = tempfile::tempdir().unwrap();
        let base = Repository::init(dir.path().join("probe")).unwrap();
        // As git writes it: without links, and on Windows with its slashes.
        let base: PathBuf = base.workdir().unwrap().parent().unwrap().into();
        let shop = base.join("shop");
        let fix = base.join("trees").join("shop-fix");
        let repo = init(&shop);
        fs::create_dir_all(fix.parent().unwrap()).unwrap();
        let head = repo.head().unwrap().peel_to_commit().unwrap();
        let branch = repo.branch("fix", &head, false).unwrap().into_reference();
        let mut options = git2::WorktreeAddOptions::new();
        options.reference(Some(&branch));
        repo.worktree("shop-fix", &fix, Some(&options)).unwrap();
        Setup {
            _dir: dir,
            base,
            shop,
            fix,
        }
    }

    fn init(path: &Path) -> Repository {
        let mut options = git2::RepositoryInitOptions::new();
        options.initial_head("main").unwrap();
        let repo = Repository::init_opts(path, &options).unwrap();
        fs::create_dir_all(path.join("src")).unwrap();
        fs::write(path.join("src/a.txt"), "one\n").unwrap();
        let sign = git2::Signature::now("Test", "test@example.com").unwrap();
        let tree = {
            let mut index = repo.index().unwrap();
            index.add_path(Path::new("src/a.txt")).unwrap();
            index.write().unwrap();
            index.write_tree().unwrap()
        };
        {
            let tree = repo.find_tree(tree).unwrap();
            repo.commit(Some("HEAD"), &sign, &sign, "init", &tree, &[])
                .unwrap();
        }
        repo
    }

    fn all(places: &[&Path]) -> Vec<PathBuf> {
        places.iter().map(|place| place.to_path_buf()).collect()
    }

    #[test]
    fn follows_the_work_into_another_worktree() {
        let Setup {
            _dir,
            base,
            shop,
            fix,
        } = setup();
        let inside = shop.join("src");
        let found = |folder: Option<&Path>, touched: &[&Path]| {
            let found = locate(folder, &all(touched), &shop, None)?;
            let is_nowhere = folder.map_or(true, |folder| folder == base);
            assert_eq!(found.is_of_project, is_nowhere && touched.is_empty());
            Some(found.root)
        };
        assert_eq!(found(None, &[]), Some(shop.clone()));
        assert_eq!(found(Some(&inside), &[]), Some(shop.clone()));
        assert_eq!(found(Some(&fix), &[]), Some(fix.clone()));
        let new_file = fix.join("src").join("new");
        assert_eq!(found(Some(&inside), &[&new_file, &shop]), Some(fix.clone()));
        // The terminal stands in no repository.
        assert_eq!(found(Some(&base), &[&fix]), Some(fix.clone()));
        assert_eq!(found(Some(&base), &[]), Some(shop.clone()));
    }

    #[test]
    fn is_not_led_away_by_a_file_in_another_repository() {
        let setup = setup();
        let notes = setup.base.join("notes");
        init(&notes);
        let found = |folder: &Path, touched: &[&Path]| {
            locate(Some(folder), &all(touched), &setup.shop, None).map(|found| found.root)
        };
        let (shop, fix) = (&setup.shop, &setup.fix);
        assert_eq!(found(shop, &[&notes, fix]), Some(fix.clone()));
        assert_eq!(found(shop, &[&notes]), Some(shop.clone()));
        assert_eq!(found(&setup.base, &[&notes]), Some(notes.clone()));
    }

    #[test]
    fn leaves_a_repository_alone_that_holds_the_home_folder() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("me");
        let project = home.join("notes");
        init(&home);
        for folder in [&project, &home.join("elsewhere"), &dir.path().join("other")] {
            fs::create_dir_all(folder).unwrap();
        }
        let found = |project: &Path, home: &Path| locate(Some(project), &[], project, Some(home));
        assert_eq!(found(&project, &home), None);
        assert_eq!(found(&project, &home.join("elsewhere")), None);
        assert!(found(&project, &dir.path().join("other")).is_some());
        // The user has opened just that.
        assert!(found(&home, &home).is_some());
    }

    #[test]
    fn says_nothing_without_a_repository() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(locate(None, &[], dir.path(), None), None);
        assert_eq!(worktrees(dir.path()), []);
    }

    #[test]
    fn does_not_take_what_came_to_the_place_of_a_worktree() {
        let setup = setup();
        let family = family_at(&setup.shop);
        assert!(family.is_some());
        assert_eq!(family_at(&setup.fix), family);
        fs::remove_dir_all(&setup.fix).unwrap();
        init(&setup.fix);
        assert_ne!(family_at(&setup.fix), family);
        assert_eq!(worktrees(&setup.shop).len(), 1);
    }

    #[test]
    fn lists_every_worktree_from_any_of_them() {
        let setup = setup();
        let trees = worktrees(&setup.fix);
        assert_eq!(trees, worktrees(&setup.shop));
        let facts: Vec<_> = trees
            .iter()
            .map(|tree| (tree.name.as_str(), tree.branch.as_deref(), tree.is_main))
            .collect();
        assert_eq!(
            facts,
            [
                ("shop", Some("main"), true),
                ("shop-fix", Some("fix"), false)
            ]
        );
        assert_eq!(Path::new(&trees[1].root), setup.fix);

        fs::remove_dir_all(&setup.fix).unwrap();
        assert_eq!(worktrees(&setup.shop).len(), 1);
        assert_eq!(family_at(&setup.fix), None);
        // Claude has removed the worktree in which it worked.
        let left = locate(Some(&setup.shop), &all(&[&setup.fix]), &setup.shop, None);
        assert_eq!(left.unwrap().root, setup.shop);
    }
}
