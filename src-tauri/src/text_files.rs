//! Text files of a project, for the editor beside the terminals. The paths come
//! from the page and the content from the disk; both are untrusted. Nothing
//! outside of the root is touched, and nothing in a `.git` below it.

// Until the commands of the editor use it.
#![allow(dead_code)]

use std::ffi::OsStr;
use std::fs::{self, File, Metadata};
use std::io::{self, ErrorKind, Read};
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

use git2::{ObjectType, Oid};
use serde::{Deserialize, Serialize};

use crate::{git, AppError};

pub const MAX_TEXT_BYTES: u64 = 2 * 1024 * 1024;
const BYTE_ORDER_MARK: &[u8] = b"\xEF\xBB\xBF";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LineEnding {
    Lf,
    CrLf,
}

/// Why a file cannot be changed here.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ReadOnly {
    TooLarge,
    NotText,
    MixedLineEndings,
    NoPermission,
    /// The text is the one of the last commit.
    Deleted,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextFile {
    /// As it was asked for.
    pub path: String,
    /// With "\n" only and without a byte order mark. Empty when it is too large
    /// or not text.
    pub text: String,
    /// None when the bytes were not read, or not from the disk.
    pub version: Option<String>,
    /// None when it is not on the disk.
    pub stamp: Option<String>,
    pub line_ending: LineEnding,
    pub has_bom: bool,
    pub byte_size: u64,
    pub read_only: Option<ReadOnly>,
}

/// What the page knows of a file. Without a stamp it is not on the disk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Known {
    pub path: String,
    pub stamp: Option<String>,
    pub version: Option<String>,
}

impl TextFile {
    fn without_text(path: &str, byte_size: u64, reason: ReadOnly) -> Self {
        Self {
            path: path.into(),
            text: String::new(),
            version: None,
            stamp: None,
            line_ending: LineEnding::Lf,
            has_bom: false,
            byte_size,
            read_only: Some(reason),
        }
    }

    fn from_bytes(path: &str, bytes: &[u8]) -> Self {
        let byte_size = bytes.len() as u64;
        if byte_size > MAX_TEXT_BYTES {
            return Self::without_text(path, byte_size, ReadOnly::TooLarge);
        }
        let after_mark = bytes.strip_prefix(BYTE_ORDER_MARK);
        let text = match std::str::from_utf8(after_mark.unwrap_or(bytes)) {
            Ok(text) if !text.contains('\0') => text,
            _ => return Self::without_text(path, byte_size, ReadOnly::NotText),
        };
        let pairs = text.matches("\r\n").count();
        let is_mixed =
            text.matches('\r').count() != pairs || pairs > 0 && text.matches('\n').count() != pairs;
        Self {
            path: path.into(),
            text: text.replace("\r\n", "\n").replace('\r', "\n"),
            version: None,
            stamp: None,
            line_ending: if pairs > 0 {
                LineEnding::CrLf
            } else {
                LineEnding::Lf
            },
            has_bom: after_mark.is_some(),
            byte_size,
            read_only: is_mixed.then_some(ReadOnly::MixedLineEndings),
        }
    }
}

pub fn read_text(root: &Path, path: &str) -> Result<TextFile, AppError> {
    let file = resolve(root, path)?;
    let failed = |error| AppError::file_op_failed(format!("read {path}: {error}"));
    let metadata = match fs::metadata(&file) {
        Ok(metadata) => metadata,
        Err(error) if is_gone(&error) => return read_deleted(root, path, &file),
        Err(error) => return Err(failed(error)),
    };
    if metadata.is_dir() {
        return Err(AppError::file_op_failed(format!("{path} is a folder")));
    }
    let mut read = if !metadata.is_file() {
        TextFile::without_text(path, metadata.len(), ReadOnly::NotText)
    } else if let Some(bytes) = read_bytes(&file, &metadata).map_err(failed)? {
        TextFile {
            version: Some(version_of(&bytes)?),
            ..TextFile::from_bytes(path, &bytes)
        }
    } else {
        TextFile::without_text(path, metadata.len(), ReadOnly::TooLarge)
    };
    // From before it was read: what is written meanwhile gets another one.
    read.stamp = Some(stamp_of(&metadata));
    if read.read_only.is_none() && File::options().write(true).open(&file).is_err() {
        read.read_only = Some(ReadOnly::NoPermission);
    }
    Ok(read)
}

fn read_deleted(root: &Path, path: &str, file: &Path) -> Result<TextFile, AppError> {
    let missing = || AppError::file_op_failed(format!("file not found: {path}"));
    // Git knows a file by its own path, not by one through a link.
    let root = root.canonicalize().map_err(|_| missing())?;
    let below = file.strip_prefix(&root).map_err(|_| missing())?;
    let bytes = git::read_head(&root, below).map_err(|_| missing())?;
    let mut read = TextFile::from_bytes(path, &bytes);
    if !matches!(read.read_only, Some(ReadOnly::TooLarge | ReadOnly::NotText)) {
        read.read_only = Some(ReadOnly::Deleted);
    }
    Ok(read)
}

/// What is on the disk now. Only files with another stamp are read. A file that
/// cannot be looked at stays as it was known.
pub fn look(root: &Path, files: Vec<Known>) -> Vec<Known> {
    files
        .into_iter()
        .map(|known| look_at(root, &known).unwrap_or(known))
        .collect()
}

/// None when nothing new can be told.
fn look_at(root: &Path, known: &Known) -> Option<Known> {
    let gone = Known {
        path: known.path.clone(),
        stamp: None,
        version: None,
    };
    let file = match resolve(root, &known.path) {
        Ok(file) => file,
        // Its whole working tree can be removed.
        Err(_) if fs::metadata(root).is_err_and(|error| is_gone(&error)) => return Some(gone),
        Err(_) => return None,
    };
    let metadata = match fs::metadata(&file) {
        Ok(metadata) if metadata.is_dir() => return Some(gone),
        Ok(metadata) => metadata,
        Err(error) if is_gone(&error) => return Some(gone),
        Err(_) => return None,
    };
    let stamp = Some(stamp_of(&metadata));
    if stamp == known.stamp {
        return None;
    }
    let bytes = if metadata.is_file() {
        read_bytes(&file, &metadata).ok()?
    } else {
        None
    };
    let version = match bytes {
        Some(bytes) => Some(version_of(&bytes).ok()?),
        None => None,
    };
    Some(Known {
        stamp,
        version,
        ..gone
    })
}

/// None when it is too large.
fn read_bytes(file: &Path, metadata: &Metadata) -> io::Result<Option<Vec<u8>>> {
    if metadata.len() > MAX_TEXT_BYTES {
        return Ok(None);
    }
    read_to_limit(File::open(file)?)
}

/// The file can have grown since its size was asked.
fn read_to_limit(source: impl Read) -> io::Result<Option<Vec<u8>>> {
    let mut bytes = Vec::new();
    source.take(MAX_TEXT_BYTES + 1).read_to_end(&mut bytes)?;
    Ok((bytes.len() as u64 <= MAX_TEXT_BYTES).then_some(bytes))
}

/// The name that Git gives to such a content.
pub(crate) fn version_of(bytes: &[u8]) -> Result<String, AppError> {
    Oid::hash_object(ObjectType::Blob, bytes)
        .map(|id| id.to_string())
        .map_err(|error| AppError::file_op_failed(error.message()))
}

/// Another one means that the file may have changed: its size and its time.
fn stamp_of(metadata: &Metadata) -> String {
    let time = metadata.modified().unwrap_or(UNIX_EPOCH);
    let nanoseconds = match time.duration_since(UNIX_EPOCH) {
        Ok(after) => after.as_nanos() as i128,
        Err(before) => -(before.duration().as_nanos() as i128),
    };
    format!("{}:{nanoseconds}", metadata.len())
}

/// The absolute path without links. The file does not have to exist, but its
/// place must be below the root and in no `.git` there.
pub(crate) fn resolve(root: &Path, path: &str) -> Result<PathBuf, AppError> {
    let denied = || AppError::file_denied(format!("not a file of the project: {path}"));
    let failed = |error| AppError::file_op_failed(format!("find {path}: {error}"));
    let mut below = PathBuf::new();
    for part in Path::new(path).components() {
        match part {
            Component::Normal(name) if is_allowed(name) => below.push(name),
            Component::CurDir => {}
            _ => return Err(denied()),
        }
    }
    if below.as_os_str().is_empty() {
        return Err(denied());
    }
    let root = root.canonicalize().map_err(failed)?;
    let file = without_links(&root.join(below)).map_err(failed)?;
    let below = file.strip_prefix(&root).map_err(|_| denied())?;
    if below.iter().all(is_allowed) {
        Ok(file)
    } else {
        Err(denied())
    }
}

fn is_allowed(name: &OsStr) -> bool {
    // On Windows, `.git::$INDEX_ALLOCATION` is `.git` too, and `C:x` is a drive.
    let is_plain = !cfg!(windows) || !name.to_string_lossy().contains(':');
    is_plain && !name.eq_ignore_ascii_case(".git")
}

/// When there is no such file, where it would be made: links of its folders are
/// followed, and so is a link whose target is missing.
fn without_links(path: &Path) -> io::Result<PathBuf> {
    let error = match path.canonicalize() {
        Err(error) if is_gone(&error) => error,
        done => return done,
    };
    let (Some(folder), Some(name)) = (path.parent(), path.file_name()) else {
        return Err(error);
    };
    match fs::read_link(path) {
        Ok(target) => without_links(&folder.join(target)),
        Err(_) => Ok(without_links(folder)?.join(name)),
    }
}

/// Also when one of its folders is a file now.
fn is_gone(error: &io::Error) -> bool {
    #[cfg(unix)]
    if error.raw_os_error() == Some(libc::ENOTDIR) {
        return true;
    }
    error.kind() == ErrorKind::NotFound
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::{tempdir, TempDir};

    const LIMIT: usize = MAX_TEXT_BYTES as usize;

    fn folder_with(name: &str, bytes: &[u8]) -> TempDir {
        let dir = tempdir().unwrap();
        fs::write(dir.path().join(name), bytes).unwrap();
        dir
    }

    fn read(bytes: &[u8]) -> TextFile {
        let dir = folder_with("a.txt", bytes);
        read_text(dir.path(), "a.txt").unwrap()
    }

    /// A repository in which the file is committed and then deleted.
    fn repository_without(name: &str, bytes: &[u8]) -> TempDir {
        let dir = folder_with(name, bytes);
        let repo = git2::Repository::init(dir.path()).unwrap();
        // As it is, also where Git would change the line endings.
        repo.config()
            .unwrap()
            .set_bool("core.autocrlf", false)
            .unwrap();
        let mut index = repo.index().unwrap();
        index.add_path(Path::new(name)).unwrap();
        index.write().unwrap();
        let tree = repo.find_tree(index.write_tree().unwrap()).unwrap();
        let author = git2::Signature::now("Test", "test@example.com").unwrap();
        repo.commit(Some("HEAD"), &author, &author, "first", &tree, &[])
            .unwrap();
        fs::remove_file(dir.path().join(name)).unwrap();
        dir
    }

    fn known(root: &Path, path: &str) -> Known {
        let file = read_text(root, path).unwrap();
        Known {
            path: file.path,
            stamp: file.stamp,
            version: file.version,
        }
    }

    fn look_at_one(root: &Path, known: &Known) -> Known {
        let mut seen = look(root, vec![known.clone()]);
        assert_eq!(seen.len(), 1);
        seen.remove(0)
    }

    fn gone(path: &str) -> Known {
        Known {
            path: path.into(),
            stamp: None,
            version: None,
        }
    }

    fn assert_denied(root: &Path, path: &str) {
        let error = resolve(root, path).expect_err(path);
        assert!(matches!(error, AppError::FileDenied(_)), "{path}: {error}");
        let error = read_text(root, path).expect_err(path);
        assert!(matches!(error, AppError::FileDenied(_)), "{path}: {error}");
    }

    fn assert_failed(root: &Path, path: &str) {
        let error = read_text(root, path).expect_err(path);
        assert!(
            matches!(error, AppError::FileOpFailed(_)),
            "{path}: {error}"
        );
    }

    #[test]
    fn reads_text_with_its_line_ending_and_mark() {
        let bytes = b"\xEF\xBB\xBFa\r\nb\r\n";
        let file = read(bytes);
        assert_eq!(file.path, "a.txt");
        assert_eq!(file.text, "a\nb\n");
        assert_eq!(file.line_ending, LineEnding::CrLf);
        assert!(file.has_bom);
        assert_eq!(file.byte_size, 9);
        assert_eq!(file.read_only, None);
        assert_eq!(file.version, Some(version_of(bytes).unwrap()));
        assert!(file.stamp.unwrap().starts_with("9:"));

        let file = read(b"a\nb");
        assert_eq!(file.text, "a\nb");
        assert_eq!(file.line_ending, LineEnding::Lf);
        assert!(!file.has_bom);
        assert_eq!(file.read_only, None);
    }

    #[test]
    fn mixed_line_endings_are_read_only() {
        for (bytes, text) in [
            (&b"a\r\nb\n"[..], "a\nb\n"),
            (b"a\rb", "a\nb"),
            (b"a\r\r\nb", "a\n\nb"),
        ] {
            let file = read(bytes);
            assert_eq!(file.read_only, Some(ReadOnly::MixedLineEndings));
            assert_eq!(file.text, text);
        }
    }

    #[test]
    fn a_file_without_a_line_break_is_lf() {
        let file = read(b"a");
        assert_eq!(file.line_ending, LineEnding::Lf);
        assert_eq!(file.text, "a");
        assert_eq!(file.read_only, None);
        assert_eq!(read(b"").read_only, None);
    }

    #[test]
    fn binary_and_other_encodings_are_not_text() {
        for bytes in [&b"a\0b"[..], b"\xff\xfe"] {
            let file = read(bytes);
            assert_eq!(file.read_only, Some(ReadOnly::NotText));
            assert_eq!(file.text, "");
            assert_eq!(file.byte_size, bytes.len() as u64);
        }
    }

    #[test]
    fn more_than_two_mib_is_too_large() {
        let file = read(&vec![b'a'; LIMIT + 1]);
        assert_eq!(file.read_only, Some(ReadOnly::TooLarge));
        assert_eq!(file.text, "");
        assert_eq!(file.byte_size, MAX_TEXT_BYTES + 1);

        let file = read(&vec![b'a'; LIMIT]);
        assert_eq!(file.read_only, None);
        assert_eq!(file.text.len(), LIMIT);
    }

    #[test]
    fn a_file_that_grows_meanwhile_is_not_read_to_its_end() {
        assert_eq!(read_to_limit(io::repeat(b'a')).unwrap(), None);
    }

    #[cfg(unix)]
    #[test]
    fn a_file_that_cannot_be_written_is_read_only() {
        use std::os::unix::fs::PermissionsExt;
        let dir = folder_with("a.txt", b"a\n");
        let file = dir.path().join("a.txt");
        fs::set_permissions(&file, fs::Permissions::from_mode(0o444)).unwrap();
        let read = read_text(dir.path(), "a.txt").unwrap();
        assert_eq!(read.read_only, Some(ReadOnly::NoPermission));
        assert_eq!(read.text, "a\n");
    }

    #[test]
    fn a_deleted_file_comes_from_head() {
        let dir = repository_without("a.txt", b"a\r\nb\r\n");
        let file = read_text(dir.path(), "a.txt").unwrap();
        assert_eq!(file.read_only, Some(ReadOnly::Deleted));
        assert_eq!(file.text, "a\nb\n");
        assert_eq!(file.line_ending, LineEnding::CrLf);
        assert_eq!(file.byte_size, 6);
        assert_eq!((file.version, file.stamp), (None, None));
        assert_failed(dir.path(), "never.txt");

        #[cfg(unix)]
        {
            // Git has it only under its own path.
            std::os::unix::fs::symlink(".", dir.path().join("here")).unwrap();
            let file = read_text(dir.path(), "here/a.txt").unwrap();
            assert_eq!(file.path, "here/a.txt");
            assert_eq!(file.read_only, Some(ReadOnly::Deleted));
        }
    }

    #[test]
    fn a_deleted_file_obeys_the_same_limits() {
        let too_large = vec![b'a'; LIMIT + 1];
        for (bytes, reason) in [
            (&b"a\0b"[..], ReadOnly::NotText),
            (&too_large, ReadOnly::TooLarge),
        ] {
            let dir = repository_without("a", bytes);
            let file = read_text(dir.path(), "a").unwrap();
            assert_eq!(file.read_only, Some(reason));
            assert_eq!(file.text, "");
            assert_eq!(file.byte_size, bytes.len() as u64);
        }
    }

    #[test]
    fn a_folder_and_a_missing_file_are_errors() {
        let dir = tempdir().unwrap();
        fs::create_dir(dir.path().join("src")).unwrap();
        assert_failed(dir.path(), "src");
        assert_failed(dir.path(), "a.txt");
        assert_failed(&dir.path().join("gone"), "a.txt");
    }

    #[test]
    fn paths_outside_are_denied() {
        let dir = folder_with("x", b"secret");
        let root = dir.path().join("project");
        fs::create_dir(&root).unwrap();
        for path in ["../x", "a/../../x", "/etc/hosts", "", ".", "./"] {
            assert_denied(&root, path);
        }
        #[cfg(windows)]
        for path in [r"C:\x", "C:x", r"\\server\share\x", "a/C:x"] {
            assert_denied(&root, path);
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            symlink("../x", root.join("file")).unwrap();
            symlink("..", root.join("folder")).unwrap();
            symlink("../missing", root.join("nowhere")).unwrap();
            for path in ["file", "folder/x", "folder/missing", "nowhere"] {
                assert_denied(&root, path);
            }
        }
    }

    #[test]
    fn nothing_in_git_is_read() {
        let dir = tempdir().unwrap();
        git2::Repository::init(dir.path()).unwrap();
        for path in [
            ".git/config",
            ".GIT/config",
            "./.git/config",
            ".git",
            "sub/.git/config",
            ".git/missing",
        ] {
            assert_denied(dir.path(), path);
        }
        #[cfg(windows)]
        assert_denied(dir.path(), ".git::$INDEX_ALLOCATION/config");
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            symlink(".git/config", dir.path().join("file")).unwrap();
            symlink(".git", dir.path().join("folder")).unwrap();
            symlink(".git/missing", dir.path().join("nowhere")).unwrap();
            for path in ["file", "folder/config", "folder/missing", "nowhere"] {
                assert_denied(dir.path(), path);
            }
        }
        // Only what begins like it.
        fs::write(dir.path().join(".gitignore"), "a\n").unwrap();
        assert_eq!(read_text(dir.path(), ".gitignore").unwrap().text, "a\n");
    }

    #[test]
    fn a_root_below_a_git_folder_can_be_read() {
        let dir = tempdir().unwrap();
        let root = dir.path().join(".git").join("tree");
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("a.txt"), "a").unwrap();
        assert_eq!(read_text(&root, "a.txt").unwrap().text, "a");
    }

    #[test]
    fn a_file_that_does_not_exist_yet_has_a_place() {
        let dir = tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        fs::create_dir(root.join("src")).unwrap();
        let place = resolve(dir.path(), "./src/new/a.txt").unwrap();
        assert_eq!(place, root.join("src").join("new").join("a.txt"));
    }

    #[cfg(unix)]
    #[test]
    fn a_link_leads_to_its_target() {
        use std::os::unix::fs::symlink;
        let dir = folder_with("a.txt", b"a");
        let root = dir.path().canonicalize().unwrap();
        fs::create_dir(root.join("src")).unwrap();
        symlink("../a.txt", root.join("src/link")).unwrap();
        symlink("../b.txt", root.join("src/nowhere")).unwrap();
        assert_eq!(resolve(&root, "src/link").unwrap(), root.join("a.txt"));
        assert_eq!(resolve(&root, "src/nowhere").unwrap(), root.join("b.txt"));
        assert_eq!(read_text(&root, "src/link").unwrap().path, "src/link");
    }

    #[cfg(unix)]
    #[test]
    fn spaces_belong_to_the_name() {
        let dir = folder_with("a.txt", b"without");
        fs::write(dir.path().join(" a.txt "), "with").unwrap();
        assert_eq!(read_text(dir.path(), " a.txt ").unwrap().text, "with");
        assert_failed(dir.path(), "a.txt ");
    }

    #[cfg(unix)]
    #[test]
    fn a_named_pipe_is_not_read() {
        let dir = tempdir().unwrap();
        let pipe = dir.path().join("pipe");
        let made = std::process::Command::new("mkfifo").arg(&pipe).status();
        assert!(made.unwrap().success());
        // Opening it would wait for ever.
        let (done, result) = std::sync::mpsc::channel();
        let root = dir.path().to_path_buf();
        std::thread::spawn(move || {
            let file = read_text(&root, "pipe").unwrap();
            let seen = look(&root, vec![gone("pipe")]);
            done.send((file, seen)).unwrap();
        });
        let wait = std::time::Duration::from_secs(10);
        let (file, seen) = result.recv_timeout(wait).expect("waits for the pipe");
        assert_eq!(file.read_only, Some(ReadOnly::NotText));
        assert_eq!(file.text, "");
        assert_eq!(file.version, None);
        assert!(file.stamp.is_some());
        assert_eq!(seen[0].stamp, file.stamp);
        assert_eq!(seen[0].version, None);
    }

    #[test]
    fn look_reads_only_what_has_another_stamp() {
        let dir = folder_with("a.txt", b"one");
        let before = Known {
            version: Some("as it was".into()),
            ..known(dir.path(), "a.txt")
        };
        let file = dir.path().join("a.txt");
        let then = fs::metadata(&file).unwrap().modified().unwrap();
        fs::write(&file, "two").unwrap();
        let written = File::options().write(true).open(&file).unwrap();
        written.set_modified(then).unwrap();
        assert_eq!(look_at_one(dir.path(), &before), before);
    }

    #[test]
    fn look_tells_a_change_and_a_removal() {
        let dir = folder_with("a.txt", b"one");
        let before = known(dir.path(), "a.txt");
        fs::write(dir.path().join("a.txt"), "three").unwrap();
        let changed = look_at_one(dir.path(), &before);
        assert_eq!(changed.path, "a.txt");
        assert_eq!(changed.version, Some(version_of(b"three").unwrap()));
        assert_eq!(changed, known(dir.path(), "a.txt"));

        fs::remove_file(dir.path().join("a.txt")).unwrap();
        let removed = look_at_one(dir.path(), &changed);
        assert_eq!(removed, gone("a.txt"));
        assert_eq!(look_at_one(dir.path(), &removed), removed);

        fs::write(dir.path().join("a.txt"), "three").unwrap();
        let back = look_at_one(dir.path(), &removed);
        assert_eq!(back.version, changed.version);
    }

    #[test]
    fn look_tells_that_the_folder_is_gone() {
        let dir = tempdir().unwrap();
        let root = dir.path().join("project");
        fs::create_dir_all(root.join("src")).unwrap();
        fs::write(root.join("src/a.txt"), "a").unwrap();
        let before = known(&root, "src/a.txt");

        fs::remove_dir_all(root.join("src")).unwrap();
        assert_eq!(look_at_one(&root, &before), gone("src/a.txt"));
        // Something else has its name now.
        fs::write(root.join("src"), "a").unwrap();
        assert_eq!(look_at_one(&root, &before), gone("src/a.txt"));
        fs::remove_file(root.join("src")).unwrap();
        fs::create_dir_all(root.join("src/a.txt")).unwrap();
        assert_eq!(look_at_one(&root, &before), gone("src/a.txt"));

        fs::remove_dir_all(&root).unwrap();
        assert_eq!(look_at_one(&root, &before), gone("src/a.txt"));
    }

    #[test]
    fn look_gives_back_what_it_cannot_look_at() {
        let dir = folder_with("b.txt", b"b");
        let as_known = |path: &str| Known {
            path: path.into(),
            stamp: Some("1:1".into()),
            version: Some("as it was".into()),
        };
        // One that is refused does not hide the next one.
        let seen = look(dir.path(), vec![as_known("../a.txt"), as_known("b.txt")]);
        assert_eq!(seen[0], as_known("../a.txt"));
        assert_eq!(seen[1], known(dir.path(), "b.txt"));

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let file = dir.path().join("b.txt");
            fs::set_permissions(&file, fs::Permissions::from_mode(0o000)).unwrap();
            let before = as_known("b.txt");
            assert_eq!(look_at_one(dir.path(), &before), before);
        }
    }

    #[test]
    fn look_does_not_read_what_has_become_too_large() {
        let dir = folder_with("a.txt", b"a");
        let before = known(dir.path(), "a.txt");
        fs::write(dir.path().join("a.txt"), vec![b'a'; LIMIT + 1]).unwrap();
        let seen = look_at_one(dir.path(), &before);
        assert_ne!(seen.stamp, before.stamp);
        assert!(seen.stamp.is_some());
        assert_eq!(seen.version, None);
    }

    #[test]
    fn the_page_gets_camel_case() {
        let json = serde_json::to_value(read(b"a\r\nb\n")).unwrap();
        assert_eq!(json["lineEnding"], "crLf");
        assert_eq!(json["readOnly"], "mixedLineEndings");
        assert_eq!(json["hasBom"], false);
        assert_eq!(json["byteSize"], 5);
    }
}
