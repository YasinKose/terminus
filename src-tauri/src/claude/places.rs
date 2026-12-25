//! Where a Claude works. It can go to another folder, or change files in one
//! without going there, while the shell that it runs in stays where it is.

use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use serde::Deserialize;

use super::digest::lines_in;
use super::{folder_name, records_of, Place, Record};
use crate::platform::same_name;

/// Records can be hundreds of megabytes; only the newest places matter.
const TAIL_BYTES: u64 = 4 * 1024 * 1024;
const MAX_PLACES: usize = 24;

#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct WorkPlaces {
    /// The folder that Claude is in.
    pub folder: Option<PathBuf>,
    /// That and the folders of the files it changed, the newest first.
    pub touched: Vec<PathBuf>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    cwd: Option<PathBuf>,
    #[serde(default)]
    is_sidechain: bool,
    message: Option<Message>,
}

#[derive(Deserialize)]
struct Message {
    content: Option<Content>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Content {
    Parts(Vec<Part>),
    /// Text, which names no file that was changed.
    #[allow(dead_code)]
    Other(serde::de::IgnoredAny),
}

#[derive(Deserialize)]
struct Part {
    #[serde(rename = "type")]
    kind: Option<String>,
    name: Option<String>,
    input: Option<Input>,
    id: Option<String>,
    tool_use_id: Option<String>,
    is_error: Option<bool>,
}

#[derive(Deserialize)]
struct Input {
    file_path: Option<PathBuf>,
    notebook_path: Option<PathBuf>,
}

/// Nothing when there is no record of the session `id`.
pub fn work_places(config: &Place, id: &str) -> WorkPlaces {
    let records = records_of(config, id).unwrap_or_default();
    let newest = records.first().map(|record| places_in(config, record));
    newest.unwrap_or_default()
}

/// The same for a session that has ended, as long as its shell is still in the
/// folder where the session was started. Any of the `configs` can have its
/// record.
pub fn last_work_places(configs: &[Place], id: &str, shell: &Path) -> WorkPlaces {
    let places = configs.iter().find_map(|config| {
        let started_in = folder_name(&config.to_claude(shell)?);
        let records = records_of(config, id)?;
        let mut records = records.iter();
        let record = records.find(|record| same_name(&record.folder, &started_in))?;
        Some(places_in(config, record))
    });
    places.unwrap_or_default()
}

fn places_in(config: &Place, record: &Record) -> WorkPlaces {
    read(config, &record.path, TAIL_BYTES).unwrap_or_default()
}

fn read(config: &Place, path: &Path, tail: u64) -> std::io::Result<WorkPlaces> {
    let mut file = File::open(path)?;
    let length = file.metadata()?.len();
    file.seek(SeekFrom::Start(length.saturating_sub(tail)))?;
    let mut reading = Reading {
        config,
        places: WorkPlaces::default(),
        asked: HashMap::new(),
    };
    // The end can be written right now.
    lines_in(file.take(tail), || true, |line| reading.note(line))?;
    let mut places = reading.places;
    places.touched.reverse();
    Ok(places)
}

struct Reading<'a> {
    config: &'a Place,
    places: WorkPlaces,
    /// The folders of the changes that Claude has asked for, by the name of the
    /// request. The user can still say no, or it can fail.
    asked: HashMap<String, PathBuf>,
}

impl Reading<'_> {
    fn note(&mut self, line: &[u8]) {
        let Ok(entry) = serde_json::from_slice::<Entry>(line) else {
            return;
        };
        if entry.is_sidechain {
            return;
        }
        if let Some(folder) = entry.cwd.and_then(|folder| self.folder(&folder)) {
            if self.places.folder.as_ref() != Some(&folder) {
                self.places.touch(folder.clone());
                self.places.folder = Some(folder);
            }
        }
        let Some(Content::Parts(parts)) = entry.message.and_then(|message| message.content) else {
            return;
        };
        for part in parts {
            match part.kind.as_deref() {
                Some("tool_use") => self.asked.extend(self.change_in(part)),
                Some("tool_result") => {
                    let folder = part.tool_use_id.and_then(|id| self.asked.remove(&id));
                    let is_done = part.is_error != Some(true);
                    if let Some(folder) = folder.filter(|_| is_done) {
                        self.places.touch(folder);
                    }
                }
                _ => {}
            }
        }
    }
}

impl Reading<'_> {
    /// As this computer names it.
    fn folder(&self, noted: &Path) -> Option<PathBuf> {
        let folder = self.config.folder_noted_as(noted)?;
        folder.is_absolute().then_some(folder)
    }

    /// The name of a request to change a file, and the folder of that file.
    fn change_in(&self, request: Part) -> Option<(String, PathBuf)> {
        let changes = matches!(
            request.name.as_deref()?,
            "Edit" | "MultiEdit" | "Write" | "NotebookEdit"
        );
        let input = request.input.filter(|_| changes)?;
        let file = input.file_path.or(input.notebook_path)?;
        Some((request.id?, self.folder(file.parent()?)?))
    }
}

impl WorkPlaces {
    /// The newest is the last one, as long as it reads.
    fn touch(&mut self, folder: PathBuf) {
        self.touched.retain(|known| *known != folder);
        if self.touched.len() == MAX_PLACES {
            self.touched.remove(0);
        }
        self.touched.push(folder);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use std::fs;

    const ID: &str = "0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a01";
    #[cfg(not(windows))]
    const ROOT: &str = "/work";
    #[cfg(windows)]
    const ROOT: &str = "C:/work";

    fn at(place: &str) -> PathBuf {
        Path::new(ROOT).join(place)
    }

    fn asked(name: &str, file: &str) -> Value {
        json!({"type": "assistant", "cwd": at("shop"), "message": {"content": [
            {"type": "text", "text": "I change it"},
            {"type": "tool_use", "id": file, "name": name,
             "input": {"file_path": at(file), "old_string": "a"}},
        ]}})
    }

    fn answered(file: &str, more: Value) -> Value {
        let mut result = json!({"type": "tool_result", "tool_use_id": file, "content": "ok"});
        let more = more.as_object().unwrap().clone();
        result.as_object_mut().unwrap().extend(more);
        json!({"type": "user", "message": {"content": [result]}})
    }

    fn tool(name: &str, file: &str) -> [Value; 2] {
        [asked(name, file), answered(file, json!({}))]
    }

    fn record(lines: &[Value]) -> tempfile::TempDir {
        let config = tempfile::tempdir().unwrap();
        let name = folder_name(&at("shop").to_string_lossy());
        let folder = config.path().join("projects").join(name);
        fs::create_dir_all(&folder).unwrap();
        let text: String = lines.iter().map(|line| format!("{line}\n")).collect();
        fs::write(folder.join(format!("{ID}.jsonl")), text).unwrap();
        config
    }

    fn place(dir: &tempfile::TempDir) -> Place {
        dir.path().to_path_buf().into()
    }

    fn places_of(lines: &[Value]) -> WorkPlaces {
        work_places(&place(&record(lines)), ID)
    }

    #[test]
    fn names_the_folder_and_what_was_changed_last() {
        let go = json!({"type": "user", "cwd": at("shop"), "message": {"content": "Go"}});
        let lines = [
            &[go][..],
            &tool("Edit", "shop/src/a.rs"),
            &tool("Write", "trees/fix/src/b.rs"),
            &tool("Read", "elsewhere/c.rs"),
        ];
        let places = places_of(&lines.concat());
        assert_eq!(places.folder, Some(at("shop")));
        assert_eq!(
            places.touched,
            [at("trees/fix/src"), at("shop/src"), at("shop")]
        );
    }

    #[test]
    fn a_change_counts_once_it_is_made() {
        let failed = "trees/refused/a.rs";
        let places = places_of(&[
            asked("Edit", failed),
            asked("Edit", "trees/fix/a.rs"),
            asked("Write", "trees/later/b.rs"),
            answered("trees/fix/a.rs", json!({"is_error": false})),
            answered(failed, json!({"is_error": true})),
            answered("trees/unknown/c.rs", json!({})),
        ]);
        assert_eq!(places.touched, [at("trees/fix"), at("shop")]);
    }

    #[test]
    fn a_folder_counts_again_when_claude_goes_there() {
        let moved = [
            json!({"type": "user", "cwd": at("trees/new")}),
            json!({"type": "user", "cwd": at("shop"), "isSidechain": true}),
            json!({"type": "user", "cwd": "not/absolute"}),
        ];
        let places = places_of(&[&tool("Edit", "trees/fix/a.rs")[..], &moved].concat());
        assert_eq!(places.folder, Some(at("trees/new")));
        assert_eq!(places.touched[0], at("trees/new"));
    }

    #[test]
    fn the_work_counts_after_the_session_until_its_shell_goes_away() {
        let config = record(&tool("Edit", "trees/fix/a.rs"));
        let nothing = tempfile::tempdir().unwrap();
        let after = last_work_places(&[place(&nothing), place(&config)], ID, &at("shop"));
        assert_eq!(after.touched[0], at("trees/fix"));
        let gone = last_work_places(&[place(&config)], ID, &at("trees/new"));
        assert_eq!(gone, WorkPlaces::default());
    }

    #[test]
    fn a_session_without_a_record_has_no_places() {
        let nowhere = work_places(&PathBuf::from("/nowhere/at.all").into(), ID);
        assert_eq!(nowhere, WorkPlaces::default());
    }
}
