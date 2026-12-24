//! What a session waits for the user to say: a question with options, a
//! permission, or a question at the end of what Claude wrote last. Also what
//! was answered, and whether the session is still where it was.

use std::fs::File;
use std::io::{Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use memchr::memmem;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::digest::{is_notice, lines_in, milliseconds};
use super::{
    is_claude, is_text_direction, process_started_at, read_running_file, records_of, running_file,
    ClaudeState, Place, RunningFile,
};

/// What is open or was said last is at the end of a record.
const TAIL_BYTES: u64 = 4 * 1024 * 1024;
const MAX_CHARS: usize = 8_000;
/// Where a text asks something, as far as anybody still expects an answer.
const LAST_CHARS: usize = 700;

const QUESTIONS: &str = "AskUserQuestion";
/// What these want to do is asked by somebody else in them.
const HELPERS: [&str; 2] = ["Agent", "Task"];
/// What tells most about a call, the best first.
const DETAILS: [&str; 7] = [
    "command",
    "file_path",
    "notebook_path",
    "url",
    "query",
    "plan",
    "description",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "kind"
)]
pub enum Asked {
    Questions {
        call: String,
        /// What Claude wrote before it asked.
        before: Option<String>,
        questions: Vec<AskedQuestion>,
    },
    /// Only when it is certain what for, there is more than that it is asked.
    Permission {
        tool: Option<String>,
        detail: Option<String>,
        before: Option<String>,
    },
    /// Something else that stands on its screen, such as its settings.
    Dialog,
    /// Its turn is over, and what it wrote last asks something.
    Text { text: String },
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AskedQuestion {
    pub question: String,
    pub header: String,
    pub multi_select: bool,
    pub options: Vec<AskedOption>,
    /// Claude Code shows options with a preview in another way.
    pub has_preview: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AskedOption {
    pub label: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Look {
    /// The session.
    pub claude: String,
    /// The program that has it open; another one gets another name.
    pub process: Option<String>,
    pub state: Option<ClaudeState>,
    pub since: Option<u64>,
    pub asks: Option<Asked>,
}

/// What somebody saw before they decided to write something there.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Seen {
    pub claude: String,
    pub process: String,
    /// It must have been in the same state all the time since. Without it, any
    /// state will do in which Claude listens to a new message.
    pub since: Option<u64>,
}

/// What the Claude process `process_id` has open, and what it asks there.
pub fn look(config: &Place, process_id: i32) -> Option<Look> {
    let path = running_file(config, process_id);
    let entry = read_running_file(&path).ok()??;
    if !is_claude(config, process_id, &path, &entry) {
        return None;
    }
    // Its number means another program outside of its own Linux.
    let is_here = !config.is_linux_in_windows();
    let began = is_here.then(|| started_at(process_id)).flatten();
    let asks = asked_by(config, &entry, began);
    Some(Look {
        claude: entry.session_id,
        process: is_here.then(|| name_of(process_id)).flatten(),
        state: entry.state,
        since: entry.since,
        asks,
    })
}

/// `began`: when its program was started.
fn asked_by(config: &Path, entry: &RunningFile, began: Option<u64>) -> Option<Asked> {
    let end = || read(config, &entry.session_id, false);
    match entry.state? {
        ClaudeState::Idle => end().question_in_text(),
        ClaudeState::Working => None,
        ClaudeState::Blocked => Some(match entry.waiting_for.as_deref() {
            Some("permission prompt") => read(config, &entry.session_id, true).permission(began),
            // Older versions do not tell; its screen has to.
            Some("input needed") | None => end().questions().unwrap_or(Asked::Dialog),
            Some(_) => Asked::Dialog,
        }),
    }
}

/// In milliseconds since 1970.
fn started_at(process_id: i32) -> Option<u64> {
    let began = process_started_at(process_id)?;
    let began = began.duration_since(UNIX_EPOCH).ok()?;
    u64::try_from(began.as_millis()).ok()
}

fn name_of(process_id: i32) -> Option<String> {
    Some(format!("{process_id}-{}", started_at(process_id)?))
}

/// Whether the process still has open what was `seen`, and nothing has changed
/// that would make something else of what is written now.
pub fn is_unchanged(config: &Path, process_id: i32, seen: &Seen) -> bool {
    let Ok(Some(entry)) = read_running_file(&running_file(config, process_id)) else {
        return false;
    };
    let listens = matches!(entry.state, Some(ClaudeState::Idle | ClaudeState::Working));
    entry.session_id == seen.claude
        && name_of(process_id).is_some_and(|name| name == seen.process)
        && match seen.since {
            Some(since) => entry.since == Some(since),
            None => listens,
        }
}

/// What came of a question.
#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
pub struct Answers {
    /// The user has turned it down.
    pub declined: bool,
    /// One for each of its questions, in their order.
    pub answers: Vec<String>,
}

/// None while the question `call` has no answer.
pub fn answers(config: &Path, claude: &str, call: &str) -> Option<Answers> {
    let mut found = None;
    each_line(config, claude, |line| {
        if memmem::find(line, call.as_bytes()).is_none()
            || memmem::find(line, br#""tool_result""#).is_none()
        {
            return;
        }
        let Ok(entry) = serde_json::from_slice::<Value>(line) else {
            return;
        };
        let parts = entry["message"]["content"].as_array();
        let Some(result) = parts
            .into_iter()
            .flatten()
            .find(|part| part["type"] == "tool_result" && part["tool_use_id"] == call)
        else {
            return;
        };
        let told = &entry["toolUseResult"];
        found = Some(Answers {
            declined: result["is_error"] == true,
            answers: told["questions"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|question| {
                    told["answers"]
                        .get(question["question"].as_str()?)?
                        .as_str()
                })
                .map(str::to_owned)
                .collect(),
        });
    });
    found
}

/// Which record it is, and how much was written in it by when.
type Written = (PathBuf, u64, SystemTime);

fn open_record(config: &Path, claude: &str) -> Option<(File, Written)> {
    let path = records_of(config, claude)?.into_iter().next()?.path;
    let file = File::open(&path).ok()?;
    let metadata = file.metadata().ok()?;
    let written = (path, metadata.len(), metadata.modified().ok()?);
    Some((file, written))
}

/// As far as it can be read.
fn each_line(config: &Path, claude: &str, found: impl FnMut(&[u8])) {
    if let Some((file, (_, length, _))) = open_record(config, claude) {
        each_line_from(&file, length.saturating_sub(TAIL_BYTES), found);
    }
}

fn each_line_from(mut file: &File, start: u64, found: impl FnMut(&[u8])) {
    if file.seek(SeekFrom::Start(start)).is_ok() {
        let _ = lines_in(file, || true, found);
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    #[serde(rename = "type")]
    kind: String,
    /// Between Claude and a helper that it started itself.
    #[serde(default)]
    is_sidechain: bool,
    #[serde(default)]
    is_meta: bool,
    message: Option<Message>,
}

#[derive(Deserialize)]
struct Message {
    /// The same in all lines that one message is written in.
    id: Option<String>,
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
    id: Option<String>,
    name: Option<String>,
    input: Option<Value>,
    tool_use_id: Option<String>,
}

#[derive(Clone)]
struct Call {
    id: String,
    name: String,
    input: Value,
}

/// The end of a conversation: what is still open in it.
#[derive(Default, Clone)]
struct End {
    /// What Claude wrote last since the user did.
    text: Option<String>,
    /// Calls that have no result yet, the newest last.
    open: Vec<Call>,
    /// The message that they are in.
    message: Option<String>,
    /// Those at work in the background. They have records of their own, but ask
    /// in this session for what they want to do.
    helpers: Vec<Helper>,
    /// Also those are known that began long ago.
    has_all_helpers: bool,
}

#[derive(Clone)]
struct Helper {
    id: String,
    began: Option<u64>,
}

/// The ends that were read last. As long as something is asked, it is looked at
/// again and again, and mostly nothing was written since.
static KNOWN: Mutex<Vec<(Written, End)>> = Mutex::new(Vec::new());
const MAX_KNOWN: usize = 32;

/// `all_helpers`: the whole record is looked through for them.
fn read(config: &Path, claude: &str, all_helpers: bool) -> End {
    let Some((file, written)) = open_record(config, claude) else {
        return End::default();
    };
    let known = || KNOWN.lock().expect("known ends");
    if let Some((_, end)) = known()
        .iter()
        .find(|(other, end)| *other == written && (end.has_all_helpers || !all_helpers))
    {
        return end.clone();
    }
    let start = written.1.saturating_sub(TAIL_BYTES);
    let mut end = End {
        has_all_helpers: all_helpers || start == 0,
        ..End::default()
    };
    if all_helpers && start > 0 {
        each_line_from(&file, 0, |line| end.take_helpers(line));
    }
    each_line_from(&file, start, |line| end.take(line));
    let mut known = known();
    known.retain(|((path, ..), _)| *path != written.0);
    let too_many = (known.len() + 1).saturating_sub(MAX_KNOWN);
    known.drain(..too_many);
    known.push((written, end.clone()));
    end
}

/// The helper that goes on in the background after the call with this result.
fn helper_in(line: &[u8]) -> Option<Helper> {
    let has = |text: &str| memmem::find(line, text.as_bytes()).is_some();
    if !has(r#""async_launched""#) && !has(r#""resumedAgentId""#) {
        return None;
    }
    let entry: Value = serde_json::from_slice(line).ok()?;
    if entry["type"] != "user" || entry["isSidechain"] == true || entry["isMeta"] == true {
        return None;
    }
    let told = &entry["toolUseResult"];
    let launched = match told["status"].as_str() {
        Some("async_launched") => told["agentId"].as_str().or(told["taskId"].as_str()),
        _ => told["resumedAgentId"].as_str(),
    };
    Some(Helper {
        id: launched?.to_owned(),
        began: entry["timestamp"].as_str().and_then(milliseconds),
    })
}

impl End {
    fn take_helpers(&mut self, line: &[u8]) {
        // The notice that one is done also comes in other kinds of lines.
        self.helpers.retain(|Helper { id, .. }| {
            let notice = format!("<task-id>{id}</task-id>");
            memmem::find(line, notice.as_bytes()).is_none()
        });
        self.helpers.extend(helper_in(line));
    }

    fn take(&mut self, line: &[u8]) {
        self.take_helpers(line);
        let has = |text: &str| memmem::find(line, text.as_bytes()).is_some();
        if !has(r#""type":"user""#) && !has(r#""type":"assistant""#) {
            return;
        }
        let Ok(entry) = serde_json::from_slice::<Entry>(line) else {
            return;
        };
        if entry.is_sidechain || entry.is_meta {
            return;
        }
        let Some(Message { id, content }) = entry.message else {
            return;
        };
        let Some(content) = content else {
            return;
        };
        let parts = match content {
            Content::Text(text) => vec![Part {
                kind: "text".into(),
                text: Some(text),
                id: None,
                name: None,
                input: None,
                tool_use_id: None,
            }],
            Content::Parts(parts) => parts,
        };
        match entry.kind.as_str() {
            "assistant" => {
                // Claude goes on only when it has all results, also one that is
                // too long to be read here.
                if id.is_some() && id != self.message {
                    self.open.clear();
                    self.message = id;
                }
                parts
                    .into_iter()
                    .for_each(|part| self.take_from_claude(part));
            }
            "user" => parts.into_iter().for_each(|part| self.take_from_user(part)),
            _ => {}
        }
    }

    fn take_from_claude(&mut self, part: Part) {
        match part.kind.as_str() {
            "text" => {
                let text = part.text.as_deref().and_then(readable);
                self.text = text.or(self.text.take());
            }
            "tool_use" => {
                if let (Some(id), Some(name)) = (part.id, part.name) {
                    let input = part.input.unwrap_or_default();
                    self.open.push(Call { id, name, input });
                }
            }
            _ => {}
        }
    }

    fn take_from_user(&mut self, part: Part) {
        if let Some(id) = part.tool_use_id {
            self.open.retain(|call| call.id != id);
            return;
        }
        let Some(text) = part.text else { return };
        // A notice can come while a call goes on; a message ends the turn, also
        // one whose calls never got a result.
        if !is_notice(&text) || text.trim_start().starts_with("[Request interrupted") {
            *self = Self {
                helpers: std::mem::take(&mut self.helpers),
                has_all_helpers: self.has_all_helpers,
                ..Self::default()
            };
        }
    }

    fn questions(self) -> Option<Asked> {
        let call = self.open.into_iter().rfind(|call| call.name == QUESTIONS)?;
        let questions = call.input["questions"]
            .as_array()?
            .iter()
            .map(question_in)
            .collect::<Option<Vec<_>>>()
            .filter(|questions| !questions.is_empty())?;
        Some(Asked::Questions {
            call: call.id,
            before: self.text,
            questions,
        })
    }

    /// `began`: when its program was started. Helpers end with it.
    fn permission(self, began: Option<u64>) -> Asked {
        let is_at_work = |helper: &Helper| match (helper.began, began) {
            (Some(helper), Some(began)) => helper >= began,
            _ => true,
        };
        let has_helper = self.helpers.iter().any(is_at_work);
        let certain = match &self.open[..] {
            [call] if !has_helper && !HELPERS.contains(&&*call.name) => Some(call),
            _ => None,
        };
        Asked::Permission {
            tool: certain.map(|call| call.name.clone()),
            detail: certain.and_then(|call| {
                let detail = DETAILS.iter().find_map(|key| call.input[key].as_str());
                readable(detail?)
            }),
            before: self.text,
        }
    }

    fn question_in_text(self) -> Option<Asked> {
        let text = self.text.filter(|text| asks_something(text))?;
        Some(Asked::Text { text })
    }
}

fn question_in(question: &Value) -> Option<AskedQuestion> {
    let text = |value: &Value| value.as_str().and_then(readable);
    let options = question["options"].as_array()?;
    Some(AskedQuestion {
        question: text(&question["question"])?,
        header: text(&question["header"]).unwrap_or_default(),
        multi_select: question["multiSelect"] == true,
        options: options
            .iter()
            .map(|option| {
                Some(AskedOption {
                    label: text(&option["label"])?,
                    description: text(&option["description"]).unwrap_or_default(),
                })
            })
            .collect::<Option<_>>()?,
        has_preview: options.iter().any(|option| option["preview"].is_string()),
    })
}

/// Keeps the lines. Of a long text the end is what matters.
pub(super) fn readable(text: &str) -> Option<String> {
    let kept = |letter: &char| {
        matches!(letter, '\n' | '\t') || !(letter.is_control() || is_text_direction(*letter))
    };
    let text: String = text.chars().filter(kept).collect();
    let text = text.trim();
    let length = text.chars().count();
    if length == 0 {
        return None;
    }
    Some(match length.checked_sub(MAX_CHARS) {
        None | Some(0) => text.to_owned(),
        Some(more) => format!("…{}", text.chars().skip(more).collect::<String>()),
    })
}

/// Code and links also have question marks.
fn asks_something(text: &str) -> bool {
    let mut is_code = false;
    let mut said = String::new();
    for line in text.lines() {
        if line.trim_start().starts_with("```") {
            is_code = !is_code;
        } else if !is_code {
            said.extend(line.split('`').step_by(2));
            said.push('\n');
        }
    }
    let skipped = said.chars().count().saturating_sub(LAST_CHARS);
    let last: Vec<char> = said.chars().skip(skipped).collect();
    last.iter().enumerate().any(|(at, letter)| {
        matches!(letter, '?' | '？' | '؟')
            && !last.get(at + 1).is_some_and(|next| {
                next.is_alphanumeric() || matches!(next, '=' | '&' | '/' | '.' | ':' | '%')
            })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;
    use tempfile::{tempdir, TempDir};

    const ID: &str = "0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a01";
    const OTHER: &str = "0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a02";

    fn asks(id: &str) -> Value {
        json!({"type": "assistant", "message": {"content": [{
            "type": "tool_use", "id": id, "name": "AskUserQuestion",
            "input": {"questions": [
                {"question": "Where?", "header": "Place", "multiSelect": false, "options": [
                    {"label": "A table", "description": "of its own"}, {"label": "The order"}]},
                {"question": "Which?", "header": "Ways", "multiSelect": true, "options": [
                    {"label": "Card", "description": "", "preview": "x"}]}]}}]}})
    }

    fn runs(id: &str, name: &str, input: Value) -> Value {
        json!({"type": "assistant", "message": {"content": [
            {"type": "tool_use", "id": id, "name": name, "input": input}]}})
    }

    fn says(text: &str) -> Value {
        json!({"type": "assistant", "message": {"content": [{"type": "text", "text": text}]}})
    }

    fn user(text: &str) -> Value {
        json!({"type": "user", "message": {"content": text}})
    }

    fn result(id: &str) -> Value {
        json!({"type": "user", "message": {"content": [
            {"type": "tool_result", "tool_use_id": id, "content": "done"}]}})
    }

    fn end(lines: &[Value]) -> End {
        let mut end = End::default();
        for line in lines {
            end.take(line.to_string().as_bytes());
        }
        end
    }

    #[test]
    fn finds_the_question_that_has_no_answer() {
        let lines = [
            user("write the refunds"),
            says("I can keep them in two places."),
            runs("t0", "Bash", json!({"command": "ls"})),
            result("t0"),
            asks("t1"),
        ];
        let Some(Asked::Questions {
            call,
            before,
            questions,
        }) = end(&lines).questions()
        else {
            panic!("nothing is asked");
        };
        assert_eq!(call, "t1");
        assert_eq!(before.as_deref(), Some("I can keep them in two places."));
        assert_eq!(
            questions[0],
            AskedQuestion {
                question: "Where?".into(),
                header: "Place".into(),
                multi_select: false,
                options: vec![
                    AskedOption {
                        label: "A table".into(),
                        description: "of its own".into()
                    },
                    AskedOption {
                        label: "The order".into(),
                        description: String::new()
                    },
                ],
                has_preview: false,
            }
        );
        assert!(questions[1].multi_select && questions[1].has_preview);

        let answered = [&lines[..], &[result("t1")]].concat();
        assert_eq!(end(&answered).questions(), None);
        // It crashed with the question open, and went on with something else.
        let crashed = [&lines[..], &[user("go on")]].concat();
        assert_eq!(end(&crashed).questions(), None);
        let noticed = [&lines[..], &[user("<task-notification>")]].concat();
        assert!(end(&noticed).questions().is_some());
    }

    #[test]
    fn leaves_out_what_a_helper_asks() {
        let mut line = asks("t1");
        line["isSidechain"] = true.into();
        assert_eq!(end(&[line]).questions(), None);
    }

    #[test]
    fn tells_what_a_permission_is_for_only_when_it_is_certain() {
        let list = runs(
            "t1",
            "Bash",
            json!({"command": "rm -r build", "description": "Clean"}),
        );
        let write = runs("t2", "Write", json!({"file_path": "/a/b.rs"}));
        let permission = |tool: Option<&str>, detail: Option<&str>| Asked::Permission {
            tool: tool.map(str::to_owned),
            detail: detail.map(str::to_owned),
            before: None,
        };
        assert_eq!(
            end(std::slice::from_ref(&list)).permission(None),
            permission(Some("Bash"), Some("rm -r build"))
        );
        assert_eq!(end(&[list, write]).permission(None), permission(None, None));
        let helper = runs("t3", "Task", json!({"description": "Look"}));
        assert_eq!(end(&[helper]).permission(None), permission(None, None));
    }

    #[test]
    fn does_not_take_the_wish_of_a_helper_for_that_of_claude() {
        let test = runs("t9", "Bash", json!({"command": "pnpm test"}));
        let tool_since = |lines: &[Value], began: Option<u64>| match end(lines).permission(began) {
            Asked::Permission { tool, .. } => tool,
            _ => None,
        };
        let tool = |lines: &[Value]| tool_since(lines, Some(1_000));
        let known = Some("Bash".to_owned());
        for told in [
            json!({"status": "async_launched", "agentId": "a1"}),
            json!({"status": "async_launched", "taskId": "a1"}),
            json!({"success": true, "resumedAgentId": "a1"}),
        ] {
            let mut launched = result("t1");
            launched["toolUseResult"] = told;
            launched["timestamp"] = "1970-01-01T00:00:02.000Z".into();
            let begun = [runs("t1", "Agent", json!({})), launched];
            let at_work = [&begun[..], &[user("and the tests"), test.clone()]].concat();
            assert_eq!(tool(&at_work), None);
            // It ended with the program that had the session open then.
            assert_eq!(tool_since(&at_work, Some(2_001)), known);

            let mut other = json!({"type": "attachment", "text": "<task-id>a2</task-id>"});
            let still = [&begun[..], &[other.clone(), test.clone()]].concat();
            assert_eq!(tool(&still), None);
            other["text"] = "<task-notification>\n<task-id>a1</task-id>".into();
            let done = [&begun[..], &[other, test.clone()]].concat();
            assert_eq!(tool(&done), known);
        }
        let mut over = result("t1");
        over["toolUseResult"] = json!({"status": "completed", "agentId": "a1"});
        assert_eq!(tool(&[runs("t1", "Agent", json!({})), over, test]), known);
    }

    #[test]
    fn has_all_results_once_claude_goes_on() {
        let of = |message: &str, mut line: Value| {
            line["message"]["id"] = message.into();
            line
        };
        let look = of("m1", runs("t1", "Read", json!({"file_path": "/a.png"})));
        let list = of("m1", runs("t2", "Bash", json!({"command": "ls"})));
        let build = of("m2", runs("t3", "Bash", json!({"command": "make"})));
        // The result of the first one holds a picture and is too long to read.
        assert!(matches!(
            end(&[look.clone(), build]).permission(None),
            Asked::Permission { detail: Some(detail), .. } if detail == "make"
        ));
        assert!(matches!(
            end(&[look, list]).permission(None),
            Asked::Permission { tool: None, .. }
        ));
    }

    #[test]
    fn knows_when_a_text_asks_something() {
        for text in [
            "Shall I push it?",
            "Shall I?\n\n- a: yes\n- b: no",
            "**a** or **b?** I would take a.",
            "Göndereyim mi?)",
        ] {
            assert!(asks_something(text), "{text}");
        }
        let long_ago = format!("Why? {}", "Because it is so. ".repeat(60));
        for text in [
            "Done.",
            "```\nlet a = b ? c : d;\n```\nDone.",
            "Use `a ? b : c` there.",
            "See https://example.com/?q=1",
            &long_ago,
        ] {
            assert!(!asks_something(text), "{text}");
        }
    }

    #[test]
    fn takes_only_the_last_text_of_a_turn_that_is_over() {
        let text = |lines: &[Value]| end(lines).question_in_text();
        assert_eq!(
            text(&[
                user("go"),
                says("Which one?"),
                says("Shall I push\u{7} it?")
            ]),
            Some(Asked::Text {
                text: "Shall I push it?".into()
            })
        );
        assert_eq!(text(&[says("Which one?"), says("Done.")]), None);
        assert_eq!(text(&[says("Which one?"), user("the first")]), None);
        assert_eq!(
            text(&[says("Which one?"), user("[Request interrupted by user]")]),
            None
        );
    }

    #[test]
    fn keeps_the_end_of_a_long_text() {
        let long = format!("start {}end?", "a ".repeat(MAX_CHARS));
        let kept = readable(&long).unwrap();
        assert!(kept.starts_with('…') && kept.ends_with("end?"));
        assert_eq!(kept.chars().count(), MAX_CHARS + 1);
    }

    struct Setup {
        dir: TempDir,
    }

    impl Setup {
        fn new(lines: &[Value]) -> Self {
            let dir = tempdir().unwrap();
            fs::create_dir_all(dir.path().join("sessions")).unwrap();
            fs::create_dir_all(dir.path().join("projects/-shop")).unwrap();
            let text: Vec<_> = lines.iter().map(Value::to_string).collect();
            fs::write(
                dir.path().join(format!("projects/-shop/{ID}.jsonl")),
                text.join("\n"),
            )
            .unwrap();
            Self { dir }
        }

        /// As if this test were a Claude.
        fn runs(&self, file: Value) -> i32 {
            let process_id = std::process::id() as i32;
            fs::write(running_file(self.dir.path(), process_id), file.to_string()).unwrap();
            process_id
        }
    }

    #[test]
    fn reads_a_record_again_only_when_it_has_changed() {
        let setup = Setup::new(&[asks("t1")]);
        let path = setup.dir.path().join(format!("projects/-shop/{ID}.jsonl"));
        let call = || match read(setup.dir.path(), ID, false).questions() {
            Some(Asked::Questions { call, .. }) => call,
            _ => "none".into(),
        };
        assert_eq!(call(), "t1");
        let written = fs::metadata(&path).unwrap().modified().unwrap();
        fs::write(&path, asks("t2").to_string()).unwrap();
        let file = File::options().write(true).open(&path).unwrap();
        file.set_modified(written).unwrap();
        assert_eq!(call(), "t1");
        file.set_modified(written + std::time::Duration::from_secs(1))
            .unwrap();
        assert_eq!(call(), "t2");
        fs::write(&path, format!("{}\n{}", asks("t2"), result("t2"))).unwrap();
        assert_eq!(call(), "none");
    }

    #[test]
    fn knows_a_helper_that_began_long_ago() {
        let mut launched = result("t1");
        launched["toolUseResult"] = json!({"status": "async_launched", "agentId": "a1"});
        let long = result(&"x".repeat(TAIL_BYTES as usize / 4));
        let test = runs("t9", "Bash", json!({"command": "pnpm test"}));
        let since_then = [long.clone(), long.clone(), long.clone(), long, test];
        let tool = |lines: &[Value]| {
            let setup = Setup::new(lines);
            // What is known without them does not count for this.
            assert!(!read(setup.dir.path(), ID, false).has_all_helpers);
            match read(setup.dir.path(), ID, true).permission(None) {
                Asked::Permission { tool, .. } => tool,
                _ => None,
            }
        };
        let known = Some("Bash".to_owned());
        assert_eq!(tool(&[&[launched.clone()][..], &since_then].concat()), None);
        let done = json!({"type": "attachment", "text": "<task-id>a1</task-id>"});
        assert_eq!(tool(&[&[launched, done][..], &since_then].concat()), known);
    }

    #[test]
    fn reads_what_came_of_a_question() {
        let mut answered = result("t1");
        answered["toolUseResult"] = json!({
            "questions": [{"question": "Where?"}, {"question": "Which?"}],
            "answers": {"Which?": "Card, Cash", "Where?": "The order"}});
        let setup = Setup::new(&[asks("t1"), answered]);
        assert_eq!(
            answers(setup.dir.path(), ID, "t1"),
            Some(Answers {
                declined: false,
                answers: vec!["The order".into(), "Card, Cash".into()],
            })
        );
        assert_eq!(answers(setup.dir.path(), ID, "t2"), None);

        let mut declined = result("t1");
        declined["message"]["content"][0]["is_error"] = true.into();
        declined["toolUseResult"] = "User rejected tool use".into();
        let setup = Setup::new(&[asks("t1"), declined]);
        assert_eq!(
            answers(setup.dir.path(), ID, "t1"),
            Some(Answers {
                declined: true,
                answers: Vec::new(),
            })
        );
    }

    #[test]
    fn asks_what_its_state_says() {
        let setup = Setup::new(&[says("Which one?"), asks("t1")]);
        let kind = |status: &str, waiting_for: Option<&str>| {
            let mut file = json!({"sessionId": ID, "kind": "interactive", "status": status});
            if let Some(waiting_for) = waiting_for {
                file["waitingFor"] = waiting_for.into();
            }
            let process_id = setup.runs(file);
            let file = read_running_file(&running_file(setup.dir.path(), process_id));
            let asked = asked_by(setup.dir.path(), &file.unwrap().unwrap(), None);
            serde_json::to_value(asked).unwrap()["kind"].clone()
        };
        assert_eq!(kind("waiting", Some("input needed")), "questions");
        assert_eq!(kind("waiting", None), "questions");
        assert_eq!(kind("waiting", Some("permission prompt")), "permission");
        assert_eq!(kind("waiting", Some("dialog open")), "dialog");
        assert_eq!(kind("idle", None), "text");
        assert_eq!(kind("busy", None), Value::Null);
    }

    #[test]
    fn notices_that_something_else_is_open() {
        let setup = Setup::new(&[]);
        let config = setup.dir.path();
        let file = |id: &str, status: &str, since: u64| json!({"sessionId": id, "kind": "interactive", "status": status, "statusUpdatedAt": since});
        let process_id = setup.runs(file(ID, "waiting", 5));
        let seen = |since: Option<u64>| Seen {
            claude: ID.into(),
            process: name_of(process_id).unwrap(),
            since,
        };
        assert!(is_unchanged(config, process_id, &seen(Some(5))));
        // What is written would be the answer to what it asks.
        assert!(!is_unchanged(config, process_id, &seen(None)));
        setup.runs(file(ID, "waiting", 6));
        assert!(!is_unchanged(config, process_id, &seen(Some(5))));
        for status in ["idle", "busy"] {
            setup.runs(file(ID, status, 7));
            assert!(is_unchanged(config, process_id, &seen(None)), "{status}");
        }
        let another = Seen {
            process: format!("{process_id}-1"),
            ..seen(None)
        };
        assert!(!is_unchanged(config, process_id, &another));
        setup.runs(file(OTHER, "idle", 7));
        assert!(!is_unchanged(config, process_id, &seen(None)));
        fs::remove_file(running_file(config, process_id)).unwrap();
        assert!(!is_unchanged(config, process_id, &seen(None)));
    }
}
