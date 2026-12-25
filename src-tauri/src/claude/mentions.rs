//! What the open conversations say about a piece of work that has a key, such
//! as "ABC-123". Nothing leaves the computer for it.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use serde::Serialize;

use super::digest::{each_message, excerpt, find_name, fold, is_notice, names, Said};
use super::quotes::{around, in_sessions, Quote};
use super::Place;

/// What one conversation says about it.
#[derive(Debug, Default, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Mentions {
    /// The newest message of the user that names it.
    pub asked: Option<Quote>,
    /// The newest message of Claude that names it.
    pub told: Option<Quote>,
    /// What Claude wrote last, about whatever it was.
    pub last: Option<Quote>,
}

fn mentions(path: &Path, key: &str, goes_on: impl Fn() -> bool) -> Option<Mentions> {
    let mut found = Mentions::default();
    each_message(path, goes_on, |message| {
        let Said {
            from_user,
            at,
            text,
            ..
        } = message;
        if (from_user && is_notice(&text)) || text.trim().is_empty() {
            return;
        }
        if names(&fold(&text), key) {
            let line = around(&text, |line| find_name(line, key));
            let quote = line.and_then(|line| excerpt(&line));
            let place = if from_user {
                &mut found.asked
            } else {
                &mut found.told
            };
            *place = quote.map(|text| Quote {
                text,
                from_user,
                at,
            });
        }
        if !from_user {
            found.last = excerpt(&text).map(|text| Quote {
                text,
                from_user,
                at,
            });
        }
    });
    (found.asked.is_some() || found.told.is_some()).then_some(found)
}

/// For each of the sessions `ids` that names `key`.
pub fn find_mentions(
    places: &[Place],
    ids: &HashSet<String>,
    key: &str,
    goes_on: impl Fn() -> bool + Sync,
) -> HashMap<String, Mentions> {
    let key = fold(key.trim());
    if key.is_empty() {
        return HashMap::new();
    }
    in_sessions(places, ids, &goes_on, |path| mentions(path, &key, &goes_on))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const ID: &str = "00000000-0000-4000-8000-000000000001";
    const OTHER: &str = "00000000-0000-4000-8000-000000000002";

    fn line(kind: &str, minute: u8, text: &str) -> String {
        json!({"type": kind, "timestamp": format!("1970-01-01T00:{minute:02}:00.000Z"),
               "message": {"content": [{"type": "text", "text": text}]}})
        .to_string()
    }

    fn found(lines: &[String], key: &str) -> HashMap<String, Mentions> {
        let config = tempfile::tempdir().unwrap();
        let folder = config.path().join("projects/-shop");
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join(format!("{ID}.jsonl")), lines.join("\n")).unwrap();
        let other = line("user", 1, "nothing about it");
        std::fs::write(folder.join(format!("{OTHER}.jsonl")), other).unwrap();
        let ids = HashSet::from([ID.to_owned(), OTHER.to_owned(), "../x".to_owned()]);
        let places = [config.path().to_path_buf().into()];
        find_mentions(&places, &ids, key, || true)
    }

    #[test]
    fn keeps_the_newest_of_each_side_and_what_was_said_last() {
        let found = found(
            &[
                line("user", 1, "Start with ABC-123"),
                line("user", 2, "abc-123: also the button"),
                line("user", 3, "<command-name>ABC-123</command-name>"),
                line("assistant", 4, "Tests\n**ABC-123** is `ready` for review"),
                line("assistant", 5, "Now I begin\nwith **ABC-1234**"),
                line("user", 6, "thanks"),
            ],
            " Abc-123 ",
        );
        let quote = |text: &str, from_user, minute: u64| {
            Some(Quote {
                text: text.into(),
                from_user,
                at: Some(minute * 60_000),
            })
        };
        assert_eq!(found.len(), 1);
        assert_eq!(
            found[ID],
            Mentions {
                asked: quote("abc-123: also the button", true, 2),
                told: quote("ABC-123 is ready for review", false, 4),
                last: quote("Now I begin with ABC-1234", false, 5),
            }
        );
    }

    #[test]
    fn quotes_the_place_that_names_it() {
        let text = format!(
            "ABC-1234 is merged. {}ABC-123 is blocked.",
            "x ".repeat(120)
        );
        let found = found(&[line("assistant", 1, &text)], "ABC-123");
        let told = &found[ID].told.as_ref().unwrap().text;
        assert_eq!(*told, format!("…{}ABC-123 is blocked.", "x ".repeat(20)));
    }

    #[test]
    fn another_number_is_other_work() {
        for text in ["ABC-1234", "XABC-123", "ABC-12"] {
            assert!(
                found(&[line("user", 1, text)], "ABC-123").is_empty(),
                "{text}"
            );
        }
        for text in [
            "ABC-123'ün",
            "feature/abc-123-login",
            "(ABC-123)",
            "ABC-1234 ABC-123",
        ] {
            assert_eq!(
                found(&[line("user", 1, text)], "ABC-123").len(),
                1,
                "{text}"
            );
        }
        assert!(found(&[line("user", 1, "x")], " ").is_empty());
    }
}
