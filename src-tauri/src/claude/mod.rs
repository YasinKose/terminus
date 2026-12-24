//! Reads which Claude Code sessions exist, so that they can be continued in a
//! terminal. Only the id, name, folder and branch are taken from the records,
//! and nothing is written. What was said is read only by [`search`],
//! [`find_terminals`], [`find_quotes`], [`find_mentions`], [`recap`], [`look`],
//! [`answers`] and [`last_calls`]; [`explain`] tells what [`look`] has found.

mod ask;
mod asked;
mod calls;
mod digest;
mod explain;
mod mentions;
mod place;
mod places;
mod program;
#[cfg(windows)]
mod quit;
mod quotes;
mod recap;
mod search;
#[cfg(all(test, windows))]
pub(crate) mod stand_in;
#[cfg(any(windows, test))]
mod start;
mod starts;
mod terminals;

pub use ask::{Asker, SearchAnswer, SearchError, SearchMatch, SearchRuns, Tell};
pub use asked::{answers, is_unchanged, look, Answers, Asked, Look, Seen};
pub use calls::{last_calls, Call};
pub use explain::{explain, Language};
pub use mentions::{find_mentions, Mentions};
pub use place::Place;
pub use places::{last_work_places, work_places, WorkPlaces};
#[cfg(windows)]
pub(crate) use program::find_claude;
#[cfg(windows)]
pub use quit::quit_helper;
pub use quotes::{find_quotes, LatestSearch, Quotes};
pub use recap::{recap, Recap};
pub use search::search;
#[cfg(windows)]
pub(crate) use start::{first_command, shell_of};
pub use starts::Starts;
pub use terminals::{find_terminals, OpenTerminal, Remark};

use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{ErrorKind, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::Value;
use uuid::Uuid;

use crate::platform::{same_name, HOME};
use crate::pty::{began_at, descends_from, hides_its_name, process_name, process_started_at};
#[cfg(windows)]
use crate::wsl::{is_own, Process, System, Target};

/// Records can be hundreds of megabytes; what is needed is at both ends.
const PART_BYTES: u64 = 64 * 1024;
const MAX_AGE: Duration = Duration::from_secs(30 * 24 * 60 * 60);
const MAX_SESSIONS: usize = 200;
/// For the file of a running Claude.
const READ_TRIES: u32 = 5;
const CLOCK_TOLERANCE: Duration = Duration::from_secs(5);
const MAX_TEXT_CHARS: usize = 200;
/// Claude shortens longer folder names and adds a hash.
const MAX_FOLDER_NAME: usize = 200;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeSession {
    pub id: String,
    pub title: Option<String>,
    pub cwd: String,
    pub branch: Option<String>,
    /// Milliseconds since 1970.
    pub updated_at: u64,
    /// Open in some terminal right now.
    pub running: bool,
    /// It can be ended where it is open now, to go on with it here.
    pub movable: bool,
    /// It could go on here if the user ended it where it is open now: on
    /// Windows it is not certain which program that is.
    pub close_there: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeSessions {
    /// Claude Code was used on this computer.
    pub available: bool,
    pub sessions: Vec<ClaudeSession>,
}

/// Where Claude Code keeps its records when it runs with `env`, if it was ever
/// used here.
fn config_dir(env: impl Fn(&str) -> Option<String>) -> Option<PathBuf> {
    let set = |key: &str| env(key).filter(|value| !value.trim().is_empty());
    let dir = match set("CLAUDE_CONFIG_DIR") {
        Some(dir) => PathBuf::from(dir),
        None => PathBuf::from(set(HOME)?).join(".claude"),
    };
    (dir.is_absolute() && dir.join("projects").is_dir()).then_some(dir)
}

/// Tells which sessions are those of a project, by the folder that they were
/// started in.
pub struct ProjectFolders {
    /// As the user added it.
    given: PathBuf,
    root: PathBuf,
    /// Projects of their own inside it.
    others: Vec<PathBuf>,
    holds_home: bool,
}

/// Two names of Windows for the same files of a Linux inside it.
fn real(path: &Path) -> PathBuf {
    let real = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    match real
        .to_str()
        .and_then(|real| real.strip_prefix(r"\\?\UNC\wsl$\"))
    {
        Some(rest) => PathBuf::from(format!(r"\\?\UNC\wsl.localhost\{rest}")),
        None => real,
    }
}

impl ProjectFolders {
    /// `projects` are the folders of all projects, `home` that of the user.
    pub fn new(given: &Path, projects: &[PathBuf], home: Option<&Path>) -> Self {
        let root = real(given);
        let mut others: Vec<_> = projects.iter().map(|path| real(path)).collect();
        others.retain(|other| *other != root && other.starts_with(&root));
        Self {
            given: given.to_path_buf(),
            holds_home: home.is_some_and(|home| real(home).starts_with(&root)),
            root,
            others,
        }
    }

    /// The user has another home as well, in a Linux inside Windows.
    pub fn with_home(mut self, home: Option<&Path>) -> Self {
        self.holds_home |= home.is_some_and(|home| real(home).starts_with(&self.root));
        self
    }

    fn has(&self, folder: &Path) -> bool {
        if self.holds_home {
            // Everything else that the user works on is below it.
            return folder == self.root;
        }
        folder.starts_with(&self.root) && !self.others.iter().any(|other| folder.starts_with(other))
    }
}

/// The sessions of a project, newest first.
pub fn list_sessions(config: &Place, project: &ProjectFolders) -> Vec<ClaudeSession> {
    listed(config, project, SystemTime::now(), own_process())
        .into_iter()
        .map(|(session, _)| session)
        .collect()
}

fn own_process() -> i32 {
    std::process::id() as i32
}

/// With the record of each session. The ones that are open in a terminal of
/// `own` are left out: there is nothing to bring in.
fn listed(
    config: &Place,
    project: &ProjectFolders,
    now: SystemTime,
    own: i32,
) -> Vec<(ClaudeSession, PathBuf)> {
    let running = running_claudes(config);
    let Some(root) = config.to_claude(&project.given) else {
        return Vec::new();
    };
    let mut records = find_records(&config.join("projects"), &root, now);
    records.sort_by_key(|record| std::cmp::Reverse(record.modified));
    let mut seen = HashSet::new();
    records
        .into_iter()
        .filter_map(|record| {
            let found = read_record(config, &record)?;
            let folder = config.folder_noted_as(Path::new(&found.cwd))?;
            // The folder may be a link to somewhere else.
            let cwd = real(&folder);
            let inside = cwd.is_dir() && project.has(&cwd);
            let open: Vec<_> = running
                .iter()
                .filter(|claude| claude.session_id == record.id)
                .collect();
            if !inside
                || !seen.insert(record.id.clone())
                || open.iter().any(|claude| claude.is_of(own))
            {
                return None;
            }
            let session = ClaudeSession {
                running: !open.is_empty(),
                movable: matches!(open[..], [claude] if claude.can_end),
                close_there: cfg!(windows)
                    && matches!(open[..], [claude] if claude.in_terminal && !claude.can_end),
                id: record.id,
                title: found.title,
                cwd: folder.to_str()?.to_owned(),
                branch: found.branch,
                updated_at: record
                    .modified
                    .duration_since(UNIX_EPOCH)
                    .map_or(0, |age| age.as_millis() as u64),
            };
            Some((session, record.path))
        })
        .take(MAX_SESSIONS)
        .collect()
}

/// Whether a session is open somewhere, or may be: what cannot be read does not
/// say that it is closed.
pub fn is_running(config: &Place, session_id: &str) -> bool {
    let Some(id) = canonical_id(session_id) else {
        return false;
    };
    let mut files = match fs::read_dir(config.join("sessions")) {
        Ok(files) => files,
        // The first Claude makes it.
        Err(error) => return error.kind() != ErrorKind::NotFound,
    };
    files.any(|file| {
        let Ok(path) = file.map(|file| file.path()) else {
            return true;
        };
        match claude_of(config, &path) {
            Ok(claude) => claude.is_some_and(|claude| claude.session_id == id),
            // One in a form that is not known must not block all the others.
            Err(_) => named_session(&path).map_or(true, |named| named == id),
        }
    })
}

/// The session that a file names, even if the rest of it makes no sense.
fn named_session(path: &Path) -> Option<String> {
    let mut bytes = Vec::new();
    let file = File::open(path).ok()?;
    file.take(PART_BYTES).read_to_end(&mut bytes).ok()?;
    // The part can end within a letter.
    let text = String::from_utf8_lossy(&bytes);
    let (_, rest) = text.split_once("\"sessionId\"")?;
    canonical_id(rest.split('"').nth(1)?)
}

/// Asks the Claude that has a session open to quit, as closing its terminal
/// would. False when it goes on, it is never forced, or when it is not certain
/// which program to ask.
pub fn end_session(config: &Place, session_id: &str, patience: Duration) -> bool {
    end_session_outside(config, session_id, patience, own_process())
}

pub(crate) fn end_session_outside(
    config: &Place,
    session_id: &str,
    patience: Duration,
    own: i32,
) -> bool {
    let Some(id) = canonical_id(session_id) else {
        return false;
    };
    let open: Vec<_> = running_claudes(config)
        .into_iter()
        .filter(|claude| claude.session_id == id)
        .collect();
    // It can be one that was just started in Terminus.
    #[cfg(windows)]
    crate::pty::forget_processes();
    let claude = match &open[..] {
        [] => return true,
        [claude] if claude.can_end && !claude.is_of(own) => claude,
        _ => return false,
    };
    // The user can have gone to another conversation there meanwhile.
    let is_same = claude_of(config, &running_file(config, claude.process_id))
        .ok()
        .flatten()
        .is_some_and(|now| now.session_id == id && now.can_end && now.started == claude.started);
    // Somebody can have opened it again.
    is_same && claude.quits_within(patience) && !is_running(config, &id)
}

/// Where a session can go on, or None when Claude no longer has it. More than
/// one folder can have a record of it, such as after a copy.
fn folders_of(config: &Place, session_id: &str) -> Option<Vec<PathBuf>> {
    let mut folders: Vec<PathBuf> = records_of(config, session_id)?
        .iter()
        .filter_map(|record| config.folder_noted_as(Path::new(&read_record(config, record)?.cwd)))
        .collect();
    folders.retain(|cwd| cwd.is_absolute() && cwd.is_dir());
    Some(folders)
}

/// The folder to go on in: `near`, where the terminal is, if it has a record,
/// or that of the newest one. Claude asks whether to trust a folder for each
/// way to write it, and programs write the drive in both ways.
#[cfg(any(windows, test))]
pub(crate) fn folder_of(config: &Place, session_id: &str, near: &Path) -> Option<PathBuf> {
    let folders = folders_of(config, session_id)?;
    let near = fs::canonicalize(near).ok();
    let is_near = |folder: &&PathBuf| near.is_some() && fs::canonicalize(folder).ok() == near;
    let folder = folders.iter().find(is_near).or(folders.first())?.clone();
    let text = folder.to_str()?;
    if !cfg!(windows) || text.as_bytes().get(1) != Some(&b':') {
        return Some(folder);
    }
    let (drive, rest) = text.split_at(1);
    Some(PathBuf::from(drive.to_ascii_uppercase() + rest))
}

/// What to type into a shell in `current_dir` to go on with a session, or None
/// when Claude no longer has it.
#[cfg(any(not(windows), test))]
pub fn resume_command(
    config: &Place,
    session_id: &str,
    current_dir: Option<&Path>,
    skip_permissions: bool,
) -> Option<String> {
    let id = canonical_id(session_id)?;
    let is_here = |cwd: &PathBuf| {
        current_dir
            .is_some_and(|dir| dir == cwd || fs::canonicalize(cwd).is_ok_and(|real| dir == real))
    };
    let folders = folders_of(config, &id)?;
    let here = folders.iter().find(|cwd| is_here(cwd));
    let cwd = here.or(folders.first())?;
    let mut resume = format!("claude --resume {id}");
    if skip_permissions {
        resume.push_str(" --dangerously-skip-permissions");
    }
    // Claude finds a session only from the folder it was started in.
    Some(if here.is_some() {
        resume
    } else {
        format!("cd {} && {resume}", shell_quoted(&cwd.to_string_lossy()))
    })
}

/// More than one folder can have a record of a session; the newest comes first.
fn records_of(config: &Path, session_id: &str) -> Option<Vec<Record>> {
    let id = canonical_id(session_id)?;
    let mut records: Vec<Record> = entries(&config.join("projects"))
        .filter(|folder| folder.file_type().is_ok_and(|kind| kind.is_dir()))
        .filter_map(|folder| {
            let path = folder.path().join(format!("{id}.jsonl"));
            let metadata = fs::symlink_metadata(&path).ok()?;
            metadata.is_file().then(|| Record {
                id: id.clone(),
                path,
                folder: folder.file_name().to_string_lossy().into_owned(),
                modified: metadata.modified().unwrap_or(UNIX_EPOCH),
            })
        })
        .collect();
    records.sort_by_key(|record| std::cmp::Reverse(record.modified));
    Some(records)
}

/// One word for sh, bash, zsh and fish alike.
pub(crate) fn shell_quoted(text: &str) -> String {
    let mut quoted = String::from("'");
    for letter in text.chars() {
        // Outside the quotes a backslash means the same in all of them.
        if matches!(letter, '\'' | '\\') {
            quoted.push_str("'\\");
            quoted.push(letter);
            quoted.push('\'');
        } else {
            quoted.push(letter);
        }
    }
    quoted.push('\'');
    quoted
}

/// The session that a running Claude has open, and what it says it does.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeNow {
    pub id: String,
    /// Older versions do not tell.
    pub state: Option<ClaudeState>,
    /// Since when it does that, in milliseconds since 1970.
    pub since: Option<u64>,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ClaudeState {
    Working,
    /// It waits for an answer of the user.
    Blocked,
    Idle,
}

/// What the Claude process `process_id` has open.
pub fn session_of_process(config: &Place, process_id: i32) -> Option<ClaudeNow> {
    let path = running_file(config, process_id);
    let entry = read_running_file(&path).ok()??;
    is_claude(config, process_id, &path, &entry).then_some(ClaudeNow {
        id: entry.session_id,
        state: entry.state,
        since: entry.since,
    })
}

struct Record {
    id: String,
    path: PathBuf,
    folder: String,
    modified: SystemTime,
}

/// `project_root` as Claude names it.
fn find_records(projects: &Path, project_root: &str, now: SystemTime) -> Vec<Record> {
    let prefix: String = folder_name(project_root)
        .chars()
        .take(MAX_FOLDER_NAME)
        .collect();
    let mut records = Vec::new();
    for folder in entries(projects) {
        let name = folder.file_name().to_string_lossy().into_owned();
        // file_type() does not follow symbolic links.
        let is_below = name
            .get(..prefix.len())
            .is_some_and(|start| same_name(start, &prefix));
        if !is_below || !folder.file_type().is_ok_and(|kind| kind.is_dir()) {
            continue;
        }
        for file in entries(&folder.path()) {
            let path = file.path();
            if path.extension().and_then(|ext| ext.to_str()) != Some("jsonl") {
                continue;
            }
            let Some(id) = path
                .file_stem()
                .and_then(|stem| stem.to_str())
                .and_then(canonical_id)
            else {
                continue;
            };
            let Ok(metadata) = file.metadata() else {
                continue;
            };
            let Ok(modified) = metadata.modified() else {
                continue;
            };
            let old = now.duration_since(modified).is_ok_and(|age| age > MAX_AGE);
            if metadata.is_file() && !old {
                records.push(Record {
                    id,
                    path,
                    folder: name.clone(),
                    modified,
                });
            }
        }
    }
    records
}

fn entries(dir: &Path) -> impl Iterator<Item = fs::DirEntry> {
    fs::read_dir(dir).into_iter().flatten().flatten()
}

struct Found {
    title: Option<String>,
    cwd: String,
    branch: Option<String>,
}

/// None for a record that is not a conversation the user had in a terminal.
fn read_record(config: &Place, record: &Record) -> Option<Found> {
    let names_linux = !cfg!(windows) || config.is_linux_in_windows();
    let mut folders: Vec<String> = Vec::new();
    let (mut custom, mut agent, mut automatic, mut branch) = (None, None, None, None);
    for line in read_ends(&record.path).ok()?.split(|byte| *byte == b'\n') {
        // The first and last line of a part may be cut off.
        let Ok(Value::Object(entry)) = serde_json::from_slice::<Value>(line) else {
            continue;
        };
        let text = |key: &str| entry.get(key).and_then(Value::as_str);
        if entry.get("isSidechain").and_then(Value::as_bool) == Some(true)
            || text("entrypoint").is_some_and(|from| from.starts_with("sdk"))
        {
            return None;
        }
        match text("type") {
            Some("custom-title") => custom = text("customTitle").and_then(clean).or(custom),
            Some("agent-name") => agent = text("agentName").and_then(clean).or(agent),
            Some("ai-title") => automatic = text("aiTitle").and_then(clean).or(automatic),
            _ => {}
        }
        // Git Bash on Windows writes `/c/shop`, which no other program knows.
        if let Some(cwd) = text("cwd").filter(|cwd| names_linux || !cwd.starts_with('/')) {
            if !folders.iter().any(|known| known == cwd) {
                folders.push(cwd.to_owned());
            }
        }
        branch = text("gitBranch").and_then(clean).or(branch);
    }
    // Claude finds a session only from the folder it was started in, and the
    // conversation may have gone on in another one.
    let cwd = folders
        .iter()
        .find(|cwd| same_name(&folder_name(cwd), &record.folder))
        .or(folders.first())?
        .clone();
    if cwd.chars().any(char::is_control) {
        return None;
    }
    Some(Found {
        title: custom.or(agent).or(automatic),
        cwd,
        branch,
    })
}

fn read_ends(path: &Path) -> std::io::Result<Vec<u8>> {
    let mut file = File::open(path)?;
    let length = file.metadata()?.len();
    let mut bytes = Vec::new();
    if length <= 2 * PART_BYTES {
        file.take(2 * PART_BYTES).read_to_end(&mut bytes)?;
        return Ok(bytes);
    }
    (&mut file).take(PART_BYTES).read_to_end(&mut bytes)?;
    bytes.push(b'\n');
    file.seek(SeekFrom::Start(length - PART_BYTES))?;
    file.take(PART_BYTES).read_to_end(&mut bytes)?;
    Ok(bytes)
}

/// The name Claude gives the folder that holds the records of `path`.
fn folder_name(path: &str) -> String {
    path.encode_utf16()
        .map(|unit| match char::from_u32(unit.into()) {
            Some(letter) if letter.is_ascii_alphanumeric() => letter,
            _ => '-',
        })
        .collect()
}

fn clean(text: &str) -> Option<String> {
    clean_up_to(text, MAX_TEXT_CHARS)
}

fn clean_up_to(text: &str, limit: usize) -> Option<String> {
    let line: String = text
        .chars()
        .map(|letter| if letter.is_whitespace() { ' ' } else { letter })
        .filter(|letter| !letter.is_control() && !is_text_direction(*letter))
        .take(limit)
        .collect();
    let line = line.trim();
    (!line.is_empty()).then(|| line.to_owned())
}

/// Characters that make a text read differently from what it is.
fn is_text_direction(letter: char) -> bool {
    matches!(letter, '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

/// Only the usual form with hyphens: the id ends up in a shell command.
pub(crate) fn canonical_id(id: &str) -> Option<String> {
    let parsed = Uuid::try_parse(id).ok()?.hyphenated().to_string();
    (parsed == id.to_ascii_lowercase()).then_some(parsed)
}

struct RunningClaude {
    process_id: i32,
    session_id: String,
    /// When it began. Only with this the number still means the same program.
    started: Option<SystemTime>,
    in_terminal: bool,
    can_end: bool,
    /// In a Linux inside Windows: whether a terminal of this Terminus has it.
    is_here: Option<bool>,
}

impl RunningClaude {
    fn is_of(&self, own: i32) -> bool {
        self.is_here
            .unwrap_or_else(|| descends_from(self.process_id, own))
    }

    /// False when it is gone, or when it is somebody else's.
    #[cfg(unix)]
    fn ask_to_quit(&self) -> bool {
        self.started.is_some()
            && process_started_at(self.process_id) == self.started
            // SAFETY: kill() only takes numbers. This one belongs to a Claude;
            // 0 and below, which mean groups, never get here.
            && unsafe { libc::kill(self.process_id, libc::SIGTERM) } == 0
    }

    /// Not only out of sight: a program that cannot be looked at still runs.
    #[cfg(unix)]
    fn is_gone(&self) -> bool {
        // SAFETY: as above; signal 0 only asks whether the process exists.
        let exists = unsafe { libc::kill(self.process_id, 0) } == 0
            || std::io::Error::last_os_error().raw_os_error() != Some(libc::ESRCH);
        let started = process_started_at(self.process_id);
        !exists || (started.is_some() && started != self.started)
    }

    /// Asks it to, and looks whether it does.
    #[cfg(unix)]
    fn quits_within(&self, patience: Duration) -> bool {
        if !self.ask_to_quit() {
            return false;
        }
        let started = std::time::Instant::now();
        while !self.is_gone() {
            if started.elapsed() >= patience {
                return false;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        true
    }

    #[cfg(windows)]
    fn quits_within(&self, patience: Duration) -> bool {
        self.started
            .is_some_and(|started| quit::ask(self.process_id, started, patience))
    }
}

fn running_file(config: &Path, process_id: i32) -> PathBuf {
    config.join("sessions").join(format!("{process_id}.json"))
}

fn running_claudes(config: &Place) -> Vec<RunningClaude> {
    entries(&config.join("sessions"))
        .filter_map(|file| claude_of(config, &file.path()).ok()?)
        .collect()
}

/// The Claude that wrote a file, while it runs. An error when one runs whose
/// file cannot be read.
fn claude_of(config: &Place, path: &Path) -> std::io::Result<Option<RunningClaude>> {
    // Other files in this folder hold keys and are never opened.
    if path.extension().and_then(|ext| ext.to_str()) != Some("json") {
        return Ok(None);
    }
    let name = path.file_stem().and_then(|stem| stem.to_str());
    let process_id = name.and_then(|name| name.parse().ok());
    #[cfg(windows)]
    if let (Some(system), Some(process_id)) = (&config.wsl, process_id) {
        return claude_in_linux(system, process_id, path);
    }
    #[cfg(not(windows))]
    let _ = config;
    let Some(process_id) = process_id.filter(|id| is_claude_process(*id, path)) else {
        return Ok(None);
    };
    let certain = |start: String| began_at(process_id, &start);
    Ok(read_running_file(path)?.map(|entry| RunningClaude {
        process_id,
        session_id: entry.session_id,
        started: process_started_at(process_id),
        in_terminal: entry.in_terminal,
        // Windows asks all in its console, and that of an app is not known.
        can_end: entry.in_terminal
            && (entry.is_command || !cfg!(windows))
            && entry.started.is_some_and(certain),
        is_here: None,
    }))
}

/// Only the user ends these: nothing asks them to from outside.
#[cfg(windows)]
fn claude_in_linux(
    system: &System,
    process_id: i32,
    path: &Path,
) -> std::io::Result<Option<RunningClaude>> {
    let Some(process) = system.process(process_id)? else {
        return Ok(None);
    };
    if !is_name_of_claude(&process.name) {
        return Ok(None);
    }
    let entry = read_running_file(path)?;
    let entry = entry.filter(|entry| is_same_start(entry, &process));
    Ok(entry.map(|entry| RunningClaude {
        process_id,
        session_id: entry.session_id,
        started: None,
        in_terminal: entry.in_terminal,
        can_end: false,
        is_here: Some(system.mark_of(process_id).is_some_and(|mark| is_own(&mark))),
    }))
}

/// A later program can have the same number.
#[cfg(windows)]
fn is_same_start(entry: &RunningFile, process: &Process) -> bool {
    entry
        .started
        .as_ref()
        .map_or(true, |started| *started == process.started)
}

/// The Claude that the user has open in the terminal with this mark: the first
/// one, which can have started others.
#[cfg(windows)]
pub(crate) fn claude_in_terminal(target: &Target, mark: &str) -> Option<i32> {
    let place = Place::in_linux(target)?;
    let system = place.wsl.as_ref()?;
    entries(&place.join("sessions"))
        .filter_map(|file| {
            let path = file.path();
            if path.extension()? != "json" {
                return None;
            }
            let process_id: i32 = path.file_stem()?.to_str()?.parse().ok()?;
            let process = system.process(process_id).ok()??;
            if !is_name_of_claude(&process.name) || system.mark_of(process_id)? != mark {
                return None;
            }
            let entry = read_running_file(&path).ok()??;
            let is_it = entry.in_terminal && is_same_start(&entry, &process);
            is_it.then_some((process.started.parse::<u64>().ok()?, process_id))
        })
        .min()
        .map(|(_, process_id)| process_id)
}

/// Whether `process_id` is the Claude that wrote `entry` into `file`.
fn is_claude(config: &Place, process_id: i32, file: &Path, entry: &RunningFile) -> bool {
    #[cfg(windows)]
    if let Some(system) = &config.wsl {
        return system
            .process(process_id)
            .ok()
            .flatten()
            .is_some_and(|process| {
                is_name_of_claude(&process.name) && is_same_start(entry, &process)
            });
    }
    let _ = (config, entry);
    is_claude_process(process_id, file)
}

fn is_name_of_claude(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    ["claude", "node", "bun"]
        .iter()
        .any(|known| name.starts_with(known))
}

/// What a running Claude writes about itself.
struct RunningFile {
    session_id: String,
    /// A user has it open. Claude itself looks after the ones in the background.
    in_terminal: bool,
    /// The user typed `claude`. Editors and the desktop app start it, too.
    is_command: bool,
    /// When its process began.
    started: Option<String>,
    state: Option<ClaudeState>,
    /// What it wants of the user.
    waiting_for: Option<String>,
    since: Option<u64>,
}

/// None when it is gone or says nothing about a session.
fn read_running_file(path: &Path) -> std::io::Result<Option<RunningFile>> {
    let read = || -> std::io::Result<Value> {
        if !fs::symlink_metadata(path)?.is_file() {
            return Ok(Value::Null);
        }
        let mut bytes = Vec::new();
        File::open(path)?.take(PART_BYTES).read_to_end(&mut bytes)?;
        // A longer text that stood there before can still follow it.
        let mut values = serde_json::Deserializer::from_slice(&bytes).into_iter();
        Ok(values
            .next()
            .unwrap_or_else(|| Err(serde::de::Error::custom("nothing")))?)
    };
    let mut tries = 1;
    let entry = loop {
        match read() {
            Ok(entry) => break entry,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
            Err(error) if tries == READ_TRIES => return Err(error),
            // Claude writes it again and again; it can be half done just now.
            Err(_) => std::thread::sleep(Duration::from_millis(30)),
        }
        tries += 1;
    };
    let text = |key: &str| entry.get(key).and_then(Value::as_str);
    let Some(session_id) = text("sessionId").and_then(canonical_id) else {
        return Ok(None);
    };
    Ok(Some(RunningFile {
        session_id,
        in_terminal: text("kind") == Some("interactive"),
        is_command: text("entrypoint") == Some("cli"),
        started: text("procStart").map(str::to_owned),
        state: match text("status") {
            Some("busy") => Some(ClaudeState::Working),
            Some("waiting") => Some(ClaudeState::Blocked),
            Some("idle") => Some(ClaudeState::Idle),
            _ => None,
        },
        waiting_for: text("waitingFor").map(str::to_owned),
        since: entry.get("statusUpdatedAt").and_then(Value::as_u64),
    }))
}

/// Whether `process_id` is the Claude that wrote `file`. The file of a session
/// that crashed stays, and its number may be in use by another program by now;
/// that one started after the file was last written.
fn is_claude_process(process_id: i32, file: &Path) -> bool {
    let is_claude = process_id > 0
        && match process_name(process_id) {
            Some(name) => is_name_of_claude(&name),
            // Two of them in one conversation would be worse.
            None => hides_its_name(process_id),
        };
    let written = fs::metadata(file).and_then(|metadata| metadata.modified());
    is_claude
        && match (process_started_at(process_id), written) {
            (Some(started), Ok(written)) => started <= written + CLOCK_TOLERANCE,
            _ => true,
        }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::platform::without_verbatim_prefix;
    use serde_json::json;
    use tempfile::{tempdir, TempDir};

    const A: &str = "0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a01";
    const B: &str = "0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a02";
    const C: &str = "0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a03";

    struct Setup {
        _dir: TempDir,
        config: Place,
        root: PathBuf,
    }

    fn setup() -> Setup {
        let dir = tempdir().unwrap();
        // As Claude writes it, and as the user sees it.
        let base = without_verbatim_prefix(fs::canonicalize(dir.path()).unwrap());
        let root = base.join("shop");
        fs::create_dir_all(root.join("api")).unwrap();
        fs::create_dir_all(base.join("shop-2")).unwrap();
        fs::create_dir_all(base.join("config/projects")).unwrap();
        fs::create_dir_all(base.join("config/sessions")).unwrap();
        Setup {
            config: base.join("config").into(),
            root,
            _dir: dir,
        }
    }

    impl Setup {
        fn record(&self, cwd: &Path, name: &str, lines: &[Value]) -> PathBuf {
            let folder = self
                .config
                .join("projects")
                .join(folder_name(&cwd.to_string_lossy()));
            fs::create_dir_all(&folder).unwrap();
            let path = folder.join(format!("{name}.jsonl"));
            let mut text = json!({"type": "user", "cwd": cwd, "gitBranch": "main", "isSidechain": false, "entrypoint": "cli"}).to_string();
            for line in lines {
                text.push('\n');
                text.push_str(&line.to_string());
            }
            fs::write(&path, text).unwrap();
            path
        }

        fn project(&self) -> ProjectFolders {
            ProjectFolders::new(&self.root, &[], None)
        }

        fn ids(&self) -> Vec<String> {
            let mut ids: Vec<_> = list_sessions(&self.config, &self.project())
                .into_iter()
                .map(|session| session.id)
                .collect();
            ids.sort();
            ids
        }
    }

    #[test]
    fn lists_the_project_and_its_folders_but_not_a_similar_name() {
        let setup = setup();
        setup.record(&setup.root, A, &[]);
        setup.record(&setup.root.join("api"), B, &[]);
        setup.record(&setup.root.with_file_name("shop-2"), C, &[]);
        assert_eq!(setup.ids(), [A, B]);
    }

    #[test]
    fn leaves_out_what_belongs_to_another_project() {
        let setup = setup();
        let base = setup.root.parent().unwrap();
        let api = setup.root.join("api");
        setup.record(base, A, &[]);
        setup.record(&setup.root, B, &[]);
        setup.record(&api, C, &[]);
        let ids = |given: &Path, projects: &[PathBuf], home: Option<&Path>| {
            let project = ProjectFolders::new(given, projects, home);
            let mut ids: Vec<_> = list_sessions(&setup.config, &project)
                .into_iter()
                .map(|session| session.id)
                .collect();
            ids.sort();
            ids
        };
        let all = [base.to_path_buf(), setup.root.clone(), api.clone()];
        assert_eq!(ids(base, &[], None), [A, B, C]);
        assert_eq!(ids(base, &all, None), [A]);
        assert_eq!(ids(&setup.root, &all, None), [B]);
        assert_eq!(ids(&setup.root, &all[..2], None), [B, C]);
        assert_eq!(ids(&api, &all, None), [C]);
        // The home folder holds what the user works on, also without a project.
        assert_eq!(ids(base, &[], Some(base)), [A]);
        assert_eq!(ids(base, &[], Some(&setup.root)), [A]);
        assert_eq!(ids(&setup.root, &[], Some(base)), [B, C]);
    }

    #[test]
    fn prefers_the_last_name_the_user_gave() {
        let setup = setup();
        setup.record(
            &setup.root,
            A,
            &[
                json!({"type": "custom-title", "customTitle": "Old"}),
                json!({"type": "custom-title", "customTitle": "Refund\n\u{202e}flow"}),
                json!({"type": "ai-title", "aiTitle": "Automatic"}),
            ],
        );
        setup.record(
            &setup.root,
            B,
            &[json!({"type": "ai-title", "aiTitle": "Automatic"})],
        );
        setup.record(&setup.root, C, &[]);
        let mut found = list_sessions(&setup.config, &setup.project());
        found.sort_by(|a, b| a.id.cmp(&b.id));
        let titles: Vec<_> = found
            .iter()
            .map(|session| session.title.as_deref())
            .collect();
        assert_eq!(titles, [Some("Refund flow"), Some("Automatic"), None]);
        assert_eq!(found[0].branch.as_deref(), Some("main"));
        assert!(!found[0].running);
    }

    #[test]
    fn keeps_the_folder_it_was_started_in() {
        let setup = setup();
        let api = setup.root.join("api");
        setup.record(&setup.root, A, &[json!({"type": "user", "cwd": api})]);
        let found = list_sessions(&setup.config, &setup.project());
        assert_eq!(Path::new(&found[0].cwd), setup.root);
    }

    #[test]
    fn reads_both_ends_of_a_large_record_with_broken_lines() {
        let setup = setup();
        let path = setup.record(&setup.root, A, &[]);
        let mut text = fs::read_to_string(&path).unwrap();
        text.push_str("\n{not json\n");
        text.push_str(&json!({"type": "user", "text": "x".repeat(300_000)}).to_string());
        text.push('\n');
        text.push_str(&json!({"type": "ai-title", "aiTitle": "At the end"}).to_string());
        fs::write(&path, text).unwrap();
        let found = list_sessions(&setup.config, &setup.project());
        assert_eq!(found[0].title.as_deref(), Some("At the end"));
    }

    #[test]
    fn leaves_out_what_the_user_did_not_run_in_a_terminal() {
        let setup = setup();
        setup.record(&setup.root, A, &[json!({"isSidechain": true})]);
        setup.record(&setup.root, B, &[json!({"entrypoint": "sdk-cli"})]);
        setup.record(&setup.root, "agent-1; rm -rf ~", &[]);
        setup.record(&setup.root, &C.replace('-', ""), &[]);
        assert!(setup.ids().is_empty());
    }

    #[test]
    fn leaves_out_a_folder_that_is_gone() {
        let setup = setup();
        setup.record(&setup.root.join("deleted"), A, &[]);
        assert!(setup.ids().is_empty());
    }

    #[test]
    fn leaves_out_old_records() {
        let setup = setup();
        setup.record(&setup.root, A, &[]);
        let later = SystemTime::now() + MAX_AGE + Duration::from_secs(60);
        assert!(listed(&setup.config, &setup.project(), later, 0).is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn does_not_follow_symbolic_links() {
        let setup = setup();
        let record = setup.record(&setup.root.with_file_name("shop-2"), A, &[]);
        setup.record(&setup.root, B, &[]);
        let folder = setup
            .config
            .join("projects")
            .join(folder_name(&setup.root.to_string_lossy()));
        std::os::unix::fs::symlink(record, folder.join(format!("{C}.jsonl"))).unwrap();
        assert_eq!(setup.ids(), [B]);
    }

    #[test]
    fn resumes_from_the_folder_the_session_was_started_in() {
        let setup = setup();
        setup.record(&setup.root, A, &[]);
        let command = |id: &str, dir: Option<&Path>| resume_command(&setup.config, id, dir, false);
        assert_eq!(
            command(A, Some(&setup.root)),
            Some(format!("claude --resume {A}"))
        );
        assert_eq!(
            command(A, Some(Path::new("/"))),
            Some(format!(
                "cd {} && claude --resume {A}",
                shell_quoted(&setup.root.to_string_lossy())
            ))
        );
        assert_eq!(command(B, None), None);
        assert_eq!(command("x; rm -rf ~", None), None);
        fs::remove_dir_all(&setup.root).unwrap();
        assert_eq!(command(A, None), None);
    }

    #[test]
    fn knows_the_folder_of_a_session() {
        let setup = setup();
        setup.record(&setup.root, A, &[]);
        let elsewhere = setup.config.to_path_buf();
        let folder = |id, near: &Path| folder_of(&setup.config, id, near);
        assert_eq!(folder(A, &elsewhere), Some(setup.root.clone()));
        assert_eq!(folder(B, &elsewhere), None);
        assert_eq!(folder("x", &elsewhere), None);
        // A newer copy in another folder is for the terminals there.
        std::thread::sleep(Duration::from_millis(20));
        setup.record(&elsewhere, A, &[]);
        assert_eq!(folder(A, Path::new("/")), Some(elsewhere));
        assert_eq!(folder(A, &setup.root), Some(setup.root.clone()));
        fs::remove_dir_all(&setup.root).unwrap();
        assert_ne!(folder(A, &setup.root), Some(setup.root.clone()));
    }

    /// Terminals and editors do not agree on how to write a drive.
    #[cfg(windows)]
    #[test]
    fn finds_a_session_whatever_the_case_of_its_folder() {
        let setup = setup();
        let other_case = setup.root.to_string_lossy().to_lowercase();
        setup.record(Path::new(&other_case), A, &[]);
        assert_eq!(setup.ids(), [A]);
        let folder = folder_of(&setup.config, A, &setup.root).unwrap();
        let drive = folder.to_string_lossy().chars().next().unwrap();
        assert!(drive.is_ascii_uppercase(), "{folder:?}");
    }

    #[test]
    fn asks_for_no_permissions_only_when_told_so() {
        let setup = setup();
        setup.record(&setup.root, A, &[]);
        assert_eq!(
            resume_command(&setup.config, A, Some(&setup.root), true),
            Some(format!(
                "claude --resume {A} --dangerously-skip-permissions"
            ))
        );
    }

    /// Not a test by itself: `running_claude` starts it under another name.
    #[cfg(unix)]
    #[test]
    fn stands_for_claude() {
        if std::env::var_os("TERMINUS_STANDS_FOR_CLAUDE").is_some() {
            std::thread::sleep(Duration::from_secs(30));
        }
    }

    /// A program called "claude" that has session A open. macOS ends copies of
    /// its own programs, so it is a copy of this one.
    #[cfg(unix)]
    fn running_claude(setup: &Setup, kind: &str, ignores_the_end: bool) -> std::process::Child {
        use std::os::unix::process::CommandExt;
        let program = setup.config.join("claude");
        if !program.exists() {
            fs::copy(std::env::current_exe().unwrap(), &program).unwrap();
        }
        let mut command = std::process::Command::new(&program);
        command
            .args(["--exact", "claude::tests::stands_for_claude"])
            .env("TERMINUS_STANDS_FOR_CLAUDE", "1")
            .stdout(std::process::Stdio::null());
        if ignores_the_end {
            // SAFETY: signal() may be called between fork and exec.
            unsafe {
                command.pre_exec(|| {
                    libc::signal(libc::SIGTERM, libc::SIG_IGN);
                    Ok(())
                });
            }
        }
        let child = command.spawn().unwrap();
        let started = std::time::Instant::now();
        while process_name(child.id() as i32).as_deref() != Some("claude") {
            assert!(started.elapsed() < Duration::from_secs(20));
            std::thread::sleep(Duration::from_millis(5));
        }
        write_running_file(setup, child.id(), kind, &start_of(child.id()));
        child
    }

    #[cfg(unix)]
    fn write_running_file(setup: &Setup, process_id: u32, kind: &str, started: &str) {
        fs::write(
            setup.config.join(format!("sessions/{process_id}.json")),
            json!({"sessionId": A, "kind": kind, "procStart": started}).to_string(),
        )
        .unwrap();
    }

    /// As Claude Code notes it.
    #[cfg(unix)]
    fn start_of(process_id: u32) -> String {
        let output = std::process::Command::new("ps")
            .args(["-o", "lstart=", "-p", &process_id.to_string()])
            .envs([("TZ", "UTC"), ("LC_ALL", "C")])
            .output()
            .unwrap();
        String::from_utf8(output.stdout).unwrap().trim().to_owned()
    }

    /// As another program would see what this test started.
    #[cfg(unix)]
    fn seen_from_outside(setup: &Setup) -> ClaudeSession {
        let mut found = listed(&setup.config, &setup.project(), SystemTime::now(), 0);
        assert_eq!(found.len(), 1);
        found.remove(0).0
    }

    #[cfg(unix)]
    fn end_from_outside(setup: &Setup, patience: Duration) -> bool {
        end_session_outside(&setup.config, A, patience, 0)
    }

    #[cfg(unix)]
    #[test]
    fn ends_a_session_that_is_open_in_a_terminal() {
        use std::os::unix::process::ExitStatusExt;
        let setup = setup();
        setup.record(&setup.root, A, &[]);
        let mut child = running_claude(&setup, "interactive", false);
        let session = seen_from_outside(&setup);
        assert!(session.running && session.movable);
        // Collects it, as the shell of a terminal does.
        let shell = std::thread::spawn(move || child.wait().unwrap());
        assert!(end_from_outside(&setup, Duration::from_secs(5)));
        assert_eq!(shell.join().unwrap().signal(), Some(libc::SIGTERM));
        assert!(!is_running(&setup.config, A));
        // Nobody has it open, so nothing is in the way.
        assert!(end_from_outside(&setup, Duration::ZERO));
        assert!(!end_session(&setup.config, "x", Duration::ZERO));
    }

    #[cfg(unix)]
    #[test]
    fn says_when_a_session_could_not_be_ended() {
        let setup = setup();
        let mut child = running_claude(&setup, "interactive", true);
        assert!(!end_from_outside(&setup, Duration::from_millis(200)));
        assert!(child.try_wait().unwrap().is_none());
        child.kill().unwrap();
        child.wait().unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn leaves_sessions_alone_that_it_should_not_end() {
        let setup = setup();
        setup.record(&setup.root, A, &[]);
        let mut child = running_claude(&setup, "interactive", false);
        // This program started it, as it does with those in its terminals.
        assert!(list_sessions(&setup.config, &setup.project()).is_empty());
        assert!(!end_session(&setup.config, A, Duration::ZERO));

        let refused = |why: &str| {
            let session = seen_from_outside(&setup);
            assert!(session.running && !session.movable, "{why}");
            assert!(!session.close_there, "{why}");
            assert!(!end_from_outside(&setup, Duration::ZERO), "{why}");
        };
        let started = start_of(child.id());
        write_running_file(&setup, child.id(), "bg", &started);
        refused("Claude runs it in the background");
        for other in ["Tue Dec 22 06:00:08 2026", ""] {
            write_running_file(&setup, child.id(), "interactive", other);
            refused("the program may be a later one with the same number");
        }
        write_running_file(&setup, child.id(), "interactive", &started);
        let mut second = running_claude(&setup, "interactive", false);
        refused("it is open twice");
        std::thread::sleep(Duration::from_millis(100));
        for child in [&mut child, &mut second] {
            assert!(child.try_wait().unwrap().is_none());
            child.kill().unwrap();
            child.wait().unwrap();
        }
    }

    #[test]
    fn waits_for_a_file_that_is_being_written() {
        let setup = setup();
        let file = setup.config.join("sessions/1.json");
        fs::write(&file, "").unwrap();
        std::thread::scope(|scope| {
            scope.spawn(|| {
                std::thread::sleep(Duration::from_millis(10));
                fs::write(&file, json!({"sessionId": A}).to_string()).unwrap();
            });
            let entry = read_running_file(&file).unwrap().unwrap();
            assert_eq!(entry.session_id, A);
        });
        for unfinished in ["", "{"] {
            fs::write(&file, unfinished).unwrap();
            assert!(read_running_file(&file).is_err());
        }
        fs::write(&file, format!("{}\"}}", json!({"sessionId": B}))).unwrap();
        assert_eq!(read_running_file(&file).unwrap().unwrap().session_id, B);
        fs::remove_file(&file).unwrap();
        assert!(read_running_file(&file).unwrap().is_none());
    }

    #[test]
    fn reads_the_name_of_a_session_from_a_part_that_ends_within_a_letter() {
        let setup = setup();
        let file = setup.config.join("sessions/1.json");
        let start = format!("{{\"sessionId\": \"{A}\", \"more\": \"");
        let filled = "a".repeat(PART_BYTES as usize - start.len() - 1);
        fs::write(&file, format!("{start}{filled}ğğ")).unwrap();
        assert_eq!(named_session(&file).as_deref(), Some(A));
    }

    #[cfg(unix)]
    #[test]
    fn a_folder_name_never_becomes_a_command() {
        let name = r#"it's $(id) `id` "q" \ \' ; & end"#;
        let output = std::process::Command::new("/bin/sh")
            .arg("-c")
            .arg(format!("printf %s {}", shell_quoted(name)))
            .output()
            .unwrap();
        assert_eq!(String::from_utf8_lossy(&output.stdout), name);
    }

    #[test]
    fn a_session_of_an_ended_or_other_process_is_not_running() {
        let setup = setup();
        let sessions = setup.config.join("sessions");
        let entry = json!({"sessionId": A}).to_string();
        // This test itself is a living process that is not Claude.
        let own = std::process::id() as i32;
        for process_id in [own, i32::MAX] {
            fs::write(sessions.join(format!("{process_id}.json")), &entry).unwrap();
            assert_eq!(session_of_process(&setup.config, process_id), None);
        }
        assert!(!is_running(&setup.config, A));
        let file = sessions.join(format!("{own}.json"));
        let entry = read_running_file(&file).unwrap().unwrap();
        assert_eq!((entry.session_id.as_str(), entry.in_terminal), (A, false));
    }

    #[test]
    fn reads_what_a_running_claude_does() {
        let setup = setup();
        let file = setup.config.join("sessions/7.json");
        let read = |status: &str| {
            let entry =
                json!({"sessionId": A, "status": status, "statusUpdatedAt": 1_798_022_709_918_u64});
            fs::write(&file, entry.to_string()).unwrap();
            let entry = read_running_file(&file).unwrap().unwrap();
            (entry.state, entry.since)
        };
        let since = Some(1_798_022_709_918);
        assert_eq!(read("busy"), (Some(ClaudeState::Working), since));
        assert_eq!(read("waiting"), (Some(ClaudeState::Blocked), since));
        assert_eq!(read("idle"), (Some(ClaudeState::Idle), since));
        assert_eq!(read("something new"), (None, since));
    }

    #[cfg(unix)]
    #[test]
    fn finds_the_session_of_a_running_claude() {
        let setup = setup();
        let mut child = running_claude(&setup, "interactive", false);
        let process_id = child.id() as i32;
        let found = session_of_process(&setup.config, process_id);
        let running = is_running(&setup.config, A);
        let file = setup.config.join(format!("sessions/{process_id}.json"));
        fs::write(&file, "{\"sessionId\": ").unwrap();
        let unreadable = is_running(&setup.config, A);
        fs::write(&file, format!("{{\"sessionId\": \"{B}\", new form")).unwrap();
        let of_another = [A, B].map(|id| is_running(&setup.config, id));
        File::options()
            .append(true)
            .open(file)
            .and_then(|file| file.set_modified(SystemTime::now() - Duration::from_secs(3600)))
            .unwrap();
        let reused = is_running(&setup.config, A);
        child.kill().unwrap();
        child.wait().unwrap();
        // Older versions do not say what they do.
        let unknown = ClaudeNow {
            id: A.into(),
            state: None,
            since: None,
        };
        assert_eq!(found, Some(unknown));
        assert!(running);
        assert!(!reused, "a later program with the same number");
        assert!(unreadable, "it may be this one");
        assert_eq!(of_another, [false, true]);
        assert!(!is_running(&setup.config, A));
    }

    #[cfg(unix)]
    #[test]
    fn a_link_to_another_folder_is_not_inside_the_project() {
        let setup = setup();
        let link = setup.root.join("link");
        std::os::unix::fs::symlink(setup.root.with_file_name("shop-2"), &link).unwrap();
        setup.record(&link, A, &[]);
        setup.record(&setup.root, B, &[]);
        assert_eq!(setup.ids(), [B]);
    }

    #[test]
    fn prefers_the_record_of_the_current_folder_and_then_the_newest() {
        let setup = setup();
        let api = setup.root.join("api");
        let old = setup.record(&setup.root, A, &[]);
        setup.record(&api, A, &[]);
        let earlier = SystemTime::now() - Duration::from_secs(3600);
        File::options()
            .append(true)
            .open(old)
            .and_then(|file| file.set_modified(earlier))
            .unwrap();
        let command = |dir: &Path| resume_command(&setup.config, A, Some(dir), false).unwrap();
        assert_eq!(command(&setup.root), format!("claude --resume {A}"));
        assert_eq!(command(&api), format!("claude --resume {A}"));
        let folder = shell_quoted(&api.to_string_lossy());
        assert!(command(Path::new("/")).starts_with(&format!("cd {folder} ")));
    }

    #[cfg(unix)]
    #[test]
    fn follows_the_environment_of_the_terminal() {
        let setup = setup();
        let home = setup.root.join("home");
        fs::create_dir_all(home.join(".claude/projects")).unwrap();
        let env = |config: Option<&Path>| {
            let config = config.map(|dir| dir.to_string_lossy().into_owned());
            let home = home.to_string_lossy().into_owned();
            move |key: &str| match key {
                "CLAUDE_CONFIG_DIR" => config.clone(),
                "HOME" => Some(home.clone()),
                _ => None,
            }
        };
        assert_eq!(config_dir(env(None)), Some(home.join(".claude")));
        assert_eq!(
            config_dir(env(Some(&setup.config))),
            Some(setup.config.to_path_buf())
        );
        assert_eq!(config_dir(env(Some(Path::new("/nowhere")))), None);
    }
}
