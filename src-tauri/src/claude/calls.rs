//! What Claude calls the user for with its tool PushNotification. Claude Code
//! writes that only to the terminals that it knows. It says that it was sent in
//! any other as well, where nothing comes. Its record holds it in both cases.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use memchr::{memmem, memrchr};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::digest::milliseconds;
use super::{records_of, MAX_TEXT_CHARS};

/// Records can be hundreds of megabytes, and are looked at every few seconds.
const TAIL_BYTES: u64 = 4 * 1024 * 1024;
const MAX_KNOWN: usize = 32;
/// More than one can come between two looks.
const MAX_CALLS: usize = 5;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Call {
    pub text: String,
    /// In milliseconds since 1970.
    pub at: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    #[serde(default)]
    is_sidechain: bool,
    timestamp: Option<String>,
    /// What the tool gave back; each has its own form.
    tool_use_result: Option<Value>,
}

/// How far a record was read, and the last calls in it.
struct Known {
    path: PathBuf,
    read: u64,
    calls: Vec<Call>,
}

static KNOWN: Mutex<Vec<Known>> = Mutex::new(Vec::new());

/// The last ones in the session `id` for which the user was not at the terminal.
pub fn last_calls(config: &Path, id: &str) -> Vec<Call> {
    let newest = records_of(config, id).and_then(|all| all.into_iter().next());
    let Some(path) = newest.map(|record| record.path) else {
        return Vec::new();
    };
    let known = {
        let mut all = KNOWN.lock().expect("known calls");
        let place = all.iter().position(|known| known.path == path);
        place.map(|place| all.remove(place))
    };
    let known = known.unwrap_or(Known {
        path,
        read: 0,
        calls: Vec::new(),
    });
    // As far as it can be read; the rest comes with the next look.
    let known = go_on(&known).unwrap_or(known);
    let calls = known.calls.clone();
    let mut all = KNOWN.lock().expect("known calls");
    // Another terminal can have looked at the same time.
    all.retain(|other| other.path != known.path);
    let too_many = (all.len() + 1).saturating_sub(MAX_KNOWN);
    all.drain(..too_many);
    all.push(known);
    calls
}

/// None when nothing was written since.
fn go_on(known: &Known) -> Option<Known> {
    let mut file = File::open(&known.path).ok()?;
    let length = file.metadata().ok()?.len();
    if length == known.read {
        return None;
    }
    let (from, mut calls) = if known.read == 0 || length < known.read {
        (length.saturating_sub(TAIL_BYTES), Vec::new())
    } else {
        (known.read, known.calls.clone())
    };
    let mut part = Vec::new();
    file.seek(SeekFrom::Start(from)).ok()?;
    file.take(length - from).read_to_end(&mut part).ok()?;
    // The last line may be written right now.
    let whole = memrchr(b'\n', &part).map_or(0, |end| end + 1);
    calls.extend(
        part[..whole]
            .split(|byte| *byte == b'\n')
            .filter_map(call_in),
    );
    calls.drain(..calls.len().saturating_sub(MAX_CALLS));
    Some(Known {
        path: known.path.clone(),
        read: from + whole as u64,
        calls,
    })
}

fn call_in(line: &[u8]) -> Option<Call> {
    memmem::find(line, br#""localSent":true"#)?;
    let entry: Entry = serde_json::from_slice(line).ok()?;
    let sent = entry.tool_use_result.filter(|_| !entry.is_sidechain)?;
    if sent["localSent"] != true {
        return None;
    }
    let text = sent["message"].as_str()?.trim();
    let at = sent["sentAt"].as_str().or(entry.timestamp.as_deref());
    (!text.is_empty()).then_some(Call {
        text: text.chars().take(MAX_TEXT_CHARS).collect(),
        at: at.and_then(milliseconds)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;
    use std::io::Write;
    use tempfile::tempdir;

    const ID: &str = "0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a01";
    /// 2026-12-24T12:10:16.244Z
    const AT: u64 = 1_798_114_216_244;

    fn sent(text: &str, second: u32, local: bool) -> Value {
        json!({"type": "user", "isSidechain": false,
            "timestamp": format!("2026-12-24T12:10:{second}.999Z"),
            "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "t",
                "content": "Terminal notification sent."}]},
            "toolUseResult": {"message": text, "pushSent": false, "localSent": local,
                "sentAt": format!("2026-12-24T12:10:{second}.244Z")}})
    }

    fn call(text: &str, at: u64) -> Call {
        let text = text.to_owned();
        Call { text, at }
    }

    fn record(lines: &[Value]) -> (tempfile::TempDir, PathBuf) {
        let config = tempdir().unwrap();
        let folder = config.path().join("projects/-shop");
        fs::create_dir_all(&folder).unwrap();
        let path = folder.join(format!("{ID}.jsonl"));
        fs::write(&path, "").unwrap();
        lines
            .iter()
            .for_each(|line| add(&path, &format!("{line}\n")));
        (config, path)
    }

    fn add(path: &Path, text: &str) {
        let mut file = File::options().append(true).open(path).unwrap();
        file.write_all(text.as_bytes()).unwrap();
    }

    fn filler() -> String {
        format!("{{\"x\":\"{}\"}}\n", "x".repeat(1000)).repeat(5000)
    }

    #[test]
    fn finds_the_messages_that_the_user_did_not_see() {
        let mut from_a_helper = sent("Not from here", 40, true);
        from_a_helper["isSidechain"] = true.into();
        let quoted = json!({"type": "user", "timestamp": "2026-12-24T12:10:50.000Z",
            "message": {"content": sent("Only quoted", 50, true).to_string()},
            "toolUseResult": "Error: \"localSent\":true"});
        let (config, _) = record(&[
            sent("The build failed", 11, true),
            sent(" 2 tests are left ", 16, true),
            sent("You were there", 30, false),
            from_a_helper,
            quoted,
        ]);
        assert_eq!(
            last_calls(config.path(), ID),
            [
                call("The build failed", AT - 5000),
                call("2 tests are left", AT)
            ]
        );
        for unknown in ["../x", "0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a02"] {
            assert_eq!(last_calls(config.path(), unknown), []);
        }
    }

    #[test]
    fn goes_on_where_it_was_with_whole_lines_only() {
        let (config, path) = record(&[]);
        let look = || last_calls(config.path(), ID);
        assert_eq!(look(), []);
        let line = sent("The build failed", 16, true).to_string();
        let (start, rest) = line.split_at(line.len() / 2);
        add(&path, start);
        assert_eq!(look(), []);
        add(&path, rest);
        assert_eq!(look(), []);
        add(&path, "\n{\"type\":\"user\"}\n");
        let first = [call("The build failed", AT)];
        assert_eq!(look(), first);
        assert_eq!(look(), first);
        // Two before the next look, and much more after them.
        let lines = [("Try again", 17), ("It works", 18)]
            .map(|(text, second)| format!("{}\n", sent(text, second, true)));
        add(&path, &lines.concat());
        add(&path, &filler());
        let more = [call("Try again", AT + 1000), call("It works", AT + 2000)];
        assert_eq!(look(), [&first[..], &more].concat());
        // Written anew, such as after a restore.
        fs::write(&path, "{}\n").unwrap();
        assert_eq!(look(), []);
    }

    #[test]
    fn keeps_only_the_newest_ones() {
        let lines: Vec<_> = (10..30).map(|n| sent("Again", n, true)).collect();
        let (config, _) = record(&lines);
        let calls = last_calls(config.path(), ID);
        assert_eq!(calls.len(), MAX_CALLS);
        assert_eq!(calls.last(), Some(&call("Again", AT + 13_000)));
    }

    #[test]
    fn the_time_of_older_versions_is_that_of_the_line() {
        let mut line = sent("Done", 16, true);
        line["toolUseResult"]
            .as_object_mut()
            .unwrap()
            .remove("sentAt");
        let (config, _) = record(&[line]);
        assert_eq!(last_calls(config.path(), ID), [call("Done", AT + 755)]);
    }

    #[test]
    fn reads_only_the_end_of_a_long_record() {
        let (config, path) = record(&[sent("Long ago", 11, true)]);
        add(&path, &filler());
        assert_eq!(last_calls(config.path(), ID), []);
        add(&path, &format!("{}\n", sent("Now", 16, true)));
        assert_eq!(last_calls(config.path(), ID), [call("Now", AT)]);
    }
}
