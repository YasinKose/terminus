//! Text files of a project, for the editor beside the terminals. The paths come
//! from the page and the content from the disk; both are untrusted. Nothing
//! outside of the root is touched, and nothing in a `.git` below it.

use std::ffi::{OsStr, OsString};
use std::fs::{self, File, Metadata};
use std::io::{self, ErrorKind, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

use git2::{ObjectType, Oid, Repository};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::{git, AppError};

pub const MAX_TEXT_BYTES: u64 = 2 * 1024 * 1024;
/// More of one folder are not shown.
pub const MAX_ENTRIES: usize = 2_000;
const BYTE_ORDER_MARK: &[u8] = b"\xEF\xBB\xBF";
/// For a file that is written to again whenever it was compared.
const MAX_COMPARISONS: usize = 5;

/// One save after the other: of two that have seen the same version, only the
/// first one may find it there.
static SAVING: Mutex<()> = Mutex::new(());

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

impl Known {
    /// The same file, now that it is not on the disk any more.
    pub fn gone(self) -> Self {
        Self {
            path: self.path,
            stamp: None,
            version: None,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewText {
    pub text: String,
    pub line_ending: LineEnding,
    pub has_bom: bool,
    /// The one that the user has seen, and that may be replaced. None: there
    /// must be no file yet.
    pub version: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Written {
    Saved {
        version: String,
        stamp: String,
    },
    /// Nothing was written: this is there, and not what the user has seen.
    Changed {
        file: TextFile,
    },
    /// Nothing was written: the file that the user has seen is gone.
    Deleted,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderEntry {
    pub name: String,
    /// Also a link to a folder.
    pub is_folder: bool,
    pub is_ignored: bool,
    /// False for a link that leads nowhere it may, and for a name that the page
    /// cannot say.
    pub opens: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderListing {
    /// Folders first, then by name.
    pub entries: Vec<FolderEntry>,
    /// There are more than these.
    pub is_cut: bool,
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
            text: with_plain_breaks(text),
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

    /// The bytes are None when it is too large or not a regular file.
    fn from_disk(
        path: &str,
        file: &Path,
        metadata: &Metadata,
        bytes: Option<&[u8]>,
    ) -> Result<Self, AppError> {
        let mut read = match bytes {
            Some(bytes) => Self {
                version: Some(version_of(bytes)?),
                ..Self::from_bytes(path, bytes)
            },
            None if metadata.is_file() => {
                Self::without_text(path, metadata.len(), ReadOnly::TooLarge)
            }
            None => Self::without_text(path, metadata.len(), ReadOnly::NotText),
        };
        // From before it was read: what is written meanwhile gets another one.
        read.stamp = Some(stamp_of(metadata));
        if read.read_only.is_none() && open_to_write(file).is_err() {
            read.read_only = Some(ReadOnly::NoPermission);
        }
        Ok(read)
    }
}

impl NewText {
    /// As they will lie on the disk.
    fn to_bytes(&self, path: &str) -> Result<Vec<u8>, AppError> {
        let mut text = with_plain_breaks(&self.text);
        if self.line_ending == LineEnding::CrLf {
            text = text.replace('\n', "\r\n");
        }
        let mark = if self.has_bom { BYTE_ORDER_MARK } else { b"" };
        let bytes = [mark, text.as_bytes()].concat();
        // It could not be opened here again.
        if bytes.len() as u64 > MAX_TEXT_BYTES {
            let message = format!("{path} would be larger than 2 MiB");
            return Err(AppError::file_op_failed(message));
        }
        if bytes.contains(&0) {
            let message = format!("{path} would have a NUL character in its text");
            return Err(AppError::file_op_failed(message));
        }
        Ok(bytes)
    }
}

fn with_plain_breaks(text: &str) -> String {
    text.replace("\r\n", "\n").replace('\r', "\n")
}

fn open_to_write(file: &Path) -> io::Result<File> {
    File::options().write(true).open(file)
}

/// One entry before it is known whether it is shown.
struct Found {
    name: OsString,
    is_folder: bool,
    is_link: bool,
}

/// What is in a folder of the project; "" is the root. Nothing named `.git`.
pub fn list_folder(root: &Path, path: &str) -> Result<FolderListing, AppError> {
    let what = if path.is_empty() { "the root" } else { path };
    let failed = |error| AppError::file_op_failed(format!("list {what}: {error}"));
    let root_now = root.canonicalize().map_err(failed)?;
    let folder = if path.is_empty() {
        root_now.clone()
    } else {
        resolve(root, path)?
    };
    let mut found = Vec::new();
    for entry in fs::read_dir(&folder).map_err(failed)? {
        let entry = match entry {
            Ok(entry) => entry,
            Err(error) if is_gone(&error) => continue,
            Err(error) => return Err(failed(error)),
        };
        let name = entry.file_name();
        if !is_allowed(&name) {
            continue;
        }
        let kind = match entry.file_type() {
            Ok(kind) => kind,
            Err(error) if is_gone(&error) => continue,
            Err(error) => return Err(failed(error)),
        };
        let is_folder = if kind.is_symlink() {
            fs::metadata(entry.path()).is_ok_and(|target| target.is_dir())
        } else {
            kind.is_dir()
        };
        found.push(Found {
            name,
            is_folder,
            is_link: kind.is_symlink(),
        });
    }
    found.sort_by_cached_key(|found| {
        let name = found.name.to_string_lossy();
        (!found.is_folder, name.to_lowercase(), name.into_owned())
    });
    let is_cut = found.len() > MAX_ENTRIES;
    found.truncate(MAX_ENTRIES);

    // Git knows the folder by its own path, not by one through a link.
    let repo = Repository::open(&root_now).ok();
    let below = folder.strip_prefix(&root_now).ok();
    let is_ignored = |name: &OsStr| {
        let Some((repo, below)) = repo.as_ref().zip(below) else {
            return false;
        };
        repo.is_path_ignored(below.join(name)).unwrap_or(false)
    };
    // Only a link can lead elsewhere.
    let link_opens = |name: &str| {
        let name = Path::new(path).join(name);
        let target = name.to_str().and_then(|name| resolve(root, name).ok());
        target.is_some_and(|target| fs::metadata(target).is_ok())
    };
    let entries = found
        .into_iter()
        .map(|found| FolderEntry {
            is_ignored: is_ignored(&found.name),
            opens: found
                .name
                .to_str()
                .is_some_and(|name| !found.is_link || link_opens(name)),
            name: found.name.to_string_lossy().into_owned(),
            is_folder: found.is_folder,
        })
        .collect();
    Ok(FolderListing { entries, is_cut })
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
    let bytes = if metadata.is_file() {
        read_bytes(&file, &metadata).map_err(failed)?
    } else {
        None
    };
    TextFile::from_disk(path, &file, &metadata, bytes.as_deref())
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

/// The only place where a file of the project is written. It never leaves half of
/// a file, and replaces only the version that the user has seen. One moment
/// cannot be closed: what another program writes between the last look at the
/// file and the rename is lost.
pub fn write_text(root: &Path, path: &str, new: &NewText) -> Result<Written, AppError> {
    let _saving = SAVING.lock();
    write_text_while(root, path, new, |_| {})
}

/// When the tests let another program do something.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Moment {
    BeforeComparing,
    AfterComparing,
    BeforePlacing,
}

fn write_text_while(
    root: &Path,
    path: &str,
    new: &NewText,
    mut meanwhile: impl FnMut(Moment),
) -> Result<Written, AppError> {
    let seen = new.version.as_deref();
    let folder = format!("in the folder of {path}");
    let file = resolve(root, path)?;
    let bytes = new.to_bytes(path)?;
    let version = version_of(&bytes)?;
    if let Some(other) = compare(path, &file, seen)? {
        return Ok(other);
    }
    if seen.is_some() {
        // The rename asks only whether the folder may be changed.
        open_to_write(&file).map_err(|error| cannot_write(path, error))?;
    } else if let Some(missing) = file.parent() {
        // The root is there: `resolve` has just found it.
        fs::create_dir_all(missing).map_err(|error| cannot_write(&folder, error))?;
    }
    let temporary = write_beside(&file, &bytes, seen.is_some())
        .map_err(|error| cannot_write(&folder, error))?;
    // It stays the same when the file is put in place. Asked only then, it could
    // be the one of what another program wrote right after it.
    let stamp = fs::metadata(&temporary.0)
        .map(|metadata| stamp_of(&metadata))
        .map_err(|error| cannot_write(&folder, error))?;

    meanwhile(Moment::BeforeComparing);
    let after_comparing = || meanwhile(Moment::AfterComparing);
    if let Some(other) = compare_until_still(root, path, &file, seen, after_comparing)? {
        return Ok(other);
    }
    meanwhile(Moment::BeforePlacing);
    // Nothing between the last look at the file and this. Without a version
    // nothing can be lost at all: a hard link is never made over a file.
    let placed = match seen {
        Some(_) => fs::rename(&temporary.0, &file),
        None => fs::hard_link(&temporary.0, &file),
    };
    if let Err(error) = placed {
        return compare(path, &file, seen)?.ok_or_else(|| cannot_write(path, error));
    }
    Ok(Written::Saved { version, stamp })
}

/// Like `compare`, but what is written while the file is read and compared is
/// noticed too: its stamp is another one then, and it is compared again.
fn compare_until_still(
    root: &Path,
    path: &str,
    file: &Path,
    seen: Option<&str>,
    mut after_comparing: impl FnMut(),
) -> Result<Option<Written>, AppError> {
    let stamp_now = || fs::metadata(file).ok().map(|metadata| stamp_of(&metadata));
    for _ in 0..MAX_COMPARISONS {
        let before = stamp_now();
        let file_now = resolve(root, path)?;
        if let Some(other) = compare(path, &file_now, seen)? {
            return Ok(Some(other));
        }
        if file_now != file {
            let message = format!("{path} leads to another file now");
            return Err(AppError::file_op_failed(message));
        }
        after_comparing();
        if stamp_now() == before {
            return Ok(None);
        }
    }
    // As if no version was seen: whatever is there is not replaced.
    Ok(compare(path, file, None)?.or(Some(Written::Deleted)))
}

/// None when the file is still the version that the user has seen, or still
/// missing without one. The bytes decide: two writes can have the same stamp.
fn compare(path: &str, file: &Path, seen: Option<&str>) -> Result<Option<Written>, AppError> {
    let failed = |error| AppError::file_op_failed(format!("read {path}: {error}"));
    let metadata = match fs::metadata(file) {
        Ok(metadata) => metadata,
        Err(error) if is_gone(&error) => return Ok(seen.map(|_| Written::Deleted)),
        Err(error) => return Err(failed(error)),
    };
    if !metadata.is_file() {
        return Err(AppError::file_op_failed(format!("{path} is not a file")));
    }
    let bytes = read_bytes(file, &metadata).map_err(failed)?;
    if let (Some(bytes), Some(seen)) = (&bytes, seen) {
        if version_of(bytes)? == seen {
            // The user could not change such a text.
            return match TextFile::from_bytes(path, bytes).read_only {
                None => Ok(None),
                Some(ReadOnly::MixedLineEndings) => Err(AppError::file_op_failed(format!(
                    "{path} has mixed line endings"
                ))),
                Some(_) => Err(AppError::file_op_failed(format!("{path} is not text"))),
            };
        }
    }
    let file = TextFile::from_disk(path, file, &metadata, bytes.as_deref())?;
    Ok(Some(Written::Changed { file }))
}

fn cannot_write(what: &str, error: io::Error) -> AppError {
    AppError::file_op_failed(match error.kind() {
        ErrorKind::PermissionDenied => format!("no permission to write {what}"),
        _ => format!("write {what}: {error}"),
    })
}

/// Removed on every way out. After a rename it is not there any more.
struct TemporaryFile(PathBuf);

impl Drop for TemporaryFile {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

/// The whole text, in the same folder: only there a rename is one step.
fn write_beside(file: &Path, bytes: &[u8], is_there: bool) -> io::Result<TemporaryFile> {
    // Without the name of the file: together they could be too long.
    let name = format!(".terminus-{}.tmp", Uuid::new_v4());
    let mut options = File::options();
    options.write(true).create_new(true);
    #[cfg(unix)]
    if is_there {
        // Nobody else reads it before it has the permissions of the file.
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    }
    let temporary = TemporaryFile(file.with_file_name(name));
    let mut written = options.open(&temporary.0)?;
    written.write_all(bytes)?;
    written.sync_all()?;
    if is_there {
        match fs::metadata(file) {
            Ok(metadata) => written.set_permissions(metadata.permissions())?,
            // The second comparison tells it.
            Err(error) if is_gone(&error) => {}
            Err(error) => return Err(error),
        }
    }
    Ok(temporary)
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
    let gone = known.clone().gone();
    let file = match resolve(root, &known.path) {
        Ok(file) => file,
        // The whole working tree can be removed right now.
        Err(_) if is_no_folder(root) => return Some(gone),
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

/// Not when that cannot be told, for want of a permission for example.
pub(crate) fn is_no_folder(path: &Path) -> bool {
    match fs::metadata(path) {
        Ok(metadata) => !metadata.is_dir(),
        Err(error) => is_gone(&error),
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

    /// The user has changed the text of the file that was read.
    fn edited(read: &TextFile, text: &str) -> NewText {
        NewText {
            text: text.into(),
            line_ending: read.line_ending,
            has_bom: read.has_bom,
            version: read.version.clone(),
        }
    }

    fn without_version(text: &str) -> NewText {
        NewText {
            text: text.into(),
            line_ending: LineEnding::Lf,
            has_bom: false,
            version: None,
        }
    }

    fn on_disk(root: &Path, path: &str) -> Vec<u8> {
        fs::read(root.join(path)).unwrap()
    }

    fn names_in(folder: &Path) -> Vec<String> {
        let mut names: Vec<_> = fs::read_dir(folder)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().into_string().unwrap())
            .collect();
        names.sort();
        names
    }

    /// What the page knows after it.
    fn saved_as(path: &str, written: Result<Written, AppError>) -> Known {
        let Written::Saved { version, stamp } = written.unwrap() else {
            panic!("{path} is not saved");
        };
        Known {
            path: path.into(),
            stamp: Some(stamp),
            version: Some(version),
        }
    }

    /// Its version and stamp are the ones of what lies on the disk.
    fn assert_saved(root: &Path, path: &str, written: Result<Written, AppError>) {
        assert_eq!(saved_as(path, written), known(root, path));
    }

    /// It comes with the file as it is now.
    fn assert_changed(root: &Path, path: &str, written: Result<Written, AppError>) {
        let file = read_text(root, path).unwrap();
        assert_eq!(written.unwrap(), Written::Changed { file });
    }

    /// Another program does it, the first time that this moment comes.
    fn once_at(when: Moment, act: impl FnOnce()) -> impl FnMut(Moment) {
        let mut act = Some(act);
        move |moment| {
            if moment == when {
                if let Some(act) = act.take() {
                    act();
                }
            }
        }
    }

    fn set_time(file: &Path, seconds: u64) {
        let time = UNIX_EPOCH + std::time::Duration::from_secs(seconds);
        let file = File::options().write(true).open(file).unwrap();
        file.set_modified(time).unwrap();
    }

    fn assert_not_written(written: Result<Written, AppError>, message: &str) {
        let error = written.expect_err(message);
        assert!(matches!(error, AppError::FileOpFailed(_)), "{error:?}");
        assert_eq!(error.to_string(), message);
    }

    #[test]
    fn one_changed_line_changes_only_its_bytes() {
        let dir = folder_with("a.txt", b"\xEF\xBB\xBFa\r\nb\r\n");
        let read = read_text(dir.path(), "a.txt").unwrap();
        let written = write_text(dir.path(), "a.txt", &edited(&read, "a\nc\n"));
        assert_saved(dir.path(), "a.txt", written);
        assert_eq!(on_disk(dir.path(), "a.txt"), b"\xEF\xBB\xBFa\r\nc\r\n");
    }

    #[test]
    fn a_missing_last_newline_stays_missing() {
        let dir = folder_with("a.txt", b"a\nb");
        let read = read_text(dir.path(), "a.txt").unwrap();
        let written = write_text(dir.path(), "a.txt", &edited(&read, "a\nc"));
        assert_saved(dir.path(), "a.txt", written);
        assert_eq!(on_disk(dir.path(), "a.txt"), b"a\nc");
    }

    #[test]
    fn pasted_line_breaks_become_those_of_the_file() {
        for (line_ending, bytes) in [
            (LineEnding::Lf, &b"a\nb\nc\n\n"[..]),
            (LineEnding::CrLf, b"a\r\nb\r\nc\r\n\r\n"),
        ] {
            let dir = tempdir().unwrap();
            let new = NewText {
                line_ending,
                ..without_version("a\r\nb\rc\n\r")
            };
            assert_saved(dir.path(), "a.txt", write_text(dir.path(), "a.txt", &new));
            assert_eq!(on_disk(dir.path(), "a.txt"), bytes);
        }
    }

    #[test]
    fn another_version_is_not_replaced() {
        let dir = folder_with("a.txt", b"one");
        let file = dir.path().join("a.txt");
        let new = edited(&read_text(dir.path(), "a.txt").unwrap(), "mine");
        // Also not when its size and time are the same: only the bytes tell.
        let then = fs::metadata(&file).unwrap().modified().unwrap();
        fs::write(&file, "two").unwrap();
        let other = File::options().write(true).open(&file).unwrap();
        other.set_modified(then).unwrap();

        let written = write_text(dir.path(), "a.txt", &new);
        assert_changed(dir.path(), "a.txt", written);
        assert_eq!(on_disk(dir.path(), "a.txt"), b"two");
    }

    #[test]
    fn what_is_no_text_any_more_is_not_replaced() {
        let too_large = vec![b'a'; LIMIT + 1];
        for (bytes, reason) in [
            (&b"a\0b"[..], ReadOnly::NotText),
            (&too_large, ReadOnly::TooLarge),
        ] {
            let dir = folder_with("a.txt", b"one");
            let new = edited(&read_text(dir.path(), "a.txt").unwrap(), "mine");
            fs::write(dir.path().join("a.txt"), bytes).unwrap();
            for new in [new, without_version("mine")] {
                let written = write_text(dir.path(), "a.txt", &new).unwrap();
                let Written::Changed { file } = written else {
                    panic!("{written:?}");
                };
                assert_eq!(file.read_only, Some(reason));
                assert!(on_disk(dir.path(), "a.txt") == bytes);
            }
        }
    }

    #[test]
    fn a_change_before_the_second_comparison_is_noticed() {
        let dir = folder_with("a.txt", b"one");
        let file = dir.path().join("a.txt");
        let new = edited(&read_text(dir.path(), "a.txt").unwrap(), "mine");
        let change = || fs::write(&file, "two").unwrap();
        let change = once_at(Moment::BeforeComparing, change);
        let written = write_text_while(dir.path(), "a.txt", &new, change);
        assert_changed(dir.path(), "a.txt", written);
        assert_eq!(on_disk(dir.path(), "a.txt"), b"two");

        let new = edited(&read_text(dir.path(), "a.txt").unwrap(), "mine");
        let remove = || fs::remove_file(&file).unwrap();
        let remove = once_at(Moment::BeforeComparing, remove);
        let written = write_text_while(dir.path(), "a.txt", &new, remove);
        assert_eq!(written.unwrap(), Written::Deleted);
        assert_eq!(names_in(dir.path()), [""; 0]);
    }

    #[test]
    fn a_change_after_the_second_comparison_is_noticed() {
        // The first one has the same size, the other one could have the same time.
        for theirs in ["two", "theirs"] {
            let dir = folder_with("a.txt", b"one");
            let file = dir.path().join("a.txt");
            set_time(&file, 1);
            let new = edited(&read_text(dir.path(), "a.txt").unwrap(), "mine");
            let change = || fs::write(&file, theirs).unwrap();
            let change = once_at(Moment::AfterComparing, change);
            let written = write_text_while(dir.path(), "a.txt", &new, change);
            assert_changed(dir.path(), "a.txt", written);
            assert_eq!(on_disk(dir.path(), "a.txt"), theirs.as_bytes());
            assert_eq!(names_in(dir.path()), ["a.txt"]);
        }
    }

    #[test]
    fn another_time_alone_is_no_change() {
        let dir = folder_with("a.txt", b"one");
        let file = dir.path().join("a.txt");
        let new = edited(&read_text(dir.path(), "a.txt").unwrap(), "mine");
        let touch = once_at(Moment::AfterComparing, || set_time(&file, 1));
        let written = write_text_while(dir.path(), "a.txt", &new, touch);
        assert_saved(dir.path(), "a.txt", written);
        assert_eq!(on_disk(dir.path(), "a.txt"), b"mine");
    }

    #[test]
    fn a_file_that_never_rests_is_not_replaced() {
        let dir = folder_with("a.txt", b"one");
        let file = dir.path().join("a.txt");
        let new = edited(&read_text(dir.path(), "a.txt").unwrap(), "mine");
        let mut seconds = 0;
        let touch = |moment| {
            if moment == Moment::AfterComparing {
                seconds += 1;
                assert!(seconds < 100, "it is compared for ever");
                set_time(&file, seconds);
            }
        };
        let written = write_text_while(dir.path(), "a.txt", &new, touch);
        assert_changed(dir.path(), "a.txt", written);
        assert_eq!(on_disk(dir.path(), "a.txt"), b"one");
        assert_eq!(names_in(dir.path()), ["a.txt"]);
    }

    #[test]
    fn only_one_of_many_saves_replaces_a_version() {
        const SAVES: usize = 16;
        let dir = folder_with("a.txt", b"one");
        for round in 0..20 {
            let read = read_text(dir.path(), "a.txt").unwrap();
            let start = std::sync::Barrier::new(SAVES);
            let save = &|number: usize| {
                let new = edited(&read, &format!("{round} {number}"));
                start.wait();
                let written = write_text(dir.path(), "a.txt", &new).unwrap();
                (new.text, written)
            };
            let all: Vec<_> = std::thread::scope(|scope| {
                let started: Vec<_> = (0..SAVES)
                    .map(|number| scope.spawn(move || save(number)))
                    .collect();
                let done = started.into_iter().map(|thread| thread.join().unwrap());
                done.collect()
            });
            let (saved, others): (Vec<_>, Vec<_>) = all
                .into_iter()
                .partition(|(_, written)| matches!(written, Written::Saved { .. }));
            assert_eq!(saved.len(), 1, "{saved:?}");
            assert_eq!(on_disk(dir.path(), "a.txt"), saved[0].0.as_bytes());
            for (_, written) in others {
                assert!(matches!(written, Written::Changed { .. }), "{written:?}");
            }
        }
    }

    #[test]
    fn what_was_read_only_is_not_replaced() {
        for (bytes, message) in [
            (&b"a\0b"[..], "a.txt is not text"),
            (b"\xff\xfe", "a.txt is not text"),
            (b"a\r\nb\n", "a.txt has mixed line endings"),
            (b"a\rb", "a.txt has mixed line endings"),
        ] {
            let dir = folder_with("a.txt", bytes);
            let new = edited(&read_text(dir.path(), "a.txt").unwrap(), "mine");
            assert!(new.version.is_some());
            assert_not_written(write_text(dir.path(), "a.txt", &new), message);
            assert_eq!(on_disk(dir.path(), "a.txt"), bytes);
            assert_eq!(names_in(dir.path()), ["a.txt"]);
        }
    }

    #[test]
    fn look_knows_what_was_saved() {
        let dir = folder_with("a.txt", b"one");
        let changed = edited(&read_text(dir.path(), "a.txt").unwrap(), "mine");
        for (path, new) in [("a.txt", changed), ("b.txt", without_version("mine"))] {
            let saved = saved_as(path, write_text(dir.path(), path, &new));
            assert_eq!(look_at_one(dir.path(), &saved), saved);
        }
    }

    #[test]
    fn look_tells_a_write_right_after_saving() {
        let dir = folder_with("a.txt", b"one");
        let changed = edited(&read_text(dir.path(), "a.txt").unwrap(), "mine");
        for (path, new) in [("a.txt", changed), ("b.txt", without_version("mine"))] {
            // The temporary file becomes the file, so this is what a write
            // between putting it in place and the answer does.
            let write = || {
                let names = names_in(dir.path());
                let temporary = names.iter().find(|name| name.ends_with(".tmp"));
                fs::write(dir.path().join(temporary.unwrap()), "theirs").unwrap();
            };
            let write = once_at(Moment::BeforePlacing, write);
            let written = write_text_while(dir.path(), path, &new, write);
            let saved = saved_as(path, written);
            assert_eq!(saved.version, Some(version_of(b"mine").unwrap()));
            let seen = look_at_one(dir.path(), &saved);
            assert_eq!(seen.version, Some(version_of(b"theirs").unwrap()));
        }
    }

    // On Windows, its path would be longer than many programs can take.
    #[cfg(unix)]
    #[test]
    fn a_long_name_is_no_obstacle() {
        let name = format!("{}.txt", "a".repeat(246));
        let dir = folder_with(&name, b"one");
        let new = edited(&read_text(dir.path(), &name).unwrap(), "mine");
        assert_saved(dir.path(), &name, write_text(dir.path(), &name, &new));
        assert_eq!(on_disk(dir.path(), &name), b"mine");

        fs::remove_file(dir.path().join(&name)).unwrap();
        let written = write_text(dir.path(), &name, &without_version("again"));
        assert_saved(dir.path(), &name, written);
        assert_eq!(on_disk(dir.path(), &name), b"again");
    }

    #[test]
    fn a_file_that_appears_at_the_last_moment_is_not_replaced() {
        let dir = tempdir().unwrap();
        let appear = || fs::write(dir.path().join("a.txt"), "theirs").unwrap();
        let new = without_version("mine");
        let appear = once_at(Moment::BeforePlacing, appear);
        let written = write_text_while(dir.path(), "a.txt", &new, appear);
        assert_changed(dir.path(), "a.txt", written);
        assert_eq!(on_disk(dir.path(), "a.txt"), b"theirs");
        assert_eq!(names_in(dir.path()), ["a.txt"]);
    }

    #[test]
    fn a_removed_file_is_not_made_again() {
        let dir = tempdir().unwrap();
        fs::create_dir(dir.path().join("src")).unwrap();
        fs::write(dir.path().join("src/a.txt"), "a").unwrap();
        let new = edited(&read_text(dir.path(), "src/a.txt").unwrap(), "mine");

        fs::remove_file(dir.path().join("src/a.txt")).unwrap();
        let written = write_text(dir.path(), "src/a.txt", &new).unwrap();
        assert_eq!(written, Written::Deleted);
        assert_eq!(names_in(&dir.path().join("src")), [""; 0]);

        fs::remove_dir(dir.path().join("src")).unwrap();
        let written = write_text(dir.path(), "src/a.txt", &new).unwrap();
        assert_eq!(written, Written::Deleted);
        assert_eq!(names_in(dir.path()), [""; 0]);
    }

    #[test]
    fn without_a_version_it_is_made_again() {
        let dir = tempdir().unwrap();
        let new = without_version("mine");
        let written = write_text(dir.path(), "src/new/a.txt", &new);
        assert_saved(dir.path(), "src/new/a.txt", written);
        assert_eq!(on_disk(dir.path(), "src/new/a.txt"), b"mine");

        fs::write(dir.path().join("src/new/a.txt"), "theirs").unwrap();
        let written = write_text(dir.path(), "src/new/a.txt", &new);
        assert_changed(dir.path(), "src/new/a.txt", written);
        assert_eq!(on_disk(dir.path(), "src/new/a.txt"), b"theirs");
    }

    #[test]
    fn a_removed_root_is_not_made_again() {
        let dir = tempdir().unwrap();
        let root = dir.path().join("project");
        let written = write_text(&root, "src/a.txt", &without_version("mine"));
        assert!(matches!(written, Err(AppError::FileOpFailed(_))));
        assert_eq!(names_in(dir.path()), [""; 0]);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_keeps_being_a_link() {
        use std::os::unix::fs::symlink;
        let dir = folder_with("a.txt", b"one");
        let link = dir.path().join("src/link");
        fs::create_dir(dir.path().join("src")).unwrap();
        symlink("../a.txt", &link).unwrap();
        let new = edited(&read_text(dir.path(), "src/link").unwrap(), "mine");
        let written = write_text(dir.path(), "src/link", &new);
        assert_saved(dir.path(), "src/link", written);
        assert_eq!(on_disk(dir.path(), "a.txt"), b"mine");
        assert_eq!(fs::read_link(&link).unwrap(), Path::new("../a.txt"));

        // Its target is gone.
        fs::remove_file(dir.path().join("a.txt")).unwrap();
        let written = write_text(dir.path(), "src/link", &new).unwrap();
        assert_eq!(written, Written::Deleted);
        let written = write_text(dir.path(), "src/link", &without_version("again"));
        assert_saved(dir.path(), "src/link", written);
        assert_eq!(on_disk(dir.path(), "a.txt"), b"again");
        assert_eq!(fs::read_link(&link).unwrap(), Path::new("../a.txt"));
        assert_eq!(names_in(&dir.path().join("src")), ["link"]);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_that_leads_elsewhere_meanwhile_is_not_followed() {
        use std::os::unix::fs::symlink;
        let outside = folder_with("a.txt", b"one");
        let dir = folder_with("a.txt", b"one");
        fs::write(dir.path().join("b.txt"), "one").unwrap();
        let link = dir.path().join("link");
        let lead_to = |target: &Path| {
            let _ = fs::remove_file(&link);
            symlink(target, &link).unwrap();
        };
        lead_to(Path::new("a.txt"));
        let new = edited(&read_text(dir.path(), "link").unwrap(), "mine");

        let other = || lead_to(Path::new("b.txt"));
        let other = once_at(Moment::BeforeComparing, other);
        let written = write_text_while(dir.path(), "link", &new, other);
        assert_not_written(written, "link leads to another file now");

        lead_to(Path::new("a.txt"));
        let leave = || lead_to(&outside.path().join("a.txt"));
        let leave = once_at(Moment::BeforeComparing, leave);
        let written = write_text_while(dir.path(), "link", &new, leave);
        assert!(matches!(written, Err(AppError::FileDenied(_))));

        for file in ["a.txt", "b.txt"] {
            assert_eq!(on_disk(dir.path(), file), b"one");
        }
        assert_eq!(on_disk(outside.path(), "a.txt"), b"one");
        assert_eq!(names_in(dir.path()), ["a.txt", "b.txt", "link"]);
    }

    #[cfg(unix)]
    #[test]
    fn permissions_stay() {
        use std::os::unix::fs::PermissionsExt;
        for mode in [0o755, 0o600] {
            let dir = folder_with("a.sh", b"one");
            let file = dir.path().join("a.sh");
            fs::set_permissions(&file, fs::Permissions::from_mode(mode)).unwrap();
            let new = edited(&read_text(dir.path(), "a.sh").unwrap(), "mine");
            assert_saved(dir.path(), "a.sh", write_text(dir.path(), "a.sh", &new));
            let now = fs::metadata(&file).unwrap().permissions().mode();
            assert_eq!(now & 0o777, mode);
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_new_file_has_the_usual_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let dir = folder_with("usual.txt", b"");
        write_text(dir.path(), "a.txt", &without_version("mine")).unwrap();
        let mode = |name| {
            let metadata = fs::metadata(dir.path().join(name)).unwrap();
            metadata.permissions().mode()
        };
        assert_eq!(mode("a.txt"), mode("usual.txt"));
    }

    #[test]
    fn a_file_that_may_not_be_written_is_not_replaced() {
        let dir = folder_with("a.txt", b"one");
        let file = dir.path().join("a.txt");
        let before = fs::metadata(&file).unwrap().permissions();
        let mut read_only = before.clone();
        read_only.set_readonly(true);
        fs::set_permissions(&file, read_only).unwrap();
        let new = edited(&read_text(dir.path(), "a.txt").unwrap(), "mine");
        let written = write_text(dir.path(), "a.txt", &new);
        assert_not_written(written, "no permission to write a.txt");
        assert_eq!(on_disk(dir.path(), "a.txt"), b"one");
        assert_eq!(names_in(dir.path()), ["a.txt"]);
        // Windows removes nothing that is read only.
        fs::set_permissions(&file, before).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_that_may_not_be_written_is_named() {
        use std::os::unix::fs::PermissionsExt;
        let dir = folder_with("a.txt", b"one");
        let new = edited(&read_text(dir.path(), "a.txt").unwrap(), "mine");
        fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o555)).unwrap();
        let written = write_text(dir.path(), "a.txt", &new);
        fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o755)).unwrap();
        assert_not_written(written, "no permission to write in the folder of a.txt");
        assert_eq!(on_disk(dir.path(), "a.txt"), b"one");
    }

    #[test]
    fn only_a_file_is_replaced() {
        let dir = tempdir().unwrap();
        fs::create_dir(dir.path().join("src")).unwrap();
        let with_version = NewText {
            version: Some(version_of(b"").unwrap()),
            ..without_version("mine")
        };
        for new in [&with_version, &without_version("mine")] {
            let written = write_text(dir.path(), "src", new);
            assert_not_written(written, "src is not a file");
        }

        #[cfg(unix)]
        {
            let pipe = dir.path().join("pipe");
            let made = std::process::Command::new("mkfifo").arg(&pipe).status();
            assert!(made.unwrap().success());
            // Opening it would wait for ever.
            let (done, result) = std::sync::mpsc::channel();
            let root = dir.path().to_path_buf();
            std::thread::spawn(move || {
                done.send(write_text(&root, "pipe", &with_version)).unwrap();
            });
            let wait = std::time::Duration::from_secs(10);
            let written = result.recv_timeout(wait).expect("waits for the pipe");
            assert_not_written(written, "pipe is not a file");
        }
    }

    #[test]
    fn nothing_is_left_behind() {
        let dir = folder_with("a.txt", b"one");
        let file = dir.path().join("a.txt");
        let old = edited(&read_text(dir.path(), "a.txt").unwrap(), "mine");
        assert_saved(dir.path(), "a.txt", write_text(dir.path(), "a.txt", &old));
        assert_eq!(names_in(dir.path()), ["a.txt"]);

        let written = write_text(dir.path(), "b.txt", &without_version("mine"));
        assert_saved(dir.path(), "b.txt", written);
        assert_eq!(names_in(dir.path()), ["a.txt", "b.txt"]);

        assert_changed(dir.path(), "a.txt", write_text(dir.path(), "a.txt", &old));
        let new = edited(&read_text(dir.path(), "a.txt").unwrap(), "more");
        let change = || {
            // It lies beside the file now.
            assert_eq!(names_in(dir.path()).len(), 3);
            fs::write(&file, "two").unwrap();
        };
        let change = once_at(Moment::BeforeComparing, change);
        let written = write_text_while(dir.path(), "a.txt", &new, change);
        assert_changed(dir.path(), "a.txt", written);
        assert_eq!(names_in(dir.path()), ["a.txt", "b.txt"]);

        // A folder with something in it cannot be replaced.
        let new = edited(&read_text(dir.path(), "a.txt").unwrap(), "more");
        let block = || {
            fs::remove_file(&file).unwrap();
            fs::create_dir_all(file.join("in it")).unwrap();
        };
        let block = once_at(Moment::BeforePlacing, block);
        let written = write_text_while(dir.path(), "a.txt", &new, block);
        assert_not_written(written, "a.txt is not a file");
        assert_eq!(names_in(dir.path()), ["a.txt", "b.txt"]);
    }

    #[test]
    fn too_large_or_in_git_or_outside_is_denied() {
        let dir = folder_with("x", b"secret");
        let root = dir.path().join("project");
        git2::Repository::init(&root).unwrap();
        let config = on_disk(&root, ".git/config");
        for path in [
            "../x",
            "../new",
            "",
            ".",
            ".git/config",
            ".git/hooks/new",
            "sub/.git/new",
        ] {
            for bytes in [&b"secret"[..], &config] {
                let with_version = NewText {
                    version: Some(version_of(bytes).unwrap()),
                    ..without_version("mine")
                };
                for new in [with_version, without_version("mine")] {
                    let error = write_text(&root, path, &new).expect_err(path);
                    assert!(matches!(error, AppError::FileDenied(_)), "{path}: {error}");
                }
            }
        }
        assert_eq!(on_disk(dir.path(), "x"), b"secret");
        assert_eq!(on_disk(&root, ".git/config"), config);
        assert_eq!(names_in(dir.path()), ["project", "x"]);
        assert_eq!(names_in(&root), [".git"]);

        // Every line break takes two bytes in the file.
        let mut new = NewText {
            line_ending: LineEnding::CrLf,
            ..without_version(&"\n".repeat(LIMIT / 2))
        };
        new.text.push('a');
        let written = write_text(&root, "a.txt", &new);
        assert_not_written(written, "a.txt would be larger than 2 MiB");
        new.text.pop();
        assert_saved(&root, "a.txt", write_text(&root, "a.txt", &new));
        assert_eq!(on_disk(&root, "a.txt").len(), LIMIT);
    }

    #[test]
    fn a_text_that_could_not_be_opened_again_is_refused() {
        let dir = folder_with("a.txt", b"one");
        let new = edited(&read_text(dir.path(), "a.txt").unwrap(), "a\0b");
        let written = write_text(dir.path(), "a.txt", &new);
        assert_not_written(written, "a.txt would have a NUL character in its text");
        assert_eq!(on_disk(dir.path(), "a.txt"), b"one");
    }

    #[test]
    fn the_page_gets_camel_case() {
        let json = serde_json::to_value(read(b"a\r\nb\n")).unwrap();
        assert_eq!(json["lineEnding"], "crLf");
        assert_eq!(json["readOnly"], "mixedLineEndings");
        assert_eq!(json["hasBom"], false);
        assert_eq!(json["byteSize"], 5);

        let saved = Written::Saved {
            version: "a".into(),
            stamp: "1:1".into(),
        };
        let json = serde_json::to_value(saved).unwrap();
        let expected = serde_json::json!({ "kind": "saved", "version": "a", "stamp": "1:1" });
        assert_eq!(json, expected);
        let changed = Written::Changed { file: read(b"a") };
        let json = serde_json::to_value(changed).unwrap();
        assert_eq!(
            (&json["kind"], &json["file"]["text"]),
            (&"changed".into(), &"a".into())
        );
        let json = serde_json::to_value(Written::Deleted).unwrap();
        assert_eq!(json, serde_json::json!({ "kind": "deleted" }));
    }

    fn names(listing: &FolderListing) -> Vec<&str> {
        listing.entries.iter().map(|entry| &*entry.name).collect()
    }

    fn entry<'a>(listing: &'a FolderListing, name: &str) -> &'a FolderEntry {
        let found = listing.entries.iter().find(|entry| entry.name == name);
        found.unwrap_or_else(|| panic!("{name} in {:?}", names(listing)))
    }

    #[test]
    fn folders_come_first_then_names() {
        let dir = folder_with("z.ts", b"");
        fs::create_dir(dir.path().join("b")).unwrap();
        fs::create_dir(dir.path().join("a")).unwrap();
        fs::write(dir.path().join("A.ts"), b"").unwrap();
        fs::write(dir.path().join("a").join("inner"), b"").unwrap();

        let listing = list_folder(dir.path(), "").unwrap();
        assert_eq!(names(&listing), ["a", "b", "A.ts", "z.ts"]);
        assert!(!listing.is_cut);
        assert!(entry(&listing, "a").is_folder && !entry(&listing, "z.ts").is_folder);
        assert!(listing.entries.iter().all(|entry| entry.opens));
        assert_eq!(names(&list_folder(dir.path(), "a").unwrap()), ["inner"]);
    }

    #[test]
    fn a_folder_that_is_not_there_cannot_be_listed() {
        let dir = folder_with("a.txt", b"");
        for path in ["a.txt", "gone", "a.txt/below"] {
            let error = list_folder(dir.path(), path).expect_err(path);
            assert!(
                matches!(&error, AppError::FileOpFailed(message) if message.contains(path)),
                "{path}: {error}"
            );
        }
        for path in [".", "..", ".git", "/tmp"] {
            let error = list_folder(dir.path(), path).expect_err(path);
            assert!(matches!(error, AppError::FileDenied(_)), "{path}: {error}");
        }
    }

    #[test]
    fn git_is_left_out_and_dotfiles_are_shown() {
        let dir = folder_with(".env", b"");
        git2::Repository::init(dir.path()).unwrap();
        fs::create_dir(dir.path().join(".github")).unwrap();
        fs::create_dir(dir.path().join(".github").join(".GIT")).unwrap();

        let listing = list_folder(dir.path(), "").unwrap();
        assert_eq!(names(&listing), [".github", ".env"]);
        assert!(names(&list_folder(dir.path(), ".github").unwrap()).is_empty());
    }

    #[test]
    fn ignored_entries_are_marked() {
        let dir = folder_with(".gitignore", b"dist\nbuild/\n*.log\n");
        for folder in ["dist", "build", "src"] {
            fs::create_dir(dir.path().join(folder)).unwrap();
        }
        fs::create_dir(dir.path().join("build").join("deep")).unwrap();
        for file in ["build/deep/a.js", "src/a.log", "src/a.js"] {
            fs::write(dir.path().join(file), b"").unwrap();
        }
        let ignored = |path: &str| -> Vec<String> {
            let entries = list_folder(dir.path(), path).unwrap().entries;
            let entries = entries.into_iter().filter(|entry| entry.is_ignored);
            entries.map(|entry| entry.name).collect()
        };
        // There is no repository yet.
        assert!(ignored("").is_empty());

        git2::Repository::init(dir.path()).unwrap();
        assert_eq!(ignored(""), ["build", "dist"]);
        assert_eq!(ignored("src"), ["a.log"]);
        // Inside of an ignored folder.
        assert_eq!(ignored("build"), ["deep"]);
        assert_eq!(ignored("build/deep"), ["a.js"]);
    }

    #[cfg(unix)]
    #[test]
    fn a_link_that_leaves_the_root_does_not_open() {
        use std::os::unix::fs::symlink;

        let outside = folder_with("secret", b"");
        let dir = folder_with("a.txt", b"");
        let root = dir.path();
        fs::create_dir(root.join("src")).unwrap();
        fs::create_dir(root.join(".git")).unwrap();
        symlink("a.txt", root.join("inside")).unwrap();
        symlink("src", root.join("folder")).unwrap();
        symlink(outside.path(), root.join("away")).unwrap();
        symlink(outside.path().join("secret"), root.join("secret")).unwrap();
        symlink(".git", root.join("config")).unwrap();
        symlink("nowhere", root.join("broken")).unwrap();
        symlink("loop", root.join("loop")).unwrap();

        let listing = list_folder(root, "").unwrap();
        for (name, is_folder, opens) in [
            ("inside", false, true),
            ("folder", true, true),
            ("away", true, false),
            ("secret", false, false),
            ("config", true, false),
            ("broken", false, false),
            ("loop", false, false),
        ] {
            let found = entry(&listing, name);
            assert_eq!((found.is_folder, found.opens), (is_folder, opens), "{name}");
        }
        // A link counts as a folder, also for the order.
        assert_eq!(names(&listing)[..4], ["away", "config", "folder", "src"]);
    }

    // macOS takes no such name.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_name_that_is_not_unicode_does_not_open() {
        use std::os::unix::ffi::OsStrExt;

        let dir = tempdir().unwrap();
        fs::write(dir.path().join(OsStr::from_bytes(b"a\xFF")), b"").unwrap();
        let listing = list_folder(dir.path(), "").unwrap();
        assert_eq!(names(&listing), ["a\u{FFFD}"]);
        assert!(!listing.entries[0].opens);
    }

    #[test]
    fn a_large_folder_is_cut() {
        let dir = tempdir().unwrap();
        for number in 0..MAX_ENTRIES {
            fs::write(dir.path().join(format!("f{number:04}")), b"").unwrap();
        }
        let listing = list_folder(dir.path(), "").unwrap();
        assert_eq!(listing.entries.len(), MAX_ENTRIES);
        assert!(!listing.is_cut);

        // A folder that sorts before them all pushes the last file out.
        fs::create_dir(dir.path().join("z")).unwrap();
        let listing = list_folder(dir.path(), "").unwrap();
        assert_eq!(listing.entries.len(), MAX_ENTRIES);
        assert!(listing.is_cut);
        assert_eq!(names(&listing)[0], "z");
        assert_eq!(names(&listing)[MAX_ENTRIES - 1], "f1998");
    }
}
