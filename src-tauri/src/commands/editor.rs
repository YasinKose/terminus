//! The commands of the editor beside the terminals. This is the border to the
//! page: it is untrusted, and names only roots that Rust knows.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Deserialize;
use tauri::{AppHandle, State};

use crate::git::resolve_project_path;
use crate::state::SharedAppState;
use crate::text_files::{self, FolderListing, Known, NewText, TextFile, Written};
use crate::AppError;

use super::files::blocking;
use super::git::GitRoots;

/// Where the editor is.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorPlace {
    pub project_id: String,
    pub root: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorPathInput {
    #[serde(flatten)]
    pub place: EditorPlace,
    pub path: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteInput {
    #[serde(flatten)]
    pub place: EditorPlace,
    pub path: String,
    #[serde(flatten)]
    pub new: NewText,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LookInput {
    #[serde(flatten)]
    pub place: EditorPlace,
    pub files: Vec<Known>,
}

/// A working tree that the page was told of, or the folder of the project.
/// `project` is that folder as the database has it.
fn allowed_root(
    known_git: &GitRoots,
    project: Option<&str>,
    root: &str,
) -> Result<PathBuf, AppError> {
    if let Ok(root) = known_git.known(root) {
        return Ok(root);
    }
    let folder = project.and_then(|path| resolve_project_path(path).ok());
    // A relative one would be seen from where Terminus was started.
    let asked = Some(Path::new(root))
        .filter(|root| root.is_absolute())
        .and_then(|root| root.canonicalize().ok());
    folder
        .filter(|folder| asked.as_ref() == Some(folder))
        .ok_or_else(|| AppError::file_denied(format!("not a folder of the project: {root}")))
}

/// Runs `task` in the root of `place`, if that is allowed.
async fn in_root<T: Send + 'static>(
    app: AppHandle,
    state: State<'_, SharedAppState>,
    place: EditorPlace,
    task: impl FnOnce(&Path) -> Result<T, AppError> + Send + 'static,
) -> Result<T, AppError> {
    let state = Arc::clone(state.inner());
    blocking(move || {
        let project = state.with_repository(&app, |repo| repo.get_project(&place.project_id))?;
        let project = project.as_ref().map(|project| &*project.canonical_path);
        task(&allowed_root(state.git_roots(), project, &place.root)?)
    })
    .await
}

#[tauri::command]
pub async fn editor_list_folder(
    app: AppHandle,
    state: State<'_, SharedAppState>,
    input: EditorPathInput,
) -> Result<FolderListing, AppError> {
    let EditorPathInput { place, path } = input;
    in_root(app, state, place, move |root| {
        text_files::list_folder(root, &path)
    })
    .await
}

#[tauri::command]
pub async fn editor_read_text(
    app: AppHandle,
    state: State<'_, SharedAppState>,
    input: EditorPathInput,
) -> Result<TextFile, AppError> {
    let EditorPathInput { place, path } = input;
    in_root(app, state, place, move |root| {
        text_files::read_text(root, &path)
    })
    .await
}

#[tauri::command]
pub async fn editor_write_text(
    app: AppHandle,
    state: State<'_, SharedAppState>,
    input: WriteInput,
) -> Result<Written, AppError> {
    let WriteInput { place, path, new } = input;
    in_root(app, state, place, move |root| {
        text_files::write_text(root, &path, &new)
    })
    .await
}

/// What is on the disk now of the files that the page knows.
#[tauri::command]
pub async fn editor_look(
    app: AppHandle,
    state: State<'_, SharedAppState>,
    input: LookInput,
) -> Result<Vec<Known>, AppError> {
    let LookInput { place, files } = input;
    in_root(app, state, place, move |root| {
        Ok(text_files::look(root, files))
    })
    .await
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::Path;

    use serde_json::{json, Value};
    use tempfile::tempdir;

    use super::*;
    use crate::git::worktrees;
    use crate::text_files::{
        FolderEntry, FolderListing, Known, LineEnding, ReadOnly, TextFile, Written,
    };

    fn assert_denied(roots: &GitRoots, project: Option<&str>, root: &str) {
        let error = allowed_root(roots, project, root).expect_err(root);
        assert!(matches!(error, AppError::FileDenied(_)), "{root}: {error}");
    }

    #[test]
    fn only_known_roots_are_allowed() {
        let dir = tempdir().unwrap();
        let base = dir.path().canonicalize().unwrap();
        let project = base.join("project");
        fs::create_dir_all(project.join("src")).unwrap();
        let project_text = project.to_str().unwrap();

        let repo = git2::Repository::init(base.join("shop")).unwrap();
        let author = git2::Signature::now("Test", "test@example.com").unwrap();
        let tree = repo.treebuilder(None).unwrap().write().unwrap();
        let tree = repo.find_tree(tree).unwrap();
        repo.commit(Some("HEAD"), &author, &author, "first", &tree, &[])
            .unwrap();
        let fix = base.join("shop-fix");
        repo.worktree("shop-fix", &fix, None).unwrap();

        let roots = GitRoots::default();
        let shop = base.join("shop");
        let (shop_text, fix_text) = (shop.to_str().unwrap(), fix.to_str().unwrap());
        // Not one that the page was never told of.
        assert_denied(&roots, Some(project_text), shop_text);
        roots.learn(&worktrees(&shop));
        for root in [shop_text, fix_text] {
            let allowed = allowed_root(&roots, Some(project_text), root).unwrap();
            assert_eq!(allowed, Path::new(root));
        }
        let allowed = allowed_root(&roots, Some(project_text), project_text).unwrap();
        assert_eq!(allowed, project);

        let below = project.join("src");
        let base_text = base.to_str().unwrap();
        for root in ["/tmp", "", ".", base_text, below.to_str().unwrap()] {
            assert_denied(&roots, Some(project_text), root);
        }
        // An unknown project has no folder.
        assert_denied(&roots, None, project_text);

        fs::remove_dir_all(&fix).unwrap();
        assert_denied(&roots, Some(project_text), fix_text);
        fs::remove_dir_all(&project).unwrap();
        assert_denied(&roots, Some(project_text), project_text);
    }

    fn assert_json(value: impl serde::Serialize, expected: Value) {
        assert_eq!(serde_json::to_value(value).unwrap(), expected);
    }

    /// The other side of the border is `src/lib/tauri/editor.ts`.
    #[test]
    fn the_page_gets_what_it_declares() {
        let file = TextFile {
            path: "a.ts".into(),
            text: "a\n".into(),
            version: Some("v".into()),
            stamp: None,
            line_ending: LineEnding::CrLf,
            has_bom: true,
            byte_size: 3,
            read_only: None,
        };
        let file_json = json!({
            "path": "a.ts", "text": "a\n", "version": "v", "stamp": null,
            "lineEnding": "crLf", "hasBom": true, "byteSize": 3, "readOnly": null
        });
        assert_json(&file, file_json.clone());
        assert_json(LineEnding::Lf, json!("lf"));
        for (reason, name) in [
            (ReadOnly::TooLarge, "tooLarge"),
            (ReadOnly::NotText, "notText"),
            (ReadOnly::MixedLineEndings, "mixedLineEndings"),
            (ReadOnly::NoPermission, "noPermission"),
            (ReadOnly::Deleted, "deleted"),
        ] {
            assert_json(reason, json!(name));
        }
        let saved = Written::Saved {
            version: "v".into(),
            stamp: "s".into(),
        };
        assert_json(
            saved,
            json!({ "kind": "saved", "version": "v", "stamp": "s" }),
        );
        assert_json(
            Written::Changed { file },
            json!({ "kind": "changed", "file": file_json }),
        );
        assert_json(Written::Deleted, json!({ "kind": "deleted" }));
        let known = Known {
            path: "a.ts".into(),
            stamp: Some("s".into()),
            version: None,
        };
        assert_json(
            known,
            json!({ "path": "a.ts", "stamp": "s", "version": null }),
        );
        let listing = FolderListing {
            entries: vec![FolderEntry {
                name: "src".into(),
                is_folder: true,
                is_ignored: false,
                opens: true,
            }],
            is_cut: true,
        };
        assert_json(
            listing,
            json!({
                "entries": [
                    { "name": "src", "isFolder": true, "isIgnored": false, "opens": true }
                ],
                "isCut": true
            }),
        );
    }

    #[test]
    fn what_the_page_sends_is_understood() {
        let input: WriteInput = serde_json::from_value(json!({
            "projectId": "p", "root": "/r", "path": "a.ts", "text": "a",
            "lineEnding": "crLf", "hasBom": true, "version": null
        }))
        .unwrap();
        assert_eq!(input.place.project_id, "p");
        assert_eq!(input.place.root, "/r");
        assert_eq!(input.path, "a.ts");
        assert_eq!(input.new.line_ending, LineEnding::CrLf);
        assert!(input.new.has_bom && input.new.version.is_none());
    }
}
