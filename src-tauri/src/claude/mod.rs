//! Reads which Claude Code sessions exist, so that they can be continued in a
//! terminal. Only the id, name, folder and branch are taken from the records;
//! nothing of a conversation leaves this module, and nothing is written.

use std::collections::HashSet;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::Value;
use uuid::Uuid;

use crate::pty::{process_name, process_started_at};

/// Records can be hundreds of megabytes; what is needed is at both ends.
const PART_BYTES: u64 = 64 * 1024;
const MAX_AGE: Duration = Duration::from_secs(30 * 24 * 60 * 60);
const MAX_SESSIONS: usize = 200;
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
pub fn config_dir(env: impl Fn(&str) -> Option<String>) -> Option<PathBuf> {
    // Resuming types a command that is written for Unix shells.
    if cfg!(windows) {
        return None;
    }
    let set = |key: &str| env(key).filter(|value| !value.trim().is_empty());
    let dir = match set("CLAUDE_CONFIG_DIR") {
        Some(dir) => PathBuf::from(dir),
        None => PathBuf::from(set("HOME")?).join(".claude"),
    };
    (dir.is_absolute() && dir.join("projects").is_dir()).then_some(dir)
}

/// The sessions started in `project_root` or a folder inside it, newest first.
pub fn list_sessions(config: &Path, project_root: &Path) -> Vec<ClaudeSession> {
    list_sessions_at(config, project_root, SystemTime::now())
}

fn list_sessions_at(config: &Path, project_root: &Path, now: SystemTime) -> Vec<ClaudeSession> {
    let running = running_ids(config);
    let mut records = find_records(&config.join("projects"), project_root, now);
    records.sort_by_key(|record| std::cmp::Reverse(record.modified));
    let mut seen = HashSet::new();
    let root = fs::canonicalize(project_root).unwrap_or_else(|_| project_root.to_path_buf());
    records
        .into_iter()
        .filter_map(|record| {
            let found = read_record(&record)?;
            // The folder may be a link to somewhere else.
            let cwd = fs::canonicalize(&found.cwd).ok()?;
            let inside = cwd.is_dir() && cwd.starts_with(&root);
            (inside && seen.insert(record.id.clone())).then(|| ClaudeSession {
                running: running.contains(&record.id),
                id: record.id,
                title: found.title,
                cwd: found.cwd,
                branch: found.branch,
                updated_at: record
                    .modified
                    .duration_since(UNIX_EPOCH)
                    .map_or(0, |age| age.as_millis() as u64),
            })
        })
        .take(MAX_SESSIONS)
        .collect()
}

pub fn is_running(config: &Path, session_id: &str) -> bool {
    canonical_id(session_id).is_some_and(|id| running_ids(config).contains(&id))
}

/// What to type into a shell in `current_dir` to go on with a session, or None
/// when Claude no longer has it.
pub fn resume_command(
    config: &Path,
    session_id: &str,
    current_dir: Option<&Path>,
) -> Option<String> {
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
    let is_here = |cwd: &PathBuf| {
        current_dir
            .is_some_and(|dir| dir == cwd || fs::canonicalize(cwd).is_ok_and(|real| dir == real))
    };
    let folders: Vec<PathBuf> = records
        .iter()
        .filter_map(|record| Some(PathBuf::from(read_record(record)?.cwd)))
        .filter(|cwd| cwd.is_absolute() && cwd.is_dir())
        .collect();
    // More than one folder can have a record of it, such as after a copy.
    let here = folders.iter().find(|cwd| is_here(cwd));
    let cwd = here.or(folders.first())?;
    let resume = format!("claude --resume {id}");
    // Claude finds a session only from the folder it was started in.
    Some(if here.is_some() {
        resume
    } else {
        format!("cd {} && {resume}", shell_quoted(&cwd.to_string_lossy()))
    })
}

/// One word for sh, bash, zsh and fish alike.
fn shell_quoted(text: &str) -> String {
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

/// The session that the Claude process `process_id` has open.
pub fn session_of_process(config: &Path, process_id: i32) -> Option<String> {
    let path = config.join("sessions").join(format!("{process_id}.json"));
    read_running_file(&path).filter(|_| is_claude_process(process_id, &path))
}

struct Record {
    id: String,
    path: PathBuf,
    folder: String,
    modified: SystemTime,
}

fn find_records(projects: &Path, project_root: &Path, now: SystemTime) -> Vec<Record> {
    let prefix: String = folder_name(&project_root.to_string_lossy())
        .chars()
        .take(MAX_FOLDER_NAME)
        .collect();
    let mut records = Vec::new();
    for folder in entries(projects) {
        let name = folder.file_name().to_string_lossy().into_owned();
        // file_type() does not follow symbolic links.
        if !name.starts_with(&prefix) || !folder.file_type().is_ok_and(|kind| kind.is_dir()) {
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
fn read_record(record: &Record) -> Option<Found> {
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
        if let Some(cwd) = text("cwd") {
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
        .find(|cwd| folder_name(cwd) == record.folder)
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
    let line: String = text
        .chars()
        .map(|letter| if letter.is_whitespace() { ' ' } else { letter })
        .filter(|letter| !letter.is_control() && !is_text_direction(*letter))
        .take(MAX_TEXT_CHARS)
        .collect();
    let line = line.trim();
    (!line.is_empty()).then(|| line.to_owned())
}

/// Characters that make a text read differently from what it is.
fn is_text_direction(letter: char) -> bool {
    matches!(letter, '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

/// Only the usual form with hyphens: the id ends up in a shell command.
fn canonical_id(id: &str) -> Option<String> {
    let parsed = Uuid::try_parse(id).ok()?.hyphenated().to_string();
    (parsed == id.to_ascii_lowercase()).then_some(parsed)
}

fn running_ids(config: &Path) -> HashSet<String> {
    entries(&config.join("sessions"))
        .filter_map(|file| {
            let path = file.path();
            // Other files in this folder hold keys and are never opened.
            if path.extension().and_then(|ext| ext.to_str()) != Some("json") {
                return None;
            }
            let process_id = path.file_stem()?.to_str()?.parse().ok()?;
            is_claude_process(process_id, &path)
                .then(|| read_running_file(&path))
                .flatten()
        })
        .collect()
}

fn read_running_file(path: &Path) -> Option<String> {
    if !fs::symlink_metadata(path).ok()?.is_file() {
        return None;
    }
    let mut bytes = Vec::new();
    File::open(path)
        .ok()?
        .take(PART_BYTES)
        .read_to_end(&mut bytes)
        .ok()?;
    let entry: Value = serde_json::from_slice(&bytes).ok()?;
    canonical_id(entry.get("sessionId")?.as_str()?)
}

/// Whether `process_id` is the Claude that wrote `file`. The file of a session
/// that crashed stays, and its number may be in use by another program by now;
/// that one started after the file was last written.
fn is_claude_process(process_id: i32, file: &Path) -> bool {
    let is_claude = process_id > 0
        && process_name(process_id).is_some_and(|name| {
            let name = name.to_ascii_lowercase();
            ["claude", "node", "bun"]
                .iter()
                .any(|known| name.starts_with(known))
        });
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
    use serde_json::json;
    use tempfile::{tempdir, TempDir};

    const A: &str = "0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a01";
    const B: &str = "0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a02";
    const C: &str = "0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a03";

    struct Setup {
        _dir: TempDir,
        config: PathBuf,
        root: PathBuf,
    }

    fn setup() -> Setup {
        let dir = tempdir().unwrap();
        let base = fs::canonicalize(dir.path()).unwrap();
        let root = base.join("shop");
        fs::create_dir_all(root.join("api")).unwrap();
        fs::create_dir_all(base.join("shop-2")).unwrap();
        fs::create_dir_all(base.join("config/projects")).unwrap();
        fs::create_dir_all(base.join("config/sessions")).unwrap();
        Setup {
            config: base.join("config"),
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

        fn ids(&self) -> Vec<String> {
            let mut ids: Vec<_> = list_sessions(&self.config, &self.root)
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
        let mut found = list_sessions(&setup.config, &setup.root);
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
        let found = list_sessions(&setup.config, &setup.root);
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
        let found = list_sessions(&setup.config, &setup.root);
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
        assert!(list_sessions_at(&setup.config, &setup.root, later).is_empty());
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
        let command = |id: &str, dir: Option<&Path>| resume_command(&setup.config, id, dir);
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
        assert_eq!(
            read_running_file(&sessions.join(format!("{own}.json"))).as_deref(),
            Some(A)
        );
    }

    #[cfg(unix)]
    #[test]
    fn finds_the_session_of_a_running_claude() {
        let setup = setup();
        let program = setup.config.join("claude");
        fs::copy("/bin/sleep", &program).unwrap();
        let Ok(mut child) = std::process::Command::new(&program).arg("20").spawn() else {
            return;
        };
        let process_id = child.id() as i32;
        fs::write(
            setup.config.join(format!("sessions/{process_id}.json")),
            json!({"sessionId": A}).to_string(),
        )
        .unwrap();
        let name = (0..50).find_map(|_| {
            std::thread::sleep(Duration::from_millis(20));
            process_name(process_id).filter(|name| name == "claude")
        });
        let found = session_of_process(&setup.config, process_id);
        let running = is_running(&setup.config, A);
        File::options()
            .append(true)
            .open(setup.config.join(format!("sessions/{process_id}.json")))
            .and_then(|file| file.set_modified(SystemTime::now() - Duration::from_secs(3600)))
            .unwrap();
        let reused = is_running(&setup.config, A);
        child.kill().unwrap();
        child.wait().unwrap();
        assert_eq!(name.as_deref(), Some("claude"));
        assert_eq!(found.as_deref(), Some(A));
        assert!(running);
        assert!(!reused, "a later program with the same number");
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
        let command = |dir: &Path| resume_command(&setup.config, A, Some(dir)).unwrap();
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
            Some(setup.config.clone())
        );
        assert_eq!(config_dir(env(Some(Path::new("/nowhere")))), None);
    }
}
