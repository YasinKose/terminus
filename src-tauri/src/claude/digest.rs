//! What a conversation was about: pieces of what the user wrote, and which of
//! the asked words occur in it.

use std::borrow::Cow;
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::Path;

use memchr::memmem;
use serde::Deserialize;

use super::clean;

/// Longer lines hold images and files, not what somebody typed.
const MAX_LINE_BYTES: usize = 1024 * 1024;

#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct Digest {
    /// What the user wrote, one line each, oldest first.
    pub said: Vec<String>,
    /// How many messages have each of the asked words.
    pub hits: Vec<usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry<'a> {
    #[serde(rename = "type", borrow)]
    kind: Option<Cow<'a, str>>,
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

/// `words` as [`fold`] writes them.
pub(super) fn digest(path: &Path, words: &[String]) -> Digest {
    let mut digest = Digest {
        hits: vec![0; words.len()],
        ..Digest::default()
    };
    let always = || true;
    each_message(path, always, |from_user, text| {
        if !words.is_empty() {
            let folded = fold(&text);
            for (hits, word) in digest.hits.iter_mut().zip(words) {
                *hits += usize::from(folded.contains(word.as_str()));
            }
        }
        if from_user && !is_notice(&text) {
            let start: String = text.chars().take(1_000).collect();
            let words: Vec<&str> = start.split_whitespace().collect();
            digest.said.extend(clean(&words.join(" ")));
        }
    });
    digest
}

/// Commands, pasted text and notices stand between tags. Pictures are named in
/// front of what the user wrote about them.
pub(super) fn is_notice(text: &str) -> bool {
    let text = text.trim_start();
    text.starts_with(['<', '[']) && !text.starts_with("[Image #")
}

/// What either side wrote, while `goes_on` is true. What programs answered is
/// left out: it is much longer than the conversation itself.
pub(super) fn each_message(
    path: &Path,
    goes_on: impl Fn() -> bool,
    mut found: impl FnMut(bool, String),
) {
    let Ok(file) = File::open(path) else {
        return;
    };
    let _ = each_line(
        BufReader::with_capacity(256 * 1024, file),
        goes_on,
        |line| {
            let has = |text: &str| memmem::find(line, text.as_bytes()).is_some();
            let from_user = has(r#""type":"user""#);
            if has(r#""tool_result""#) || !(from_user || has(r#""type":"assistant""#)) {
                return;
            }
            let Ok(entry) = serde_json::from_slice::<Entry>(line) else {
                return;
            };
            let from_user = entry.kind.as_deref() == Some("user");
            if entry.is_meta || entry.is_compact_summary {
                return;
            }
            let texts = match entry.message.and_then(|message| message.content) {
                Some(Content::Text(text)) => vec![text],
                Some(Content::Parts(parts)) => parts
                    .into_iter()
                    .filter(|part| part.kind == "text")
                    .filter_map(|part| part.text)
                    .collect(),
                None => return,
            };
            found(from_user, texts.join("\n"));
        },
    );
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
        digest(&path, &words)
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
                "not json".into(),
                user(
                    json!([{"type": "image", "source": {}}, {"type": "text", "text": "see this"}]),
                ),
            ],
            &[],
        );
        assert_eq!(
            found.said,
            ["Refunds are broken", "[Image #2] is wrong", "see this"]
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
            digest(Path::new("/nowhere/at.all"), &["a".into()]).hits,
            [0]
        );
    }
}
