//! What a conversation was about: pieces of what the user wrote, what Claude
//! wrote last, and which of the asked words occur in it.

use std::borrow::Cow;
use std::fs::File;
use std::io::{BufRead, BufReader, Read};
use std::path::Path;

use memchr::memmem;
use serde::Deserialize;

use super::{clean, clean_up_to};

/// Longer lines hold images and files, not what somebody typed.
const MAX_LINE_BYTES: usize = 1024 * 1024;
const EXCERPT_CHARS: usize = 200;
/// Longer ones are not left out when only a part of them fits.
const LONG_WORD: usize = 40;
/// What stands before a key in a long line, for the sense of it.
const CHARS_BEFORE_KEY: usize = 80;
/// More than is ever told of one message.
const MAX_KEPT_CHARS: usize = 5_000;

/// Claude Code writes this itself when a session is opened again whose last
/// turn was cut off.
const NOTHING_SAID: &str = "No response requested.";
/// How the notices begin that Claude Code puts among what the user wrote.
const NOTICES: [&str; 7] = [
    "<",
    "[Request interrupted",
    "[SYSTEM NOTIFICATION",
    "[Image: source",
    "[Image source:",
    "[Cross-session",
    "[Artifact comment",
];

#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct Digest {
    /// What the user wrote, one line each, oldest first.
    pub said: Vec<String>,
    /// What Claude wrote last.
    pub answer: Option<Said>,
    /// The newest message of the user about each of the asked keys, and of
    /// Claude; the text begins where it names the key.
    pub asked: Vec<Option<Said>>,
    pub told: Vec<Option<Said>>,
    /// How many messages have each of the asked words.
    pub hits: Vec<usize>,
}

/// One message of either side.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Said {
    pub from_user: bool,
    pub text: String,
    /// Milliseconds since 1970.
    pub at: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry<'a> {
    #[serde(rename = "type", borrow)]
    kind: Option<Cow<'a, str>>,
    #[serde(borrow)]
    timestamp: Option<Cow<'a, str>>,
    /// Between Claude and a helper that it started itself.
    #[serde(default)]
    is_sidechain: bool,
    #[serde(default)]
    is_meta: bool,
    #[serde(default)]
    is_compact_summary: bool,
    message: Option<Message>,
}

#[derive(Deserialize)]
struct Message {
    content: Option<Content>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Content {
    Text(String),
    Parts(Vec<Part>),
}

#[derive(Deserialize)]
struct Part {
    #[serde(rename = "type")]
    kind: String,
    text: Option<String>,
}

/// `words` and `keys` as [`fold`] writes them. What it has found so far, if
/// `goes_on` ends it.
pub(super) fn digest(
    path: &Path,
    words: &[String],
    keys: &[String],
    goes_on: impl Fn() -> bool,
) -> Digest {
    let mut digest = Digest {
        hits: vec![0; words.len()],
        asked: vec![None; keys.len()],
        told: vec![None; keys.len()],
        ..Digest::default()
    };
    each_message(path, goes_on, |message| {
        let text = &message.text;
        let is_notice = message.from_user && is_notice(text);
        if !(words.is_empty() && keys.is_empty()) {
            let folded = fold(text);
            for (hits, word) in digest.hits.iter_mut().zip(words) {
                *hits += usize::from(folded.contains(word.as_str()));
            }
            let newest = if message.from_user {
                &mut digest.asked
            } else {
                &mut digest.told
            };
            for (newest, key) in newest.iter_mut().zip(keys) {
                if is_notice || !names(&folded, key) {
                    continue;
                }
                let part = from_match(text, CHARS_BEFORE_KEY, |line| find_name(line, key));
                *newest = part.map(|text| Said {
                    from_user: message.from_user,
                    text,
                    at: message.at,
                });
            }
        }
        if !message.from_user {
            if !text.trim().is_empty() {
                digest.answer = Some(message);
            }
        } else if !is_notice {
            let start: String = text.chars().take(1_000).collect();
            let words: Vec<&str> = start.split_whitespace().collect();
            digest.said.extend(clean(&words.join(" ")));
        }
    });
    digest
}

/// Where `text` has `key` and not a longer one, such as ABC-1234 for ABC-123.
/// Both as [`fold`] writes them.
pub(super) fn find_name(text: &str, key: &str) -> Option<usize> {
    text.match_indices(key).map(|(at, _)| at).find(|at| {
        let before = text[..*at].chars().next_back();
        let after = text[at + key.len()..].chars().next();
        !before.is_some_and(char::is_alphanumeric) && !after.is_some_and(|c| c.is_ascii_digit())
    })
}

pub(super) fn names(text: &str, key: &str) -> bool {
    find_name(text, key).is_some()
}

/// `text` from the first line on in which `find` finds something once it is
/// folded. Of a long line only `before` characters are kept in front of that.
pub(super) fn from_match(
    text: &str,
    before: usize,
    find: impl Fn(&str) -> Option<usize>,
) -> Option<String> {
    let mut rest = text;
    loop {
        let (line, next) = rest.split_once('\n').unwrap_or((rest, ""));
        let folded = fold(line);
        if let Some(at) = find(&folded) {
            // Folding hardly ever changes the number of letters.
            let start = folded[..at].chars().count().saturating_sub(before);
            let part: String = rest.chars().skip(start).take(MAX_KEPT_CHARS).collect();
            return Some(match start {
                0 => part,
                _ => format!("…{}", part.trim_start()),
            });
        }
        if next.is_empty() {
            return None;
        }
        rest = next;
    }
}

/// The start of what was written, in one line and without its markup.
pub(super) fn excerpt(text: &str) -> Option<String> {
    excerpt_up_to(text, EXCERPT_CHARS)
}

pub(super) fn excerpt_up_to(text: &str, limit: usize) -> Option<String> {
    // More than enough for what is left after the spaces are gone.
    let start: String = text.chars().take(limit * 8).collect();
    let plain = start.replace("**", "").replace('`', "");
    let mut line = String::new();
    let mut left = limit;
    for word in plain.split_whitespace() {
        if word.chars().all(|letter| letter == '#') {
            continue;
        }
        if !line.is_empty() {
            line.push(' ');
            left = left.saturating_sub(1);
        }
        let length = word.chars().count();
        if length <= left {
            line.push_str(word);
            left -= length;
            continue;
        }
        // A link, or a script that has no spaces.
        if length > LONG_WORD || line.is_empty() {
            let mut letters = word.chars();
            let part: String = letters.by_ref().take(left).collect();
            let goes_on = letters
                .next()
                .is_some_and(|next| next.is_ascii_alphanumeric());
            // Half of ABC-123 can be the name of other work.
            let half = |letter: char| goes_on && letter.is_ascii_digit();
            line.push_str(part.trim_end_matches(half));
        }
        break;
    }
    clean_up_to(&line, limit)
}

/// Commands, pasted text and notices, which the user did not write.
pub(super) fn is_notice(text: &str) -> bool {
    let text = text.trim_start();
    NOTICES.iter().any(|notice| text.starts_with(notice))
}

/// What either side wrote, while `goes_on` is true. What programs answered is
/// left out: it is much longer than the conversation itself.
pub(super) fn each_message(path: &Path, goes_on: impl Fn() -> bool, found: impl FnMut(Said)) {
    if let Ok(file) = File::open(path) {
        messages_in(file, goes_on, found);
    }
}

/// The same for a part of a record; lines that are cut off are left out.
pub(super) fn messages_in(
    record: impl Read,
    goes_on: impl Fn() -> bool,
    mut found: impl FnMut(Said),
) {
    // As far as it can be read.
    let _ = lines_in(record, goes_on, |line| {
        if let Some(message) = message_in(line) {
            found(message);
        }
    });
}

/// What either side wrote, if this line of a record holds that.
pub(super) fn message_in(line: &[u8]) -> Option<Said> {
    let has = |text: &str| memmem::find(line, text.as_bytes()).is_some();
    let is_message = has(r#""type":"user""#) || has(r#""type":"assistant""#);
    if !is_message || has(r#""tool_result""#) {
        return None;
    }
    let entry = serde_json::from_slice::<Entry>(line).ok()?;
    let from_user = match entry.kind.as_deref()? {
        "user" => true,
        "assistant" => false,
        _ => return None,
    };
    if entry.is_meta || entry.is_compact_summary || entry.is_sidechain {
        return None;
    }
    let texts = match entry.message?.content? {
        Content::Text(text) => vec![text],
        Content::Parts(parts) => parts
            .into_iter()
            .filter(|part| part.kind == "text")
            .filter_map(|part| part.text)
            .collect(),
    };
    let text = texts.join("\n");
    (from_user || text.trim() != NOTHING_SAID).then(|| Said {
        from_user,
        text,
        at: entry.timestamp.as_deref().and_then(milliseconds),
    })
}

/// Every line of a record that is not too long, while `goes_on` is true.
pub(super) fn lines_in(
    record: impl Read,
    goes_on: impl Fn() -> bool,
    found: impl FnMut(&[u8]),
) -> std::io::Result<()> {
    each_line(BufReader::with_capacity(256 * 1024, record), goes_on, found)
}

/// Leaves out lines above the limit without keeping them in memory. Asks for
/// them too whether it `goes_on`.
fn each_line(
    mut reader: impl BufRead,
    goes_on: impl Fn() -> bool,
    mut found: impl FnMut(&[u8]),
) -> std::io::Result<()> {
    let mut line = Vec::new();
    let mut too_long = false;
    while goes_on() {
        let part = reader.fill_buf()?;
        if part.is_empty() {
            if !too_long {
                found(&line);
            }
            break;
        }
        let end = memchr::memchr(b'\n', part);
        let used = end.unwrap_or(part.len());
        too_long |= line.len() + used > MAX_LINE_BYTES;
        if !too_long {
            line.extend_from_slice(&part[..used]);
        }
        reader.consume(used + usize::from(end.is_some()));
        if end.is_some() {
            if !too_long {
                found(&line);
            }
            line.clear();
            too_long = false;
        }
    }
    Ok(())
}

/// Since 1970, of a time as Claude Code notes it: 2026-12-23T08:30:00.250Z
pub(super) fn milliseconds(time: &str) -> Option<u64> {
    let number = |range: std::ops::Range<usize>| time.get(range)?.parse::<u64>().ok();
    let marks = [(4, b'-'), (7, b'-'), (10, b'T'), (13, b':'), (16, b':')];
    let is_utc = time.ends_with('Z')
        && marks
            .iter()
            .all(|(at, mark)| time.as_bytes().get(*at) == Some(mark));
    if !is_utc {
        return None;
    }
    let (year, month, day) = (number(0..4)?, number(5..7)?, number(8..10)?);
    if year < 1970 || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }
    // Counted from March, so that a leap day is the last day of its year.
    let (year, month) = if month > 2 {
        (year, month - 3)
    } else {
        (year - 1, month + 9)
    };
    let leap_days = year / 4 - year / 100 + year / 400;
    let days = (year * 365 + leap_days + (month * 153 + 2) / 5 + day - 1).checked_sub(719_468)?;
    let seconds = ((days * 24 + number(11..13)?) * 60 + number(14..16)?) * 60 + number(17..19)?;
    Some(seconds * 1_000 + number(20..23).unwrap_or(0))
}

/// Upper and lower case alike, also for the Turkish ı and İ.
pub(super) fn fold(text: &str) -> String {
    text.chars()
        .flat_map(|letter| match letter {
            'I' | 'İ' | 'ı' => 'i'.to_lowercase(),
            _ => letter.to_lowercase(),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn digest_of(lines: &[String], words: &[&str]) -> Digest {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("record.jsonl");
        std::fs::write(&path, lines.join("\n")).unwrap();
        let words: Vec<_> = words.iter().map(|word| fold(word)).collect();
        digest(&path, &words, &["abc-12".into(), "abc-7".into()], || true)
    }

    fn user(content: serde_json::Value) -> String {
        json!({"type": "user", "message": {"role": "user", "content": content}}).to_string()
    }

    #[test]
    fn keeps_what_the_user_wrote_in_order() {
        let meta = json!({"type": "user", "isMeta": true, "message": {"content": "hidden"}});
        let summary =
            json!({"type": "user", "isCompactSummary": true, "message": {"content": "sum"}});
        let answer = json!({"type": "assistant", "message": {"content": [
            {"type": "thinking", "thinking": "hm"}, {"type": "text", "text": "I fixed it"}]}});
        let found = digest_of(
            &[
                user(json!("Refunds are\n  broken")),
                meta.to_string(),
                summary.to_string(),
                answer.to_string(),
                user(json!([{"type": "tool_result", "content": "a file"}])),
                user(json!("<command-name>/clear</command-name>")),
                user(json!("[Request interrupted by user]")),
                user(json!("[Image #2] is wrong")),
                user(json!("[ABC-12] Login broken")),
                "not json".into(),
                user(
                    json!([{"type": "image", "source": {}}, {"type": "text", "text": "see this"}]),
                ),
            ],
            &[],
        );
        assert_eq!(
            found.said,
            [
                "Refunds are broken",
                "[Image #2] is wrong",
                "[ABC-12] Login broken",
                "see this"
            ]
        );
        assert_eq!(
            found.asked[0].as_ref().unwrap().text,
            "[ABC-12] Login broken"
        );
    }

    #[test]
    fn counts_messages_that_have_a_word_from_either_side() {
        let answer = json!({"type": "assistant", "message": {"content": [
            {"type": "text", "text": "İADE ekranı, iade iade"}]}});
        let tool = user(json!([{"type": "tool_result", "content": "iade"}]));
        let found = digest_of(
            &[user(json!("iade'yi düzelt")), answer.to_string(), tool],
            &["İade", "ISI"],
        );
        assert_eq!(found.hits, [2, 0]);
    }

    #[test]
    fn keeps_what_claude_wrote_last_and_when() {
        let answer = |text: &str, more: serde_json::Value| {
            let mut line = json!({"type": "assistant", "timestamp": "2026-12-23T08:30:01.250Z",
                "message": {"content": [{"type": "text", "text": text}]}});
            for (key, value) in more.as_object().unwrap() {
                line[key] = value.clone();
            }
            line.to_string()
        };
        let found = digest_of(
            &[
                answer("ABC-12 is done", json!({})),
                answer("ABC-123 is next", json!({})),
                answer("All tests pass", json!({})),
                answer("  ", json!({})),
                answer("No response requested.", json!({"model": "<synthetic>"})),
                answer("from a helper", json!({"isSidechain": true})),
                user(json!("thanks")),
            ],
            &["helper"],
        );
        assert_eq!(
            found.answer,
            Some(Said {
                from_user: false,
                text: "All tests pass".into(),
                at: Some(1_798_014_601_250),
            })
        );
        assert_eq!(found.told[0].as_ref().unwrap().text, "ABC-12 is done");
        assert_eq!(found.told[1], None);
        assert_eq!(found.hits, [0]);
    }

    #[test]
    fn keeps_the_part_of_a_message_that_names_the_work() {
        let list = format!(
            "The sprint:\n- ABC-120 is merged\n- {}abc-12 is blocked\n- the key is missing",
            "x ".repeat(60)
        );
        let answer = json!({"type": "assistant", "message": {"content": [
            {"type": "text", "text": list}]}});
        let other = json!({"type": "assistant", "message": {"content": "ABC-7 waits for review"}});
        let found = digest_of(
            &[
                user(json!("ABC-12: do not merge")),
                user(json!("<command-args>ABC-12</command-args>")),
                answer.to_string(),
                other.to_string(),
                user(json!("thanks")),
            ],
            &[],
        );
        let text = |said: &Option<Said>| said.as_ref().map(|said| said.text.clone());
        assert_eq!(
            text(&found.told[0]).unwrap(),
            format!(
                "…{}abc-12 is blocked\n- the key is missing",
                "x ".repeat(40)
            )
        );
        assert_eq!(
            text(&found.told[1]).as_deref(),
            Some("ABC-7 waits for review")
        );
        assert_eq!(
            text(&found.asked[0]).as_deref(),
            Some("ABC-12: do not merge")
        );
        assert_eq!(found.asked[1], None);
    }

    #[test]
    fn an_excerpt_is_one_line_without_markup() {
        assert_eq!(
            excerpt("## Done\n\n- **All** `tests`   pass\n").as_deref(),
            Some("Done - All tests pass")
        );
        assert_eq!(excerpt("** \n"), None);
        assert_eq!(excerpt(&"é ".repeat(900)).unwrap().chars().count(), 199);
        // The start of ABC-123 is the name of other work.
        let cut = |text: &str| excerpt_up_to(text, 11);
        assert_eq!(cut("now ABC-123 merged").as_deref(), Some("now ABC-123"));
        assert_eq!(cut("now, ABC-123 merged").as_deref(), Some("now,"));
        assert_eq!(cut("a-long-single-word").as_deref(), Some("a-long-sing"));
        let long = format!("so {}", "あ".repeat(50));
        assert_eq!(cut(&long), Some(format!("so {}", "あ".repeat(8))));
        let link = format!("so https:/1234{}", "x".repeat(40));
        assert_eq!(cut(&link).as_deref(), Some("so https:/"));
        let whole = format!("so AB-12345/{}", "x".repeat(40));
        assert_eq!(cut(&whole).as_deref(), Some("so AB-12345"));
    }

    #[test]
    fn reads_the_times_of_a_record() {
        assert_eq!(milliseconds("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(
            milliseconds("2024-02-29T23:59:59.999Z"),
            Some(1_709_251_199_999)
        );
        assert_eq!(
            milliseconds("2027-01-01T00:00:00.000Z"),
            Some(1_798_761_600_000)
        );
        for wrong in [
            "",
            "yesterday",
            "2026-12-23T08:30:01+03:00",
            "2026-13-01T00:00:00Z",
            "2026é12-23T08:30:01Z",
        ] {
            assert_eq!(milliseconds(wrong), None, "{wrong}");
        }
    }

    #[test]
    fn leaves_out_lines_that_are_too_long() {
        let found = digest_of(
            &[
                user(json!("first")),
                user(json!("x".repeat(MAX_LINE_BYTES))),
                user(json!("last")),
            ],
            &[],
        );
        assert_eq!(found.said, ["first", "last"]);
        assert_eq!(
            digest(Path::new("/nowhere/at.all"), &["a".into()], &[], || true).hits,
            [0]
        );
    }
}
