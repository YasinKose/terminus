//! Files that are named in terminal output. That text is untrusted: a click
//! must show a file and never run it, so the program that belongs to a file is
//! not asked. It could be a script, and `.ts` often belongs to a video player.

use std::ffi::OsString;
use std::fs::{self, File, Metadata};
use std::io::Read;
use std::path::{Component, Path, PathBuf};

use crate::persistence::reveal_database_path as show_in_folder;
use crate::AppError;

const MAX_PATH_BYTES: usize = 1024;
const MAX_LINKS: usize = 32;
/// Enough to tell text from anything else.
const START_BYTES: u64 = 8 * 1024;
/// What the viewer of macOS shows.
const PICTURES: [&str; 9] = [
    "png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "heic", "pdf",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Editor {
    VsCode,
    Cursor,
    Zed,
    PhpStorm,
    WebStorm,
    /// The text editor of macOS; elsewhere the folder is shown.
    System,
}

const EDITORS: [Editor; 5] = [
    Editor::VsCode,
    Editor::Cursor,
    Editor::Zed,
    Editor::PhpStorm,
    Editor::WebStorm,
];

impl Editor {
    /// Also the scheme of its links.
    pub fn id(self) -> &'static str {
        match self {
            Self::VsCode => "vscode",
            Self::Cursor => "cursor",
            Self::Zed => "zed",
            Self::PhpStorm => "phpstorm",
            Self::WebStorm => "webstorm",
            Self::System => "system",
        }
    }

    /// Only where the maker of the editor says that a folder can be opened so.
    fn folder_link(self, path: &str) -> Option<String> {
        matches!(self, Self::VsCode | Self::Cursor | Self::Zed)
            .then(|| self.link(path, None, None))
            .flatten()
    }

    fn link(self, path: &str, line: Option<u32>, column: Option<u32>) -> Option<String> {
        let id = self.id();
        // On Windows a path has no slash in front of the drive.
        let path = encode(&path.replace('\\', "/"));
        let root = if path.starts_with('/') { "" } else { "/" };
        let line = line.filter(|line| *line > 0);
        match self {
            Self::System => None,
            Self::PhpStorm | Self::WebStorm => {
                let line = line.map(|line| format!("&line={line}")).unwrap_or_default();
                Some(format!("{id}://open?file={path}{line}"))
            }
            Self::VsCode | Self::Cursor | Self::Zed => {
                let place = match (line, column.filter(|column| *column > 0)) {
                    (Some(line), Some(column)) => format!(":{line}:{column}"),
                    (Some(line), None) => format!(":{line}"),
                    _ => String::new(),
                };
                Some(format!("{id}://file{root}{path}{place}"))
            }
        }
    }
}

/// Shows a folder in the file manager, or in an editor that can open one.
pub fn open_folder(folder: &Path, editor: Option<Editor>) -> Result<(), AppError> {
    let found = existing(folder)
        .filter(|folder| folder.is_dir())
        .ok_or_else(|| AppError::Message(format!("folder not found: {}", folder.display())))?;
    let link = editor
        .zip(found.to_str())
        .and_then(|(editor, path)| editor.folder_link(path));
    match link {
        Some(link) => open_link(link),
        None => show_in_folder(&found),
    }
}

fn open_link(link: String) -> Result<(), AppError> {
    open::that_detached(link)
        .map_err(|error| AppError::Message(format!("failed to open the editor: {error}")))
}

fn encode(path: &str) -> String {
    path.bytes().fold(String::new(), |mut link, byte| {
        match byte {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'/' | b'.' | b'-' | b'_' | b'~' | b':' => {
                link.push(char::from(byte));
            }
            _ => link.push_str(&format!("%{byte:02X}")),
        }
        link
    })
}

/// The editors of this computer; the first one is used until the user chooses.
pub fn editors() -> Vec<Editor> {
    #[cfg(target_os = "macos")]
    {
        let mut found: Vec<Editor> = EDITORS
            .into_iter()
            .filter(|editor| opens_links(editor.id()))
            .collect();
        found.push(Editor::System);
        found
    }
    // Which ones are installed is not known here.
    #[cfg(not(target_os = "macos"))]
    {
        let mut all = vec![Editor::System];
        all.extend(EDITORS);
        all
    }
}

pub fn chosen_editor(saved: Option<&str>, editors: &[Editor]) -> Editor {
    editors
        .iter()
        .find(|editor| Some(editor.id()) == saved)
        .or(editors.first())
        .copied()
        .unwrap_or(Editor::System)
}

#[cfg(target_os = "macos")]
fn opens_links(scheme: &str) -> bool {
    use objc2::msg_send;
    use objc2::rc::{autoreleasepool, Retained};
    use objc2::runtime::{AnyClass, NSObject};
    use objc2_foundation::{NSString, NSURL};

    // Threads for slow work have no pool of their own.
    autoreleasepool(|_| {
        let link = NSString::from_str(&format!("{scheme}://open"));
        let (Some(link), Some(class)) =
            (NSURL::URLWithString(&link), AnyClass::get(c"NSWorkspace"))
        else {
            return false;
        };
        // SAFETY: the signatures are those of AppKit; the second result may be
        // nil.
        unsafe {
            let workspace: Retained<NSObject> = msg_send![class, sharedWorkspace];
            let program: Option<Retained<NSURL>> =
                msg_send![&*workspace, URLForApplicationToOpenURL: &*link];
            program.is_some()
        }
    })
}

/// The file or folder that `text` names, seen from the folder of a terminal.
pub fn find(text: &str, folder: Option<&Path>, home: Option<&Path>) -> Option<PathBuf> {
    if text.is_empty() || text.len() > MAX_PATH_BYTES || text.contains(char::is_control) {
        return None;
    }
    if let Some(rest) = text.strip_prefix("~/") {
        return existing(&below(home?, rest)?);
    }
    let path = Path::new(text);
    if path.is_absolute() {
        return existing(path);
    }
    let folder = folder?;
    // `git diff` names files from the top of the repository, after "a/" or "b/".
    let top = folder.ancestors().find(|dir| dir.join(".git").exists());
    let plain = text.strip_prefix("a/").or(text.strip_prefix("b/"));
    [Some(folder), top]
        .into_iter()
        .flatten()
        .flat_map(|dir| {
            [Some(text), plain]
                .into_iter()
                .flatten()
                .filter_map(|name| below(dir, name))
        })
        .find_map(|path| existing(&path))
}

/// `join` alone would take a name such as `//server/share` for the whole path.
fn below(folder: &Path, name: &str) -> Option<PathBuf> {
    let is_plain = |part| !matches!(part, Component::Prefix(_) | Component::RootDir);
    let name = Path::new(name);
    name.components().all(is_plain).then(|| folder.join(name))
}

/// Not on a server of a Windows network: only looking there would send it the
/// name of the user.
fn is_on_a_drive(path: &Path) -> bool {
    use std::path::Prefix;
    match path.components().next() {
        Some(Component::Prefix(prefix)) => {
            matches!(prefix.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_))
        }
        _ => true,
    }
}

fn existing(path: &Path) -> Option<PathBuf> {
    if !is_on_a_drive(path) || cfg!(unix) && !avoids_servers(path) {
        return None;
    }
    let plain = without_parents(path);
    fs::metadata(path).ok()?;
    if cfg!(unix) && path.components().any(|part| part == Component::ParentDir) {
        // Through links, ".." is not simply the part before it.
        return fs::canonicalize(path).ok();
    }
    Some(plain)
}

fn without_parents(path: &Path) -> PathBuf {
    path.components().fold(PathBuf::new(), |mut plain, part| {
        if part == Component::ParentDir {
            plain.pop();
        } else {
            plain.push(part);
        }
        plain
    })
}

/// Below `/net/<server>` only looking for a file connects to that server. Goes
/// through the path as the system would, link by link, and stops before that.
fn avoids_servers(path: &Path) -> bool {
    fn parts(path: &Path) -> impl Iterator<Item = OsString> + '_ {
        let is_name =
            |part: &Component| matches!(part, Component::Normal(_) | Component::ParentDir);
        let names = path.components().rev().filter(is_name);
        names.map(|part| part.as_os_str().to_owned())
    }
    let mut left: Vec<OsString> = parts(path).collect();
    let mut links = 0;
    let mut real = PathBuf::from("/");
    while let Some(part) = left.pop() {
        if part == ".." {
            real.pop();
            continue;
        }
        if real.parent().is_none() && part.eq_ignore_ascii_case("net") {
            return false;
        }
        real.push(part);
        if let Ok(target) = fs::read_link(&real) {
            links += 1;
            if links > MAX_LINKS {
                return false;
            }
            left.extend(parts(&target));
            if target.is_absolute() {
                real = PathBuf::from("/");
            } else {
                real.pop();
            }
        }
    }
    true
}

#[derive(Debug, PartialEq, Eq)]
enum Way {
    Edit,
    View,
    ShowInFolder,
}

fn way(path: &Path, metadata: &Metadata) -> Way {
    // Folders too: a program of macOS is one.
    if !metadata.is_file() {
        return Way::ShowInFolder;
    }
    let extension = path
        .extension()
        .map(|extension| extension.to_string_lossy().to_lowercase());
    if extension.is_some_and(|extension| PICTURES.contains(&extension.as_str())) {
        return Way::View;
    }
    if is_text(path) {
        Way::Edit
    } else {
        Way::ShowInFolder
    }
}

fn is_text(path: &Path) -> bool {
    let mut start = Vec::new();
    File::open(path)
        .and_then(|file| file.take(START_BYTES).read_to_end(&mut start))
        .is_ok_and(|_| !start.contains(&0))
}

/// Shows a file: text in the editor, anything that is not known in its folder.
pub fn open(
    path: &str,
    line: Option<u32>,
    column: Option<u32>,
    editor: Editor,
) -> Result<(), AppError> {
    let missing = || AppError::Message(format!("file not found: {path}"));
    let found = Path::new(path)
        .is_absolute()
        .then(|| find(path, None, None))
        .flatten()
        .ok_or_else(missing)?;
    let metadata = fs::metadata(&found).map_err(|_| missing())?;
    let link = found
        .to_str()
        .and_then(|path| editor.link(path, line, column));
    match (way(&found, &metadata), link) {
        (Way::Edit, Some(link)) => open_link(link),
        (Way::Edit, None) => with_system(&found, &["-t"]),
        (Way::View, _) => with_system(&found, &["-b", "com.apple.Preview"]),
        (Way::ShowInFolder, _) => show_in_folder(&found),
    }
}

#[cfg(target_os = "macos")]
fn with_system(path: &Path, program: &[&str]) -> Result<(), AppError> {
    let failed = |error: String| AppError::Message(format!("failed to open the file: {error}"));
    let status = std::process::Command::new("/usr/bin/open")
        .args(program)
        .arg(path)
        .status()
        .map_err(|error| failed(error.to_string()))?;
    if status.success() {
        Ok(())
    } else {
        Err(failed(status.to_string()))
    }
}

/// There is no program for it that every computer has.
#[cfg(not(target_os = "macos"))]
fn with_system(path: &Path, _program: &[&str]) -> Result<(), AppError> {
    show_in_folder(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(path: &Path, bytes: &[u8]) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, bytes).unwrap();
    }

    #[test]
    fn finds_files_from_the_folder_of_the_terminal() {
        let place = tempfile::tempdir().unwrap();
        let home = place.path().canonicalize().unwrap();
        let repo = home.join("shop");
        let folder = repo.join("src");
        fs::create_dir_all(repo.join(".git")).unwrap();
        for file in ["shop/src/pay.ts", "shop/README.md", "shop/src/a/x.ts"] {
            write(&home.join(file), b"x");
        }
        let find = |text: &str| find(text, Some(&folder), Some(&home));
        let absolute = repo.join("README.md");
        for (text, file) in [
            ("pay.ts", "shop/src/pay.ts"),
            ("./pay.ts", "shop/src/pay.ts"),
            ("../README.md", "shop/README.md"),
            ("~/shop/README.md", "shop/README.md"),
            (absolute.to_str().unwrap(), "shop/README.md"),
            // As `git diff` writes them.
            ("b/src/pay.ts", "shop/src/pay.ts"),
            ("src/pay.ts", "shop/src/pay.ts"),
            // A folder can really have that name.
            ("a/x.ts", "shop/src/a/x.ts"),
            ("a", "shop/src/a"),
        ] {
            assert_eq!(find(text), Some(home.join(file)), "{text}");
        }
        for text in ["", "no.ts", "and/or", "pay.ts\n", "~", "\0"] {
            assert_eq!(find(text), None, "{text:?}");
        }
        assert_eq!(find(&"a/".repeat(600)), None);
        assert_eq!(super::find("pay.ts", None, None), None);
        // These are full paths, not names below a folder.
        for text in ["~/", "a/", "b/"].map(|start| format!("{start}{}", absolute.display())) {
            assert_eq!(find(&text), None, "{text}");
        }
    }

    #[test]
    fn stays_away_from_servers() {
        for path in [
            "/net/host/a",
            "/Net/host",
            "/shop/../net/host/a.ts",
            "/net",
            "/net/host/../../shop/a.ts",
            "/../net/host",
        ] {
            assert!(!avoids_servers(Path::new(path)), "{path}");
        }
        for path in ["/shop/net/a.ts", "/network/a", "/", "/a/b/../net"] {
            assert!(avoids_servers(Path::new(path)), "{path}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn stays_away_from_servers_behind_links() {
        use std::os::unix::fs::symlink;
        let place = tempfile::tempdir().unwrap();
        let shop = place.path().join("shop");
        fs::create_dir_all(shop.join("src")).unwrap();
        symlink("/net/host", shop.join("far")).unwrap();
        symlink("src/../far", shop.join("near")).unwrap();
        symlink("round", shop.join("round")).unwrap();
        symlink("src", shop.join("code")).unwrap();
        for path in ["far/a.ts", "near", "code/../far/../../shop", "round"] {
            assert!(!avoids_servers(&shop.join(path)), "{path}");
        }
        for path in ["code/a.ts", "src/../code", "missing/a.ts"] {
            assert!(avoids_servers(&shop.join(path)), "{path}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn stays_away_from_windows_networks() {
        for path in [
            r"\\server\share\a.ts",
            "//server/share/a.ts",
            r"\\?\UNC\server\share",
        ] {
            assert!(!is_on_a_drive(Path::new(path)), "{path}");
            assert_eq!(below(Path::new(r"C:\shop"), path), None, "{path}");
        }
        assert!(is_on_a_drive(Path::new(r"C:\shop\a.ts")));
        assert_eq!(below(Path::new(r"C:\shop"), "D:a.ts"), None);
    }

    #[test]
    fn never_asks_the_program_of_a_file() {
        let place = tempfile::tempdir().unwrap();
        let way_of = |name: &str, bytes: &[u8]| {
            let path = place.path().join(name);
            write(&path, bytes);
            way(&path, &fs::metadata(&path).unwrap())
        };
        assert_eq!(way_of("pay.ts", b"let a = 1;"), Way::Edit);
        assert_eq!(way_of("run.command", b"#!/bin/sh\nrm x"), Way::Edit);
        assert_eq!(way_of("link.webloc", b"<plist>"), Way::Edit);
        assert_eq!(way_of("empty", b""), Way::Edit);
        assert_eq!(way_of("shot.PNG", b"\x89PNG\0"), Way::View);
        assert_eq!(way_of("tool", b"\xcf\xfa\xed\xfe\0\0"), Way::ShowInFolder);
        assert_eq!(way_of("setup.pkg", b"xar!\0"), Way::ShowInFolder);
        let program = place.path().join("Evil.app");
        fs::create_dir(&program).unwrap();
        let metadata = fs::metadata(&program).unwrap();
        assert_eq!(way(&program, &metadata), Way::ShowInFolder);
        let picture = place.path().join("Evil.png");
        fs::create_dir(&picture).unwrap();
        let metadata = fs::metadata(&picture).unwrap();
        assert_eq!(way(&picture, &metadata), Way::ShowInFolder);
    }

    #[cfg(unix)]
    #[test]
    fn does_not_wait_for_a_pipe() {
        let place = tempfile::tempdir().unwrap();
        let pipe = place.path().join("pipe.ts");
        let made = std::process::Command::new("mkfifo").arg(&pipe).status();
        assert!(made.unwrap().success());
        let metadata = fs::metadata(&pipe).unwrap();
        assert_eq!(way(&pipe, &metadata), Way::ShowInFolder);
    }

    #[test]
    fn links_lead_to_the_line() {
        let path = "/a b/ı#?%41&x=1.ts";
        let encoded = "/a%20b/%C4%B1%23%3F%2541%26x%3D1.ts";
        let link = |editor: Editor, line, column| editor.link(path, line, column).unwrap();
        assert_eq!(
            link(Editor::VsCode, Some(12), Some(5)),
            format!("vscode://file{encoded}:12:5")
        );
        assert_eq!(
            link(Editor::Zed, Some(12), None),
            format!("zed://file{encoded}:12")
        );
        assert_eq!(
            link(Editor::Cursor, None, Some(5)),
            format!("cursor://file{encoded}")
        );
        assert_eq!(
            link(Editor::PhpStorm, Some(12), Some(5)),
            format!("phpstorm://open?file={encoded}&line=12")
        );
        assert_eq!(
            Editor::VsCode.link(r"C:\a\b.ts", Some(0), None).unwrap(),
            "vscode://file/C:/a/b.ts"
        );
        assert_eq!(Editor::System.link(path, None, None), None);
        assert_eq!(Editor::Zed.folder_link("/a b").unwrap(), "zed://file/a%20b");
        assert_eq!(Editor::PhpStorm.folder_link("/a"), None);
        assert_eq!(Editor::System.folder_link("/a"), None);
    }

    #[test]
    fn uses_the_first_editor_until_one_is_chosen() {
        let here = [Editor::VsCode, Editor::System];
        assert_eq!(chosen_editor(None, &here), Editor::VsCode);
        assert_eq!(chosen_editor(Some("system"), &here), Editor::System);
        // It was removed since.
        assert_eq!(chosen_editor(Some("zed"), &here), Editor::VsCode);
        assert!(editors().contains(&Editor::System));
    }

    #[test]
    fn opens_only_what_exists() {
        for path in ["pay.ts", "/no/such/file.ts", "-a Calculator", ""] {
            assert!(open(path, None, None, Editor::System).is_err(), "{path}");
            assert!(open_folder(Path::new(path), None).is_err(), "{path}");
        }
        let file = tempfile::NamedTempFile::new().unwrap();
        assert!(open_folder(file.path(), None).is_err());
    }
}
