//! Finds a text in the conversations that the user has open. Claude draws on the
//! whole screen, so a terminal itself does not keep what was said in it.

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

use parking_lot::Mutex;
use serde::Serialize;

use super::digest::{each_message, fold, from_match, is_notice};
use super::{clean, records_in, Place};

const QUOTE_CHARS_BEFORE: usize = 40;
/// Of one conversation; there is a count for the others.
const MAX_QUOTES: usize = 5;
const READERS: usize = 4;

/// A message that has the text somebody looks for.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Quote {
    /// The words around it, in one line.
    pub text: String,
    pub from_user: bool,
    /// Milliseconds since 1970.
    pub at: Option<u64>,
}

#[derive(Debug, Default, Clone, Serialize, PartialEq, Eq)]
pub struct Quotes {
    /// How many messages have it.
    pub count: usize,
    /// The newest ones first.
    pub quotes: Vec<Quote>,
}

/// The messages with `wanted`, which [`fold`] wrote. Ends early when `goes_on`
/// says so.
fn quotes(path: &Path, wanted: &str, limit: usize, goes_on: impl Fn() -> bool) -> Quotes {
    let mut count = 0;
    let mut newest = VecDeque::new();
    each_message(path, goes_on, |message| {
        let (from_user, at) = (message.from_user, message.at);
        if !(from_user && is_notice(&message.text)) {
            let found = around(&message.text, |line| line.find(wanted));
            // As it was written: markup can be what somebody looks for.
            if let Some(text) = found.and_then(|line| clean(&line)) {
                count += 1;
                newest.push_front(Quote {
                    text,
                    from_user,
                    at,
                });
                newest.truncate(limit);
            }
        }
    });
    Quotes {
        count,
        quotes: newest.into(),
    }
}

/// The first line of `text` in which `find` finds something once it is folded,
/// from a little before that on.
pub(super) fn around(text: &str, find: impl Fn(&str) -> Option<usize>) -> Option<String> {
    let part = from_match(text, QUOTE_CHARS_BEFORE, find)?;
    part.lines().next().map(str::to_owned)
}

/// Lets a search go on until there is a newer one, which has a higher number.
#[derive(Default)]
pub struct LatestSearch(AtomicU64);

impl LatestSearch {
    pub fn begin(&self, number: u64) -> impl Fn() -> bool + Sync + '_ {
        self.0.fetch_max(number, Ordering::SeqCst);
        move || self.0.load(Ordering::SeqCst) == number
    }
}

/// What was said with `text` in it, for each of the sessions `ids` that has it.
/// Each can have its record in another one of the `places`.
pub fn find_quotes(
    places: &[Place],
    ids: &HashSet<String>,
    text: &str,
    goes_on: impl Fn() -> bool + Sync,
) -> HashMap<String, Quotes> {
    let wanted = fold(text.trim());
    if wanted.is_empty() {
        return HashMap::new();
    }
    in_sessions(places, ids, &goes_on, |path| {
        let quotes = quotes(path, &wanted, MAX_QUOTES, &goes_on);
        (quotes.count > 0).then_some(quotes)
    })
}

/// What `read` finds in the records of the sessions `ids`, several at a time.
pub(super) fn in_sessions<T: Send>(
    places: &[Place],
    ids: &HashSet<String>,
    goes_on: impl Fn() -> bool + Sync,
    read: impl Fn(&Path) -> Option<T> + Sync,
) -> HashMap<String, T> {
    let next = Mutex::new(ids.iter());
    let found = Mutex::new(HashMap::new());
    std::thread::scope(|scope| {
        for _ in 0..READERS.min(ids.len()) {
            scope.spawn(|| loop {
                let Some(id) = next.lock().next() else {
                    return;
                };
                if !goes_on() {
                    return;
                }
                // After a copy to another folder the newest is the one in use.
                let records = records_in(places, id);
                let Some(record) = records.first() else {
                    continue;
                };
                if let Some(read) = read(&record.path) {
                    found.lock().insert(id.clone(), read);
                }
            });
        }
    });
    found.into_inner()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn user(content: serde_json::Value) -> String {
        json!({"type": "user", "message": {"role": "user", "content": content}}).to_string()
    }

    #[test]
    fn quotes_the_newest_messages_that_have_a_text() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("record.jsonl");
        let answer = json!({"type": "assistant", "message": {"content": [
            {"type": "text", "text": format!("Done.\n{}İade ekranı hazır", "a ".repeat(60))}]}});
        let lines = [
            user(json!("iade nerede")),
            user(json!("<command-name>iade</command-name>")),
            user(json!([{"type": "tool_result", "content": "iade"}])),
            user(json!("başka bir şey")),
            user(json!("IADE bozuk")),
            answer.to_string(),
        ];
        std::fs::write(&path, lines.join("\n")).unwrap();
        let found = quotes(&path, &fold("İADE"), 2, || true);
        assert_eq!(found.count, 3);
        assert_eq!(
            found.quotes[0].text,
            format!("…{}İade ekranı hazır", "a ".repeat(20))
        );
        assert!(!found.quotes[0].from_user);
        assert_eq!(found.quotes[1].text, "IADE bozuk");
        assert!(found.quotes[1].from_user);
        assert_eq!(quotes(&path, "iade", 9, || false), Quotes::default());
        // Lines that are left out are a chance to end it too.
        let asked = std::cell::Cell::new(0);
        let four_times = || asked.replace(asked.get() + 1) < 4;
        assert_eq!(quotes(&path, "iade", 9, four_times).count, 1);
        assert_eq!(asked.get(), 5);
        assert_eq!(quotes(&path, "yok", 9, || true), Quotes::default());
    }

    #[test]
    fn quotes_a_text_as_it_was_written() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("record.jsonl");
        std::fs::write(&path, user(json!("### `a` ** 2"))).unwrap();
        for wanted in ["###", "**", "`a`"] {
            let found = quotes(&path, wanted, 9, || true);
            assert_eq!(found.quotes[0].text, "### `a` ** 2");
        }
    }

    #[test]
    fn looks_only_into_the_named_sessions() {
        let config = tempfile::tempdir().unwrap();
        let projects = config.path().join("projects");
        let id = |last: char| format!("00000000-0000-4000-8000-00000000000{last}");
        for (folder, name, text) in [
            ("-shop", id('1'), "refund button"),
            ("-shop", id('2'), "refund list"),
            ("-other", id('3'), "nothing"),
        ] {
            std::fs::create_dir_all(projects.join(folder)).unwrap();
            let path = projects.join(folder).join(format!("{name}.jsonl"));
            std::fs::write(path, user(json!(text))).unwrap();
        }
        let among = HashSet::from([id('1'), id('3'), id('4'), "../../x".into()]);
        let places = [config.path().to_path_buf().into()];
        let found = find_quotes(&places, &among, " Refund ", || true);
        assert_eq!(found.len(), 1);
        assert_eq!(found[&id('1')].quotes[0].text, "refund button");
        assert!(find_quotes(&places, &among, " ", || true).is_empty());
    }

    #[test]
    fn a_session_can_have_its_record_in_any_of_the_places() {
        let ids = ["1", "2"].map(|last| format!("00000000-0000-4000-8000-00000000000{last}"));
        let configs = ids.clone().map(|id| {
            let config = tempfile::tempdir().unwrap();
            let folder = config.path().join("projects/-shop");
            std::fs::create_dir_all(&folder).unwrap();
            std::fs::write(folder.join(format!("{id}.jsonl")), user(json!("refund"))).unwrap();
            config
        });
        let places = configs
            .each_ref()
            .map(|config| Place::from(config.path().to_path_buf()));
        let among = HashSet::from(ids);
        assert_eq!(find_quotes(&places, &among, "refund", || true).len(), 2);
    }

    #[test]
    fn a_newer_search_ends_the_one_before() {
        let latest = LatestSearch::default();
        let first = latest.begin(1);
        assert!(first());
        let second = latest.begin(2);
        assert!(!first() && second());
        // Late to arrive, but asked for earlier.
        assert!(!latest.begin(1)() && second());
    }
}
