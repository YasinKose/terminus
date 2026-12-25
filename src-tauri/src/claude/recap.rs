//! What the work in a conversation is, in short: how Claude Code itself sums it
//! up, what the user wrote last and what Claude wrote last. Nobody is asked.

use std::borrow::Cow;
use std::fs::File;
use std::io::{Seek, SeekFrom};
use std::path::Path;

use memchr::memmem;
use serde::{Deserialize, Serialize};

use super::digest::{excerpt, excerpt_up_to, is_notice, lines_in, message_in, milliseconds, Said};
use super::quotes::Quote;
use super::{records_in, Place};

/// Records can be hundreds of megabytes; the newest things are at the end.
const TAIL_BYTES: u64 = 16 * 1024 * 1024;
/// Those of Claude Code are shorter.
const SUMMARY_CHARS: usize = 600;

#[derive(Debug, Default, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Recap {
    /// Claude Code writes one when the user has been away for a while: what the
    /// work is for, how far it is and what comes next.
    pub summary: Option<Quote>,
    /// What the user wrote last.
    pub asked: Option<Quote>,
    /// What Claude wrote last.
    pub told: Option<Quote>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Summary<'a> {
    #[serde(rename = "type", borrow)]
    kind: Cow<'a, str>,
    #[serde(borrow)]
    subtype: Cow<'a, str>,
    content: String,
    #[serde(borrow)]
    timestamp: Option<Cow<'a, str>>,
    #[serde(default)]
    is_sidechain: bool,
}

/// None when none of the `places` has a record of the session `id`.
pub fn recap(places: &[Place], id: &str) -> std::io::Result<Option<Recap>> {
    records_in(places, id)
        .first()
        .map(|record| read(&record.path, TAIL_BYTES))
        .transpose()
}

fn read(path: &Path, tail: u64) -> std::io::Result<Recap> {
    let mut file = File::open(path)?;
    let length = file.metadata()?.len();
    file.seek(SeekFrom::Start(length.saturating_sub(tail)))?;
    let mut recap = Recap::default();
    lines_in(
        file,
        || true,
        |line| {
            if let Some(summary) = summary_in(line) {
                recap.summary = Some(summary);
            } else if let Some(Said {
                from_user,
                text,
                at,
            }) = message_in(line)
            {
                if from_user && is_notice(&text) {
                    return;
                }
                let Some(text) = excerpt(&text) else { return };
                let place = if from_user {
                    &mut recap.asked
                } else {
                    &mut recap.told
                };
                *place = Some(Quote {
                    text,
                    from_user,
                    at,
                });
            }
        },
    )?;
    Ok(recap)
}

fn summary_in(line: &[u8]) -> Option<Quote> {
    memmem::find(line, br#""away_summary""#)?;
    let summary = serde_json::from_slice::<Summary>(line).ok()?;
    let is_one = summary.kind == "system" && summary.subtype == "away_summary";
    if !is_one || summary.is_sidechain {
        return None;
    }
    Some(Quote {
        text: excerpt_up_to(&summary.content, SUMMARY_CHARS)?,
        from_user: false,
        at: summary.timestamp.as_deref().and_then(milliseconds),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    const ID: &str = "00000000-0000-4000-8000-000000000001";

    fn at(minute: u8) -> String {
        format!("1970-01-01T00:{minute:02}:00.000Z")
    }

    fn said(kind: &str, minute: u8, text: &str) -> Value {
        json!({"type": kind, "timestamp": at(minute),
               "message": {"content": [{"type": "text", "text": text}]}})
    }

    fn summed_up(minute: u8, text: &str) -> Value {
        json!({"type": "system", "subtype": "away_summary", "content": text,
               "timestamp": at(minute), "isMeta": false})
    }

    fn quote(text: &str, from_user: bool, minute: u64) -> Option<Quote> {
        Some(Quote {
            text: text.into(),
            from_user,
            at: Some(minute * 60_000),
        })
    }

    fn recap_of(lines: &[Value]) -> Option<Recap> {
        let config = tempfile::tempdir().unwrap();
        let folder = config.path().join("projects/-shop");
        std::fs::create_dir_all(&folder).unwrap();
        let lines: Vec<_> = lines.iter().map(Value::to_string).collect();
        std::fs::write(folder.join(format!("{ID}.jsonl")), lines.join("\n")).unwrap();
        recap(&[config.path().to_path_buf().into()], ID).unwrap()
    }

    #[test]
    fn keeps_the_newest_of_each() {
        let found = recap_of(&[
            said("user", 1, "Add the refund button"),
            summed_up(2, "Goal: a button."),
            said("assistant", 3, "I begin"),
            summed_up(4, "Goal: **refunds**.\nNext: run the `tests`."),
            said("user", 5, "Also in\nthe app"),
            said("user", 6, "<command-name>/clear</command-name>"),
            said("assistant", 7, "Both are done."),
            said("assistant", 8, " "),
            json!({"type": "progress", "timestamp": at(9), "data": {"type": "user"},
                   "message": {"content": "Of something else"}}),
        ]);
        let expected = Recap {
            summary: quote("Goal: refunds. Next: run the tests.", false, 4),
            asked: quote("Also in the app", true, 5),
            told: quote("Both are done.", false, 7),
        };
        assert_eq!(found, Some(expected));
    }

    #[test]
    fn leaves_out_helpers_and_what_only_looks_like_a_summary() {
        let mut helper = summed_up(1, "Of a helper");
        helper["isSidechain"] = json!(true);
        let found = recap_of(&[
            helper,
            said("user", 2, r#"What is "away_summary" for?"#),
            json!({"type": "system", "subtype": "informational", "content": "\"away_summary\""}),
        ]);
        let expected = Recap {
            asked: quote(r#"What is "away_summary" for?"#, true, 2),
            ..Recap::default()
        };
        assert_eq!(found, Some(expected));
    }

    #[test]
    fn reads_only_the_end_of_a_long_record() {
        let file = tempfile::NamedTempFile::new().unwrap();
        let last = said("assistant", 2, "At the end").to_string();
        let text = format!("{}\n{last}\n", said("user", 1, "At the start"));
        std::fs::write(file.path(), text).unwrap();
        // The line before is cut off.
        let found = read(file.path(), last.len() as u64 + 10).unwrap();
        assert_eq!(found.asked, None);
        assert_eq!(found.told, quote("At the end", false, 2));
    }

    #[test]
    fn says_nothing_about_a_session_without_a_record() {
        for id in [ID, "../x"] {
            let found = recap(&[Path::new("/nowhere/at.all").to_path_buf().into()], id);
            assert_eq!(found.unwrap(), None);
        }
        assert_eq!(recap_of(&[]), Some(Recap::default()));
    }
}
