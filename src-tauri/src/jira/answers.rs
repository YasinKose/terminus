//! What `acli` 1.3 says, as the page knows it. An answer that is not whole is
//! refused, and nothing of it is ever told: it holds texts of Jira.

use std::process::Output;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Deserializer};
use serde_json::Value;

use super::adf::markdown;
use super::run::valid_key;
use super::{
    dates, error, or_nothing, project_of, JiraCategory, JiraComment, JiraIssue, JiraRef, JiraRow,
    JiraStatus, JiraSubtask,
};
use crate::ErrorPayload;

/// Of an issue, the newest ones.
pub(super) const MAX_COMMENTS: usize = 20;
/// What `acli` itself says without a network, in English for everybody. Jira
/// speaks the language of the account, so its sentences tell no cause.
const NO_NETWORK: [&str; 3] = [
    "failed to retrieve authenticated status",
    "failed to parse JQL",
    "failed to fetch work item details",
];
const NO_REASON: &str = "acli ended with an error";
const MAX_REASON_CHARS: usize = 512;
/// Of a line, before it is looked through. That takes long when it is.
const MAX_LINE_BYTES: usize = 4 * 1024;

pub(super) fn unreadable() -> ErrorPayload {
    let message = "acli gave an answer that Terminus cannot read";
    error("JIRA_RESPONSE", message)
}

/// What a call answered, or why it did not.
pub(super) fn said(output: Output) -> Result<Vec<u8>, ErrorPayload> {
    if output.status.success() {
        return Ok(output.stdout);
    }
    let reason = reason(&output.stderr);
    Err(known_cause(&reason).unwrap_or_else(|| {
        let told = told(&reason).unwrap_or(NO_REASON.into());
        error("JIRA_RESPONSE", told)
    }))
}

/// A sentence of `acli` itself, which has a code instead.
fn known_cause(reason: &str) -> Option<ErrorPayload> {
    if reason.contains("unauthorized") && reason.contains("auth login") {
        return Some(error("JIRA_AUTH", "acli is not logged in to Jira"));
    }
    let is_offline = NO_NETWORK.contains(&reason);
    is_offline.then(|| error("JIRA_NETWORK", "acli could not reach Jira"))
}

/// The line that says why a call failed.
fn reason(stderr: &[u8]) -> String {
    let text = plain(stderr);
    let lines = || text.lines().map(|line| line.trim_start_matches(['✗', ' ']));
    let reason = lines().find_map(|line| line.strip_prefix("Error: "));
    let reason = reason.or_else(|| lines().find(|line| !line.trim().is_empty()));
    reason.unwrap_or_default().trim().to_owned()
}

/// What the page can show of it, if that says anything.
fn told(reason: &str) -> Option<String> {
    let reason = without_secrets(before_json(beginning(reason)));
    let says_something = reason.contains(char::is_alphanumeric);
    says_something.then(|| reason.chars().take(MAX_REASON_CHARS).collect())
}

/// The sentence with which Jira has refused to change a status, in the language of
/// the account. None when only `acli` says that something went wrong: Jira can have
/// heard of the change all the same. Its report is described nowhere, and an error
/// can come after the change has worked, so what has changed only the issue itself
/// says.
pub(super) fn refusal(output: &Output) -> Option<String> {
    let report: Option<Value> = serde_json::from_slice(&output.stdout).ok();
    let failure = report.as_ref().and_then(failure_in);
    let mut reasons = vec![failure.map(|why| plain(why.as_bytes()))];
    if !output.status.success() {
        let said = plain(&output.stdout);
        let mut lines = said.lines().map(str::trim);
        let marked = lines.find_map(|line| line.strip_prefix('✗'));
        reasons.extend([Some(reason(&output.stderr)), marked.map(str::to_owned)]);
    }
    let reasons = reasons.into_iter().flatten();
    reasons
        .filter(|reason| !is_of_acli(reason))
        .find_map(|reason| told(&reason))
}

/// Whether `acli` says this itself, or what it is written with (Go): that it could
/// not reach Jira, for example, or that it has crashed. In English for everybody.
fn is_of_acli(reason: &str) -> bool {
    const SIGNS: [&str; 20] = [
        "command execution failed",
        "request failed with status",
        // Before the address that did not answer.
        "Get \"http",
        "Post \"http",
        "Put \"http",
        "dial tcp",
        "read tcp",
        "write tcp",
        "net/http",
        "http2:",
        "tls:",
        "x509:",
        "i/o timeout",
        "deadline exceeded",
        "context canceled",
        "connection reset",
        "connection refused",
        "broken pipe",
        "no such host",
        "network is unreachable",
    ];
    let reason = reason.trim();
    known_cause(reason).is_some()
        || SIGNS.iter().any(|sign| reason.contains(sign))
        || reason.ends_with("EOF")
        || reason.starts_with("panic:")
        || reason.starts_with("fatal error:")
        || is_no_answer(&reason.to_ascii_lowercase())
}

/// Whether something before Jira has answered, or nobody can read what came. Jira
/// can have the change by then, or still make it. `reason` is in small letters.
fn is_no_answer(reason: &str) -> bool {
    const SIGNS: [&str; 14] = [
        "internal server error",
        "bad gateway",
        "service unavailable",
        "gateway timeout",
        "gateway time-out",
        "upstream request timeout",
        "giving up after",
        // With what it is, unlike in a sentence about a field.
        "invalid character '",
        "unexpected end of json input",
        "cannot unmarshal",
        "error reading response body",
        "failed to generate json",
        "<html",
        "<!doctype",
    ];
    SIGNS.iter().any(|sign| reason.contains(sign)) || has_unclear_status(reason)
}

/// Whether it has the number of an HTTP status that leaves open what was done. A
/// sentence of Jira can have such a number, too, so it counts only where a status
/// is: after a word for it, before its own words, or as all that is said, also
/// after a colon. Some statuses have no words.
fn has_unclear_status(reason: &str) -> bool {
    const ITS_WORDS: [&str; 10] = [
        "server error",
        "service temporarily unavailable",
        "request timeout",
        "request time-out",
        "too early",
        "too many requests",
        "not implemented",
        "proxy error",
        "http version not supported",
        "insufficient storage",
    ];
    let is_unclear = |word: &str| {
        let is_number = word.len() == 3 && word.bytes().all(|byte| byte.is_ascii_digit());
        is_number && (word.starts_with('5') || ["408", "425", "429"].contains(&word))
    };
    let words: Vec<&str> = reason
        .split(|char: char| char.is_whitespace() || matches!(char, ':' | '=' | '"' | '(' | ')'))
        .map(|word| word.trim_end_matches(['.', ',']))
        .filter(|word| !word.is_empty())
        .collect();
    let is_status = |at: usize| match &words[..at] {
        [.., "status" | "statuscode"] | [.., "status", "code"] | [.., "http", "error"] => true,
        [.., before] if before.starts_with("http") => true,
        _ => {
            // As many as the longest of them has.
            let after: Vec<&str> = words[at + 1..].iter().take(4).copied().collect();
            let after = after.join(" ");
            ITS_WORDS.iter().any(|its| after.starts_with(its))
        }
    };
    let last = reason.rsplit(':').next().unwrap_or_default();
    is_unclear(last.trim()) || (0..words.len()).any(|at| is_unclear(words[at]) && is_status(at))
}

/// Why a report says that nothing has changed.
fn failure_in(report: &Value) -> Option<&str> {
    const ERRORS: [&str; 3] = ["error", "errors", "errorMessages"];
    let results = report.get("results").unwrap_or(report);
    let results = results
        .as_array()
        .map_or(std::slice::from_ref(results), Vec::as_slice);
    let results = || results.iter().chain([report]);
    // Not even when it says something else as well.
    if results().any(|result| result["status"] == "SUCCESS") {
        return None;
    }
    let has_failed = |result: &&Value| {
        result["status"] == "FAILURE" || ERRORS.iter().any(|name| says_something(&result[name]))
    };
    let result = results().find(has_failed)?;
    let mut reasons = ["message"].iter().chain(&ERRORS);
    reasons.find_map(|name| sentence_in(&result[name]))
}

fn says_something(value: &Value) -> bool {
    match value {
        Value::Null | Value::Bool(false) => false,
        Value::Bool(true) => true,
        Value::Number(number) => number.as_f64() != Some(0.0),
        Value::String(text) => !text.trim().is_empty(),
        Value::Array(all) => !all.is_empty(),
        Value::Object(all) => !all.is_empty(),
    }
}

fn sentence_in(value: &Value) -> Option<&str> {
    match value {
        Value::String(text) => Some(text.as_str()).filter(|text| !text.trim().is_empty()),
        Value::Array(all) => all.iter().find_map(sentence_in),
        Value::Object(all) => {
            let message = all.get("message").and_then(sentence_in);
            message.or_else(|| all.values().find_map(sentence_in))
        }
        _ => None,
    }
}

/// Without the last word if there is more: half of a key does not look like one.
fn beginning(line: &str) -> &str {
    if line.len() <= MAX_LINE_BYTES {
        return line;
    }
    let is_end = |at: &usize| line.is_char_boundary(*at);
    let end = (0..=MAX_LINE_BYTES).rev().find(is_end).unwrap_or(0);
    let words = line[..end].rsplit_once(char::is_whitespace);
    words.map_or("", |(words, _)| words)
}

/// Raw answers hold texts of issues. Sentences have quotes, brackets and braces,
/// too, but a brace only as in "Field {0} is required".
fn before_json(line: &str) -> &str {
    let is_begin = |(at, begin): &(usize, &str)| {
        let rest = &line[at + begin.len()..];
        if *begin == "[" {
            return rest.trim_start_matches('\\').starts_with('"');
        }
        let is_part = |char: char| char.is_alphanumeric() || char == '_';
        let name = rest.split_once('}').map(|(name, _)| name);
        !name.is_some_and(|name| !name.is_empty() && name.chars().all(is_part))
    };
    let Some((begin, _)) = line.match_indices(['{', '[']).find(is_begin) else {
        return line;
    };
    let before = line[..begin].trim_end_matches('[');
    let before = before.strip_suffix('"').unwrap_or(before);
    before.trim_end_matches([' ', ':'])
}

/// Whether a query was refused because this Jira knows no sprints. Its sentence
/// is in the language of the account, but the name of the field is in each.
pub(super) fn has_no_sprints(error: &ErrorPayload) -> bool {
    error.code == "JIRA_RESPONSE"
        && error.message.starts_with("failed to parse JQL query")
        && error.message.to_lowercase().contains("sprint")
}

/// Whether Jira may have said that there is no such issue. That is in the language of
/// the account, so it is what is left when nothing has gone wrong on the way.
pub(super) fn may_be_missing(error: &ErrorPayload) -> bool {
    error.code == "JIRA_RESPONSE" && error.message != NO_REASON && !is_of_acli(&error.message)
}

/// Without colours, and without all that nobody sees.
fn plain(said: &[u8]) -> String {
    let said = String::from_utf8_lossy(said);
    let mut chars = said.chars().peekable();
    let mut text = String::new();
    while let Some(char) = chars.next() {
        match char {
            '\u{1b}' if chars.next_if_eq(&'[').is_some() => {
                // A colour: its numbers, and the letter that ends it.
                while chars.next_if(|next| matches!(next, ' '..='?')).is_some() {}
                chars.next_if(|next| matches!(next, '@'..='~'));
            }
            '\n' | '\r' => text.push('\n'),
            '\t' => text.push(' '),
            _ if is_invisible(char) => {}
            _ => text.push(char),
        }
    }
    text
}

/// A title or the name of a person, without what nobody sees in it. The name of a
/// status is none: Jira knows that only as it is.
fn visible<'de, D: Deserializer<'de>>(value: D) -> Result<String, D::Error> {
    let is_joiner = |char: char| matches!(char, '\u{200c}' | '\u{200d}');
    let text = String::deserialize(value)?;
    let chars = text.chars().filter_map(|char| match char {
        '\n' | '\r' | '\t' => Some(' '),
        // They join letters and emoji.
        _ if is_joiner(char) => Some(char),
        _ => (!is_invisible(char)).then_some(char),
    });
    Ok(chars.collect())
}

/// Or turns the characters around it.
pub(super) fn is_invisible(char: char) -> bool {
    char.is_control()
        || matches!(char, '\u{ad}' | '\u{61c}' | '\u{180e}' | '\u{feff}')
        || matches!(char, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}')
        || matches!(char, '\u{2060}'..='\u{206f}' | '\u{e0000}'..='\u{e007f}')
}

/// Keys, passwords and addresses, as far as they look like it.
fn without_secrets(line: &str) -> String {
    const NAMES: [&str; 6] = [
        "token",
        "password",
        "secret",
        "authorization",
        "apikey",
        "bearer",
    ];
    let line = without_urls(line);
    let mut words = Vec::new();
    let mut is_secret = false;
    let mut is_after_basic = false;
    for word in line.split_whitespace() {
        let lower = word.to_lowercase();
        let name = lower.replace(['-', '_'], "");
        let is_named = NAMES.iter().any(|one| name.contains(one));
        let value = word.split_once([':', '=']).map(|(_, value)| value);
        let is_hidden = is_secret
            || is_named && value.is_some_and(|value| !value.is_empty())
            || is_after_basic && looks_encoded(word)
            || is_address(word)
            || has_query(word)
            || has_key(word);
        // How somebody logs in stands before their password.
        let scheme = lower.rsplit([':', '=']).next().unwrap_or_default();
        is_after_basic = scheme == "basic";
        is_secret = is_named && value == Some("")
            || scheme.ends_with("bearer")
            || is_after_basic && is_hidden;
        words.push(if is_hidden { "…" } else { word });
    }
    words.join(" ")
}

/// Addresses can hold the whole query. In quotes one goes up to the last quote,
/// also with spaces in it.
fn without_urls(line: &str) -> String {
    // As long as the line itself, so that places in it are the same.
    let lower = line.to_ascii_lowercase();
    let next = |from: usize| {
        let begins = ["http://", "https://"].map(|it| lower[from..].find(it));
        begins.into_iter().flatten().min().map(|at| from + at)
    };
    let mut text = String::new();
    let mut from = 0;
    while let Some(begin) = next(from) {
        text.push_str(&line[from..begin]);
        let quote = text.chars().last();
        let quote = quote.filter(|char| ['"', '\''].contains(char));
        text.push('…');
        let end = line[begin..].find(|char: char| match quote {
            Some(quote) => char == quote,
            None => char.is_whitespace(),
        });
        from = end.map_or(line.len(), |end| begin + end);
    }
    text + &line[from..]
}

/// "Basic" is also a word of sentences, such as "Basic authentication".
fn looks_encoded(word: &str) -> bool {
    let is_strange = |char: char| char.is_ascii_uppercase() || char.is_ascii_digit() || char == '=';
    word.chars().skip(1).any(is_strange)
}

fn has_query(word: &str) -> bool {
    let query = word.split_once('?');
    query.is_some_and(|(_, query)| query.contains('='))
}

fn is_address(word: &str) -> bool {
    let is_part = |char: char| char.is_alphanumeric();
    word.split_once('@')
        .is_some_and(|(name, host)| name.ends_with(is_part) && host.starts_with(is_part))
}

/// Letters and digits without an end, as no word has them.
fn has_key(word: &str) -> bool {
    let is_part = |char: char| char.is_ascii_alphanumeric() || "_+=~-".contains(char);
    word.split(|char| !is_part(char)).any(|run| {
        let has = |is: fn(&u8) -> bool| run.as_bytes().iter().any(is);
        run.len() >= 20 && has(u8::is_ascii_digit) && has(u8::is_ascii_alphabetic)
    })
}

/// Whose Jira it is. The page never sees the account.
#[derive(Clone, PartialEq)]
pub(super) struct Identity {
    pub site: String,
    account: String,
}

pub(super) fn identity(said: &[u8]) -> Result<Identity, ErrorPayload> {
    let text = plain(said);
    let only = |label: &str| {
        let lines = text.lines().filter_map(|line| line.trim().split_once(':'));
        let mut values = lines.filter(|(name, _)| *name == label);
        let (_, value) = values.next()?;
        let value = Some(value.trim()).filter(|value| !value.is_empty());
        // Of two accounts it would not be known which one is meant.
        value.filter(|_| values.next().is_none())
    };
    let site = only("Site").and_then(origin).ok_or_else(unreadable)?;
    let account = only("Email").ok_or_else(unreadable)?.to_owned();
    Ok(Identity { site, account })
}

/// `acli` gives the name of a computer alone. Links to issues begin with this,
/// so it can be nothing else.
fn origin(site: &str) -> Option<String> {
    let site = site.to_ascii_lowercase();
    let host = site.strip_prefix("https://").unwrap_or(&site);
    let host = host.strip_suffix('/').unwrap_or(host);
    let is_part = |part: &str| {
        let is_known = |byte: u8| byte.is_ascii_alphanumeric() || byte == b'-';
        (1..=63).contains(&part.len())
            && part.bytes().all(is_known)
            && !(part.starts_with('-') || part.ends_with('-'))
    };
    let (_, last) = host.rsplit_once('.')?;
    // An address of numbers is no site.
    let is_host = host.len() <= 253
        && host.split('.').all(is_part)
        && last.starts_with(|char: char| char.is_ascii_alphabetic());
    is_host.then(|| format!("https://{host}"))
}

#[derive(Deserialize)]
struct Record<F> {
    key: String,
    fields: F,
}

impl<F> Record<F> {
    fn has_key(&self) -> bool {
        valid_key(&self.key)
    }
}

#[derive(Deserialize)]
struct RowFields {
    #[serde(deserialize_with = "visible")]
    summary: String,
    status: Status,
    issuetype: Option<Named>,
    priority: Option<Named>,
    assignee: Option<Person>,
}

#[derive(Deserialize)]
struct Named {
    name: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Status {
    name: String,
    status_category: Category,
}

#[derive(Deserialize)]
struct Category {
    key: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Person {
    account_id: Option<String>,
    #[serde(deserialize_with = "visible")]
    display_name: String,
}

impl From<Status> for JiraStatus {
    fn from(status: Status) -> Self {
        Self {
            name: status.name,
            category: match status.status_category.key.as_str() {
                "indeterminate" => JiraCategory::Indeterminate,
                "done" => JiraCategory::Done,
                // Also `undefined`, which Jira shows as "No Category".
                _ => JiraCategory::New,
            },
        }
    }
}

fn parsed<T: DeserializeOwned>(said: &[u8]) -> Result<T, ErrorPayload> {
    // Its reason can hold a part of the answer.
    serde_json::from_slice(said).map_err(|_| unreadable())
}

fn records<F: DeserializeOwned>(said: &[u8]) -> Result<Vec<Record<F>>, ErrorPayload> {
    let records: Vec<Record<F>> = parsed(said)?;
    let are_known = records.iter().all(Record::has_key);
    are_known.then_some(records).ok_or_else(unreadable)
}

/// The issues of a search. `is_mine` gets the account that each is assigned to.
pub(super) fn rows(
    said: &[u8],
    mut is_mine: impl FnMut(Option<&str>) -> bool,
) -> Result<Vec<JiraRow>, ErrorPayload> {
    let rows = records::<RowFields>(said)?.into_iter().map(|record| {
        let fields = record.fields;
        let account = fields.assignee.as_ref();
        JiraRow {
            mine: is_mine(account.and_then(|person| person.account_id.as_deref())),
            key: record.key,
            title: fields.summary,
            status: fields.status.into(),
            priority: fields.priority.map(|priority| priority.name),
            issue_type: fields.issuetype.map(|kind| kind.name),
            assignee: fields.assignee.map(|person| person.display_name),
        }
    });
    Ok(rows.collect())
}

#[derive(Deserialize)]
struct Titled {
    #[serde(deserialize_with = "visible")]
    summary: String,
}

impl From<Record<Titled>> for JiraRef {
    fn from(record: Record<Titled>) -> Self {
        Self {
            key: record.key,
            title: record.fields.summary,
        }
    }
}

/// The issues of a search for nothing but this.
pub(super) fn titles(said: &[u8]) -> Result<Vec<JiraRef>, ErrorPayload> {
    let records = records::<Titled>(said)?;
    Ok(records.into_iter().map(JiraRef::from).collect())
}

/// One issue, looked at for nothing but this.
pub(super) fn title(said: &[u8]) -> Result<JiraRef, ErrorPayload> {
    parsed::<Record<Titled>>(said).map(JiraRef::from)
}

#[derive(Deserialize)]
struct StatusAlone {
    status: Status,
}

/// Those that the issues of a search have, in their order.
pub(super) fn statuses(said: &[u8]) -> Result<Vec<JiraStatus>, ErrorPayload> {
    let mut statuses: Vec<JiraStatus> = Vec::new();
    for record in records::<StatusAlone>(said)? {
        let status = JiraStatus::from(record.fields.status);
        if !statuses.iter().any(|known| known.name == status.name) {
            statuses.push(status);
        }
    }
    Ok(statuses)
}

/// The one that the issue `key` has.
pub(super) fn status(said: &[u8], key: &str) -> Result<JiraStatus, ErrorPayload> {
    let record = parsed::<Record<StatusAlone>>(said)?;
    if record.key != key {
        return Err(unreadable());
    }
    Ok(record.fields.status.into())
}

/// What the issues of the user tell about them.
#[derive(Clone)]
pub(super) struct Own {
    pub account_id: String,
    /// In which these issues are, the last changed one first.
    pub projects: Vec<String>,
}

/// None if they have no issues.
pub(super) fn own(said: &[u8]) -> Result<Option<Own>, ErrorPayload> {
    #[derive(Deserialize)]
    struct Fields {
        assignee: Person,
    }
    let mut own: Option<Own> = None;
    for Record { key, fields } in records::<Fields>(said)? {
        let account_id = fields.assignee.account_id.ok_or_else(unreadable)?;
        let own = own.get_or_insert_with(|| Own {
            account_id: account_id.clone(),
            projects: Vec::new(),
        });
        if own.account_id != account_id {
            return Err(unreadable());
        }
        let project = project_of(&key);
        if !own.projects.iter().any(|known| known == project) {
            own.projects.push(project.to_owned());
        }
    }
    Ok(own)
}

/// `me` is the account of the user, if it is known.
pub(super) fn issue(said: &[u8], key: &str, me: Option<&str>) -> Result<JiraIssue, ErrorPayload> {
    #[derive(Deserialize)]
    struct Fields {
        #[serde(flatten)]
        row: RowFields,
        parent: Option<Record<Titled>>,
        reporter: Option<Person>,
        updated: Option<String>,
        #[serde(default)]
        description: Value,
        // A Jira can have these switched off.
        #[serde(default, deserialize_with = "or_nothing")]
        subtasks: Vec<Record<Part>>,
        #[serde(default, deserialize_with = "or_nothing")]
        attachment: Vec<Attachment>,
        #[serde(default, deserialize_with = "or_nothing")]
        comment: Comments,
    }
    #[derive(Deserialize)]
    struct Titled {
        #[serde(deserialize_with = "visible")]
        summary: String,
    }
    #[derive(Deserialize)]
    struct Part {
        #[serde(deserialize_with = "visible")]
        summary: String,
        status: Status,
    }
    #[derive(Deserialize)]
    struct Attachment {
        filename: String,
    }
    #[derive(Default, Deserialize)]
    struct Comments {
        comments: Vec<Comment>,
        total: usize,
    }
    #[derive(Deserialize)]
    struct Comment {
        author: Option<Person>,
        created: String,
        body: Value,
    }

    let Record { key: found, fields } = parsed::<Record<Fields>>(said)?;
    let are_known =
        fields.parent.iter().all(Record::has_key) && fields.subtasks.iter().all(Record::has_key);
    if found != key || !are_known {
        return Err(unreadable());
    }

    let given = fields.comment.comments.len();
    let mut comments = Vec::with_capacity(given);
    for comment in fields.comment.comments {
        let at = dates::instant(&comment.created).ok_or_else(unreadable)?;
        comments.push((at, comment));
    }
    comments.sort_by_key(|(at, _)| *at);
    let newest = comments.split_off(given.saturating_sub(MAX_COMMENTS));
    let comments = newest.into_iter().map(|(_, comment)| {
        Ok(JiraComment {
            // Jira does not say who has left.
            author: comment
                .author
                .map_or("?".into(), |person| person.display_name),
            created: Some(comment.created),
            body: markdown(&comment.body)?,
        })
    });
    let subtasks = fields.subtasks.into_iter().map(|part| JiraSubtask {
        key: part.key,
        title: part.fields.summary,
        status: part.fields.status.into(),
    });
    let row = fields.row;
    let assignee = row.assignee.as_ref();
    let assignee = assignee.and_then(|person| person.account_id.as_deref());
    Ok(JiraIssue {
        key: found,
        title: row.summary,
        status: row.status.into(),
        priority: row.priority.map(|priority| priority.name),
        issue_type: row.issuetype.map(|kind| kind.name),
        mine: me.map(|me| assignee == Some(me)),
        assignee: row.assignee.map(|person| person.display_name),
        parent: fields.parent.map(|parent| JiraRef {
            key: parent.key,
            title: parent.fields.summary,
        }),
        reporter: fields.reporter.map(|person| person.display_name),
        updated: fields.updated,
        description: markdown(&fields.description)?,
        subtasks: subtasks.collect(),
        attachments: fields
            .attachment
            .into_iter()
            .map(|one| one.filename)
            .collect(),
        comments: comments.collect::<Result<_, ErrorPayload>>()?,
        lacks_comments: fields.comment.total > given,
    })
}

/// Of a list that begins with the newest one. It says nothing about dates.
pub(super) fn newest_comments(said: &[u8]) -> Result<Vec<JiraComment>, ErrorPayload> {
    #[derive(Deserialize)]
    struct Listed {
        comments: Vec<Comment>,
    }
    #[derive(Deserialize)]
    struct Comment {
        #[serde(deserialize_with = "visible")]
        author: String,
        body: Value,
    }
    let listed = parsed::<Listed>(said)?.comments.into_iter();
    let comments = listed.take(MAX_COMMENTS).map(|comment| {
        Ok(JiraComment {
            author: comment.author,
            created: None,
            body: markdown(&comment.body)?,
        })
    });
    let mut comments = comments.collect::<Result<Vec<_>, ErrorPayload>>()?;
    comments.reverse();
    Ok(comments)
}

#[cfg(test)]
mod tests {
    use std::process::ExitStatus;

    use serde_json::json;

    use super::*;

    fn row() -> Value {
        json!({
            "key": "ABC-1",
            "fields": {
                "summary": "A title",
                "status": { "name": "To Do", "statusCategory": { "key": "new" } },
                "issuetype": { "name": "Task" },
                "priority": { "name": "High" },
                "assignee": { "accountId": "account-ada", "displayName": "Ada Example" },
            },
        })
    }

    fn comment(created: &str, body: &str) -> Value {
        json!({ "author": { "displayName": "Ada Example" }, "created": created, "body": body })
    }

    fn whole_issue() -> Value {
        let mut issue = row();
        let fields = issue["fields"].as_object_mut().unwrap();
        fields.insert("description".into(), Value::Null);
        fields.insert("subtasks".into(), json!([]));
        fields.insert("attachment".into(), json!([]));
        fields.insert("comment".into(), json!({ "comments": [], "total": 0 }));
        issue
    }

    /// `value` with something else at `path`, or without it.
    fn with(mut value: Value, path: &str, other: Option<Value>) -> Value {
        let (parent, name) = path.rsplit_once('/').unwrap();
        let parent = value.pointer_mut(parent).unwrap().as_object_mut().unwrap();
        match other {
            Some(other) => parent.insert(name.into(), other),
            None => parent.remove(name),
        };
        value
    }

    fn read_rows(value: &Value) -> Result<Vec<JiraRow>, ErrorPayload> {
        rows(value.to_string().as_bytes(), |id| id == Some("account-ada"))
    }

    fn read_issue(value: &Value) -> Result<JiraIssue, ErrorPayload> {
        issue(value.to_string().as_bytes(), "ABC-1", None)
    }

    #[test]
    fn rejects_invalid_data() {
        let category = |key: &str| {
            let row = with(row(), "/fields/status/statusCategory/key", Some(json!(key)));
            serde_json::to_value(&read_rows(&json!([row])).unwrap()[0]).unwrap()
        };
        let no_category_json = category("undefined");
        assert_eq!(no_category_json["status"]["category"], "new");
        assert_eq!(
            category("indeterminate")["status"]["category"],
            "indeterminate"
        );
        assert_eq!(category("done")["status"]["category"], "done");

        assert!(read_rows(&json!([])).unwrap().is_empty());
        for nothing in [
            json!({}),
            json!(null),
            json!({ "issues": [] }),
            json!([null]),
        ] {
            assert_eq!(read_rows(&nothing).unwrap_err().code, "JIRA_RESPONSE");
        }
        for (path, other) in [
            ("/key", None),
            ("/key", Some(json!("abc-1"))),
            ("/key", Some(json!("ABC-1\n"))),
            ("/fields", None),
            ("/fields/summary", None),
            ("/fields/summary", Some(json!(null))),
            ("/fields/status", None),
            ("/fields/status/name", None),
            ("/fields/status/statusCategory", None),
            ("/fields/priority", Some(json!("High"))),
            (
                "/fields/assignee",
                Some(json!({ "accountId": "account-ada" })),
            ),
        ] {
            let malformed = with(row(), path, other.clone());
            let malformed_row = read_rows(&json!([row(), malformed]));
            assert_eq!(malformed_row.unwrap_err().code, "JIRA_RESPONSE", "{path}");
            let malformed = read_issue(&with(whole_issue(), path, other));
            assert_eq!(malformed.err().unwrap().code, "JIRA_RESPONSE", "{path}");
        }
        for name in ["priority", "issuetype", "assignee"] {
            for other in [None, Some(Value::Null)] {
                let path = format!("/fields/{name}");
                assert!(read_rows(&json!([with(row(), &path, other)])).is_ok());
            }
        }
    }

    #[test]
    fn rejects_an_issue_that_is_not_whole() {
        assert!(read_issue(&whole_issue()).is_ok());
        let linked = |key: &str| json!({ "key": key, "fields": { "summary": "a" } });
        for (path, other) in [
            // Another issue than the one that was asked for.
            ("/key", Some(json!("ABC-2"))),
            ("/fields/comment/comments", None),
            ("/fields/comment/total", None),
            ("/fields/subtasks", Some(json!({}))),
            ("/fields/attachment", Some(json!("plan.pdf"))),
            ("/fields/comment", Some(json!([]))),
            ("/fields/parent", Some(linked("ABC-1 or not"))),
            ("/fields/subtasks", Some(json!([linked("ABC-3")]))),
            ("/fields/description", Some(json!({ "type": "paragraph" }))),
            ("/fields/attachment", Some(json!([{ "id": "1" }]))),
            (
                "/fields/comment/comments",
                Some(json!([comment("yesterday", "a")])),
            ),
        ] {
            let malformed = read_issue(&with(whole_issue(), path, other));
            assert_eq!(malformed.err().unwrap().code, "JIRA_RESPONSE", "{path}");
        }
        for path in ["/fields/description", "/fields/parent", "/fields/updated"] {
            assert!(read_issue(&with(whole_issue(), path, None)).is_ok());
        }
    }

    /// A Jira in which they are switched off.
    #[test]
    fn opens_an_issue_without_subtasks_attachments_and_comments() {
        for other in [None, Some(Value::Null)] {
            let mut issue = whole_issue();
            for name in ["subtasks", "attachment", "comment"] {
                issue = with(issue, &format!("/fields/{name}"), other.clone());
            }
            let read = read_issue(&issue).unwrap();
            assert!(read.subtasks.is_empty() && read.attachments.is_empty());
            assert!(read.comments.is_empty() && !read.lacks_comments);
        }
    }

    #[test]
    fn sorts_comments_by_when_they_were_written() {
        let comments = json!([
            comment("2026-03-29T03:30:00.000+0300", "third"),
            comment("2026-03-29T01:30:00.000+0200", "first"),
            comment("2026-03-29T00:00:00.000+0000", "second"),
        ]);
        let issue = with(whole_issue(), "/fields/comment/comments", Some(comments));
        let read = read_issue(&with(issue, "/fields/comment/total", Some(json!(3)))).unwrap();
        assert!(!read.lacks_comments);
        let bodies = read.comments.into_iter().map(|comment| comment.body);
        assert_eq!(bodies.collect::<Vec<_>>(), ["first", "second", "third"]);
    }

    /// They would make a date read backwards that stands after a name, or hide
    /// what a title says.
    #[test]
    fn leaves_out_what_nobody_sees_in_titles_and_names() {
        const STRANGE: &str = "\u{202e}A\u{200b}da\u{feff}\tB\u{2066}\u{7}";
        let person = json!({ "accountId": "a", "displayName": STRANGE });
        let status = json!({ "name": STRANGE, "statusCategory": { "key": "new" } });
        let linked = json!({ "key": "ABC-2", "fields": { "summary": STRANGE, "status": status } });
        let mut said = json!({ "author": person, "created": "2026-03-29T01:30:00.000+0200" });
        said["body"] = json!("a");
        let mut value = whole_issue();
        for (name, other) in [
            ("summary", json!(STRANGE)),
            ("status", status),
            ("assignee", person.clone()),
            ("reporter", person),
            ("parent", linked.clone()),
            ("subtasks", json!([linked])),
            ("comment", json!({ "comments": [said], "total": 1 })),
        ] {
            value = with(value, &format!("/fields/{name}"), Some(other));
        }
        let row = read_rows(&json!([value])).unwrap().remove(0);
        let issue = read_issue(&value).unwrap();
        let listed = json!({ "comments": [{ "author": STRANGE, "body": "a" }] });
        let listed = newest_comments(listed.to_string().as_bytes()).unwrap();
        for clean in [
            row.title,
            row.assignee.unwrap(),
            issue.title,
            issue.assignee.unwrap(),
            issue.reporter.unwrap(),
            issue.parent.unwrap().title,
            issue.subtasks[0].title.clone(),
            issue.comments[0].author.clone(),
            listed[0].author.clone(),
        ] {
            assert_eq!(clean, "Ada B");
        }
        // It is sent as it is, or not at all.
        assert_eq!([row.status.name, issue.status.name], [STRANGE; 2]);
        // They join letters and emoji.
        let joined = "می\u{200c}خواهم 👩\u{200d}💻";
        let value = with(whole_issue(), "/fields/summary", Some(json!(joined)));
        assert_eq!(read_issue(&value).unwrap().title, joined);
    }

    #[test]
    fn knows_the_user_by_their_issues() {
        let own = |rows: Value| own(rows.to_string().as_bytes());
        let of = |key: &str, account: &str| {
            let row = with(row(), "/key", Some(json!(key)));
            with(row, "/fields/assignee/accountId", Some(json!(account)))
        };
        let found = own(json!([of("B-1", "a"), of("A_1-2", "a"), of("B-3", "a")]));
        let found = found.ok().flatten().unwrap();
        assert_eq!(
            (found.account_id.as_str(), found.projects),
            ("a", vec!["B".into(), "A_1".into()])
        );
        assert!(own(json!([])).unwrap().is_none());
        let nobody = with(row(), "/fields/assignee", Some(Value::Null));
        for rows in [json!([of("B-1", "a"), of("B-2", "b")]), json!([nobody])] {
            assert_eq!(own(rows).err().unwrap().code, "JIRA_RESPONSE");
        }
    }

    #[test]
    fn knows_who_is_logged_in() {
        let of = |text: &str| identity(text.as_bytes()).map(|who| (who.site, who.account));
        let status =
            |site: &str| format!("✓ Authenticated\n  Site: {site}\n  Email: ada@example.com\n");
        for site in [
            "example.atlassian.net",
            "Example.Atlassian.net",
            "https://example.atlassian.net/",
            "\u{1b}[1mexample.atlassian.net\u{1b}[0m",
        ] {
            let who = of(&status(site)).unwrap();
            let site = "https://example.atlassian.net".to_owned();
            assert_eq!(who, (site, "ada@example.com".into()));
        }
        assert_eq!(
            of(&status("jira.example.org")).unwrap().0,
            "https://jira.example.org"
        );
        for site in [
            "",
            "localhost",
            "http://example.atlassian.net",
            "ada:secret@example.atlassian.net",
            "example.atlassian.net:8443",
            "example.atlassian.net/jira",
            "example.atlassian.net?a=b",
            "example.atlassian.net#a",
            "example.atlassian.net, other.atlassian.net",
            "example..net",
            "-example.net",
            "10.0.0.1",
            "örnek.example.net",
            "javascript:alert(1)",
        ] {
            assert_eq!(
                of(&status(site)).unwrap_err().code,
                "JIRA_RESPONSE",
                "{site}"
            );
        }
        let one = status("example.atlassian.net");
        for text in [
            String::new(),
            "✓ Authenticated\n  Site: example.atlassian.net\n".into(),
            "✓ Authenticated\n  Email: ada@example.com\n".into(),
            format!("{one}{one}"),
        ] {
            assert_eq!(of(&text).unwrap_err().code, "JIRA_RESPONSE", "{text}");
        }
    }

    fn ended(is_well: bool, stdout: &str, stderr: &str) -> Output {
        #[cfg(unix)]
        let code = |code: i32| std::os::unix::process::ExitStatusExt::from_raw(code << 8);
        #[cfg(windows)]
        let code = std::os::windows::process::ExitStatusExt::from_raw;
        let status: ExitStatus = code(if is_well { 0 } else { 1 });
        Output {
            status,
            stdout: stdout.into(),
            stderr: stderr.into(),
        }
    }

    fn failure(stderr: &str) -> ErrorPayload {
        said(ended(false, "[]", stderr)).unwrap_err()
    }

    #[test]
    fn knows_a_change_that_was_refused() {
        let told = |output: Output| refusal(&output);
        // Without a sentence of Jira nobody knows what it has done.
        let refused = |sentence: &str| Some(sentence.to_owned()).filter(|it| !it.is_empty());
        const NO_REASON: &str = "";
        for (report, sentence) in [
            (
                json!({ "results": [{ "id": "ABC-1", "status": "FAILURE", "message": "Not\nso." }] }),
                "Not so.",
            ),
            (
                json!({ "results": [{ "key": "ABC-1", "status": "FAILURE" }], "successCount": 1 }),
                NO_REASON,
            ),
            (json!({ "results": [{ "error": "Not so." }] }), "Not so."),
            (json!([{ "error": { "message": "Not so." } }]), "Not so."),
            (json!({ "error": "Not so." }), "Not so."),
            (json!({ "errors": ["Not so.", "Nor so."] }), "Not so."),
            (json!({ "errorMessages": ["Not so."] }), "Not so."),
            (json!({ "error": true, "message": "Not so." }), "Not so."),
            (json!({ "successCount": 0, "totalCount": 1 }), NO_REASON),
            (
                json!({ "results": [], "successCount": 0, "totalCount": 1 }),
                NO_REASON,
            ),
            // Cleaned as all that is told.
            (
                json!({ "error": "ada@example.com: \u{202e}no {\"key\":\"ABC-1\"}" }),
                "… no",
            ),
        ] {
            let output = ended(true, &report.to_string(), "A notice.");
            assert_eq!(told(output), refused(sentence), "{report}");
        }
        // The issue is asked, whatever these mean.
        let works = json!({ "id": "ABC-1", "status": "SUCCESS", "message": "Fine." });
        for report in [
            json!({ "results": [works], "successCount": 1, "totalCount": 1 }),
            json!({ "results": [works], "successCount": 0, "totalCount": 1 }),
            json!({ "results": [{ "status": "SUCCESS", "error": "A warning." }] }),
            json!({ "results": [{ "status": "Done", "error": null, "errors": [] }] }),
            json!({ "results": [], "successCount": 0, "totalCount": 0 }),
            json!({ "error": "", "errors": {}, "errorMessages": [] }),
            json!({ "error": false }),
            json!("FAILURE"),
            json!(null),
            json!([]),
        ] {
            assert_eq!(told(ended(true, &report.to_string(), "")), None, "{report}");
        }
        for text in ["", "✗ no", "{\"error\":", "Error: no"] {
            assert_eq!(told(ended(true, text, "✗ Error: no")), None, "{text}");
        }

        // It did not end well.
        const GENERIC: &str = "✗ Error: command execution failed";
        for (stdout, stderr, sentence) in [
            ("", "✗ Error: Not so.", "Not so."),
            ("✗ Not so.\n", GENERIC, "Not so."),
            ("A notice.\n", GENERIC, NO_REASON),
            (
                "",
                "✗ Error: unauthorized: use 'acli jira auth login' to authenticate",
                NO_REASON,
            ),
            ("", "✗ Error: failed to fetch work item details", NO_REASON),
            ("", "", NO_REASON),
            ("✗ Not so.", "", "Not so."),
            (
                r#"{"results":[{"status":"FAILURE","message":"Not so."}]}"#,
                GENERIC,
                "Not so.",
            ),
            (
                r#"{"results":[{"status":"SUCCESS","message":"Fine."}]}"#,
                "✗ Error: Not so.",
                "Not so.",
            ),
            ("✗ {\"key\":\"ABC-1\"}", GENERIC, NO_REASON),
            // The change can have come to Jira before that.
            (
                "",
                r#"✗ Error: Post "https://example.org/rest": dial tcp: no such host"#,
                NO_REASON,
            ),
            ("", "✗ Error: could not send: unexpected EOF", NO_REASON),
            ("", "✗ Error: context deadline exceeded", NO_REASON),
            (
                "",
                "✗ Error: read tcp 10.0.0.1:1: connection reset by peer",
                NO_REASON,
            ),
            ("", "✗ Error: request failed with status 502", NO_REASON),
            (
                "",
                "panic: runtime error: index out of range\n\ngoroutine 1:",
                NO_REASON,
            ),
            (
                r#"{"results":[{"status":"FAILURE","message":"net/http: TLS handshake timeout"}]}"#,
                GENERIC,
                NO_REASON,
            ),
            // Words of Jira can be like those.
            (
                "",
                "✗ Error: The field 'Timeout' of the network is required.",
                "The field 'Timeout' of the network is required.",
            ),
        ] {
            let output = ended(false, stdout, stderr);
            assert_eq!(told(output), refused(sentence), "{stdout} {stderr}");
        }

        // However it comes: with an error, or well with a report.
        let both = |said: &str| {
            let report = json!({ "results": [{ "status": "FAILURE", "message": said }] });
            [
                ended(false, "", &format!("✗ Error: {said}")),
                ended(true, &report.to_string(), ""),
            ]
        };
        // Something between here and Jira has answered, or nobody can read what
        // Jira has. It can still do it.
        for unclear in [
            "504 Gateway Timeout",
            "502 Bad Gateway",
            "500 Internal Server Error",
            "503 Service Temporarily Unavailable",
            "500 Server Error",
            "HTTP/1.1 500 Server Error",
            "upstream request timeout",
            "Failure: ABC-1 can't be transitioned: upstream request timeout",
            "504 Gateway Time-out",
            "408 Request Timeout",
            "425 Too Early",
            "429 Too Many Requests",
            "HTTP/1.1 504 Gateway Timeout",
            "HTTP/2 503",
            "http 502",
            "status code 500",
            "unexpected status code: 429",
            "the server has answered with status=503, try again",
            "504",
            "Failure: ABC-1 can't be transitioned: 504 Gateway Timeout",
            // Cloudflare has numbers without words.
            "Failure: ABC-1 can't be transitioned: 524 ",
            "PUT https://example.org giving up after 5 attempt(s): unexpected HTTP status 503",
            "giving up after 5 attempt(s)",
            "Bad Gateway",
            "invalid character '<' looking for beginning of value",
            "invalid character 'x' after object key:value pair",
            "unexpected end of JSON input",
            "json: cannot unmarshal string into Go value of type jira.Result",
            "error reading response body",
            "failed to generate JSON",
            "<html><head><title>Sorry</title></head></html>",
            "<!DOCTYPE html>",
        ] {
            for output in both(unclear) {
                assert_eq!(told(output), None, "{unclear}");
            }
        }
        // Jira has numbers and such words, too.
        for sentence in [
            "500 karakterden uzun olamaz.",
            "Açıklama 500 karakterden uzun olamaz.",
            "The summary can have at most 500 characters.",
            "The summary can have at most 500",
            "Epic ABC-504 is closed.",
            "Sürüm 1.503 yayımlandı.",
            "Fiyat: 503,50 ya da daha az",
            "404 Not Found",
            "400 Bad Request",
            "status code 409",
            "The summary contains invalid characters.",
            "Describe the server error first.",
            "The upstream request ABC-2 is still open.",
            "It is too early to close this.",
        ] {
            for output in both(sentence) {
                assert_eq!(told(output), refused(sentence), "{sentence}");
            }
        }
    }

    #[test]
    fn reads_statuses() {
        let of = |key: &str, name: &str, category: &str| {
            json!({ "key": key, "fields": { "status": {
                "name": name, "statusCategory": { "key": category },
            } } })
        };
        let names = |said: Value| {
            let statuses = statuses(said.to_string().as_bytes())?.into_iter();
            Ok::<_, ErrorPayload>(statuses.map(|one| one.name).collect::<Vec<_>>())
        };
        let found = json!([
            of("ABC-3", "İncelemede", "indeterminate"),
            of("ABC-1", "Yapılacak", "new"),
            of("ABC-2", "İncelemede", "indeterminate"),
            of("ABC-4", "incelemede", "indeterminate"),
        ]);
        assert_eq!(
            names(found).unwrap(),
            ["İncelemede", "Yapılacak", "incelemede"]
        );
        assert!(names(json!([])).unwrap().is_empty());
        let nameless = json!([{ "key": "ABC-1", "fields": {} }]);
        for said in [json!({}), nameless, json!([of("no key", "Done", "done")])] {
            assert_eq!(names(said).unwrap_err().code, "JIRA_RESPONSE");
        }

        let one = |value: Value| status(value.to_string().as_bytes(), "ABC-1");
        let done = one(of("ABC-1", "Bitti", "done")).unwrap();
        assert_eq!(
            (done.name.as_str(), done.category),
            ("Bitti", JiraCategory::Done)
        );
        for said in [
            of("ABC-2", "Bitti", "done"),
            json!([of("ABC-1", "Bitti", "done")]),
        ] {
            assert_eq!(one(said).unwrap_err().code, "JIRA_RESPONSE");
        }
    }

    #[test]
    fn tells_why_a_call_failed() {
        for (stderr, code) in [
            (
                "✗ Error: unauthorized: use 'acli jira auth login' to authenticate\n",
                "JIRA_AUTH",
            ),
            (
                "✗ Error: unauthorized: use 'acli [product] auth login' to authenticate",
                "JIRA_AUTH",
            ),
            (
                "✗ Error: failed to retrieve authenticated status\n",
                "JIRA_NETWORK",
            ),
            ("A notice.\n✗ Error: failed to parse JQL\n", "JIRA_NETWORK"),
            ("✗ Error: failed to fetch work item details", "JIRA_NETWORK"),
            ("✗ Error: unauthorized to see this", "JIRA_RESPONSE"),
            (
                "✗ Error: failed to parse JQL query: a sentence",
                "JIRA_RESPONSE",
            ),
        ] {
            assert_eq!(failure(stderr).code, code, "{stderr}");
        }
        for (stderr, message) in [
            ("A notice.\n✗ Error: İş yok.\nmore\n", "İş yok."),
            ("\n  something else \n", "something else"),
            (
                "\u{1b}[31m✗\u{1b}[0m Error: \u{1b}[1;32ma\u{202e}b\tc\u{0}\u{1b}",
                "ab c",
            ),
            (
                r#"✗ Error: failed to parse JQL query: "sprint" alanı mevcut değil (ya da [gizli])."#,
                r#"failed to parse JQL query: "sprint" alanı mevcut değil (ya da [gizli])."#,
            ),
            (
                "✗ Error: Basic authentication with passwords is deprecated.",
                "Basic authentication with passwords is deprecated.",
            ),
            (
                r#"✗ Error: request failed with status 400: {"errorMessages":["Title of ABC-1"]}"#,
                "request failed with status 400",
            ),
            (
                r#"✗ Error: unexpected response: [{"key":"ABC-1"}]"#,
                "unexpected response",
            ),
            (r#"✗ Error: unexpected ["Title of ABC-1"]"#, "unexpected"),
            // Not every brace begins an answer.
            ("✗ Error: Field {0} is required", "Field {0} is required"),
            (
                r#"✗ Error: "Kök neden" alanı {Hata} türünde zorunlu"#,
                r#""Kök neden" alanı {Hata} türünde zorunlu"#,
            ),
            (
                r#"✗ Error: {0} alanı [{1}] zorunlu: {"errorMessages":["Title of ABC-1"]}"#,
                "{0} alanı [{1}] zorunlu",
            ),
            (r#"✗ Error: got [{ "key": "ABC-1" }]"#, "got"),
            // Written into a text once more, or not by JSON at all.
            (
                r#"✗ Error: failed: "{\"errorMessages\":[\"Title of ABC-1\"]}""#,
                "failed",
            ),
            ("✗ Error: got {Key:ABC-1 Title:Title of ABC-1}", "got"),
            ("✗ Error: got {0, Title of ABC-1}", "got"),
            ("✗ Error: got {ABC", "got"),
            ("✗ Error: got &{0xc000} there", "got &{0xc000} there"),
            ("✗ Error: got {}", "got"),
            ("✗ Error: got {", "got"),
            (
                r#"✗ Error: Get "https://example.atlassian.net/rest/api/3/search?jql=assignee = currentUser()": dial tcp: no such host"#,
                r#"Get "…": dial tcp: no such host"#,
            ),
            (
                "✗ Error: no answer of HTTPS://example.atlassian.net/a?b=c today",
                "no answer of … today",
            ),
            (
                "✗ Error: no answer of /rest/api/3/search?jql=assignee today",
                "no answer of … today",
            ),
            ("✗ Error: https://example.org/a", "acli ended with an error"),
            ("", "acli ended with an error"),
            ("✗ Error: {\"key\": \"ABC-1\"}", "acli ended with an error"),
        ] {
            let failure = failure(stderr);
            assert_eq!(
                (failure.code, failure.message.as_str()),
                ("JIRA_RESPONSE", message)
            );
            assert_eq!(failure.details, None);
        }
        let long = failure(&format!("✗ Error: {}", "ş ".repeat(1_000)));
        assert_eq!(long.message.chars().count(), 512);
    }

    #[test]
    fn looks_only_at_the_beginning_of_a_line_without_end() {
        // An address without an end, so that what follows still fits in.
        let line = |padding: usize| {
            let path = "ğ/".repeat(padding / 3);
            let rest = "a".repeat(padding % 3);
            format!(
                r#"Get "https://example.org/{path}{rest}" for ATATT3xFfGF0abcdefghijk9 and more"#
            )
        };
        assert_eq!(failure(&line(300)).message, r#"Get "…" for … and more"#);
        let told: Vec<_> = (4_000..4_100)
            .map(|padding| failure(&line(padding)).message)
            .collect();
        // Where the key is cut in half, that half is not told either.
        assert!(told.iter().all(|told| !told.contains("AT")), "{told:?}");
        for end in ["", " for", " for …", " for … and"] {
            assert!(told.contains(&format!(r#"Get "…"{end}"#)), "{end}");
        }
        assert_eq!(
            failure(&"ş".repeat(5_000)).message,
            "acli ended with an error"
        );
    }

    #[test]
    fn keeps_secrets_out_of_what_it_tells() {
        for (line, told) in [
            ("no access for ada@example.com here", "no access for … here"),
            (
                "Authorization: Bearer abc failed",
                "Authorization: … … failed",
            ),
            ("token=abc api_key: abc, password:abc", "… api_key: … …"),
            ("key ATATT3xFfGF0abcdefghijk9 is old", "key … is old"),
            ("https://ada:abc@example.org/a", "…"),
            (
                "Authorization: Basic abc failed",
                "Authorization: … … failed",
            ),
            ("Authorization:Basic abc failed", "… … failed"),
            ("Authorization=Bearer abc failed", "… … failed"),
            ("sent Basic YTpi to it", "sent Basic … to it"),
            (
                "Field 'customfield_10020' @ada ABC-12345",
                "Field 'customfield_10020' @ada ABC-12345",
            ),
            (
                "Değerlendirilemeyenlerdenmişsinizcesine",
                "Değerlendirilemeyenlerdenmişsinizcesine",
            ),
        ] {
            assert_eq!(without_secrets(line), told);
        }
    }
}
