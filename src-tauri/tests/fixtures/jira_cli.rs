//! Stands in for Atlassian's `acli`, in tests and to try the real app without
//! Jira. It needs only the standard library:
//!
//! ```sh
//! rustc --edition 2021 jira_cli.rs -o acli
//! ```
//!
//! Built as `claude` it stands in for Claude Code in a terminal, and as `fish` for
//! that shell, see [`claude`] and [`fish`].
//!
//! What it does is chosen by variables. Without them it says nothing and ends
//! well.
//!
//! - `JIRA_CLI_NOTES`: a folder. In its file `calls` each call notes when it
//!   starts and when it ends by itself, with its process, the milliseconds since
//!   1970, and its arguments.
//! - `JIRA_CLI_LEAVES`: it starts another program, noted as `descendant`, which
//!   keeps the pipes open: `inside` its process group, or `outside` of it.
//! - `JIRA_CLI_ANSWER`: what it says: something `malformed`, its `surroundings`,
//!   which are its folder and variables, or what the real one (1.3.43) says for a
//!   `jira` with made-up issues. For that there are more:
//!   - `JIRA_CLI_SITE` and `JIRA_CLI_EMAIL`: who is logged in there. A file `site`
//!     in the folder for the notes wins, for a login that changes meanwhile.
//!   - `JIRA_CLI_ISSUES`: how many issues each search finds; 12 without it.
//!   - `JIRA_CLI_ASSIGNEE`: whose all issues are, `other` or `nobody`, or `mixed`
//!     for every second one of another person.
//!   - `JIRA_CLI_GONE`: the keys of issues that there are not, with commas.
//!   - `JIRA_CLI_COMMENTS`: two numbers, `given,all`. An issue has all of them,
//!     and gives the first ones; `2,2` without it.
//!   - `JIRA_CLI_FAILS`: what goes wrong, with commas: there is no `login` or no
//!     `network`; the `server` has no answer; Jira refuses each `sprint`, `issue`, list of `comments`, or
//!     query for `projects` or `statuses`, or a query for `keys` with one that is
//!     gone, which the real one leaves out as long as it has another one. Its sentences are Turkish with
//!     `turkish`, as for an account in that language.
//!   - `JIRA_CLI_MOVE`: how the change of a status goes, with commas. It works
//!     without this, and the file `status-ABC-1` in the folder for the notes
//!     remembers it. Nobody has seen what the real one says to that: its reports
//!     are a guess.
//!     - Refused: it ends with an error (`refused`, or `unnamed` with its sentence
//!       only among what it says), or well with a report of a `failure` or with
//!       `counts` of none. With `works` it has changed all the same.
//!     - Nobody knows: it finds no way to Jira (`offline`), a `gateway` before
//!       Jira has given up waiting, it `crashes`, or only says that it was
//!       `vague`ly wrong. Nothing has changed without `works`.
//!     - It works, but the report is `empty`, `strange` or `broken`, or the issue
//!       is `lost` afterwards: it cannot be read.
//!     - `nothing` changes, whatever it says.
//!     - It `waits` for a file `move` in that folder before it does anything, or
//!       `hangs` when it is done.
//! - `JIRA_CLI_FILLS`: two numbers, `out,err`. It says so many bytes there.
//! - `JIRA_CLI_HOLD`: it ends only when a file with this name is in the folder
//!   for the notes.
//! - `JIRA_CLI_DELAY`: it ends only after so many milliseconds more. As `claude`
//!   it waits so long before it says that it runs, as the real one does while it
//!   asks whether to trust a folder. As `fish` it takes so long for its version.
//! - `JIRA_CLI_SESSION`: as `claude`, the session that it says it has open. It is
//!   the one that it was told to open without this.
//! - `JIRA_CLI_FISH`: as `fish`, what it says about its version.
//! - `JIRA_CLI_BUSY`: as `fish`, for how many milliseconds a program has the
//!   terminal soon after the first prompt.

use std::fs::OpenOptions;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, ExitCode};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const DESCENDANT: &str = "descendant";
/// When everybody has forgotten it.
const MAX_HOLD: Duration = Duration::from_secs(120);

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let program = std::env::current_exe().unwrap();
    match program.file_stem().and_then(|name| name.to_str()) {
        Some("claude") => return claude(&args),
        #[cfg(unix)]
        Some("fish") => return fish(&args),
        _ => {}
    }
    if args == [DESCENDANT] {
        hold(DESCENDANT);
        return ExitCode::SUCCESS;
    }
    note("started", std::process::id(), &args);
    if let Some(place) = variable("LEAVES") {
        leave_one(&place);
    }
    let code = answer();
    if let Some(sizes) = variable("FILLS") {
        fill(&sizes);
    }
    // It would keep back what does not end with a line.
    let _ = std::io::stdout().flush();
    if let Some(name) = variable("HOLD") {
        hold(&name);
    }
    pause("DELAY");
    note("ended", std::process::id(), &args);
    code
}

/// Notes its folder and what it was given in the file `claude`, with a NUL after
/// each, which none of them can hold. Then it writes what Claude Code writes about
/// itself, and stays until Ctrl+C or the end of the terminal. It never does so in
/// the records of the user: `CLAUDE_CONFIG_DIR` has to name a folder.
fn claude(args: &[String]) -> ExitCode {
    let config = PathBuf::from(std::env::var_os("CLAUDE_CONFIG_DIR").unwrap());
    if let Some(folder) = notes() {
        let here = std::env::current_dir().unwrap().display().to_string();
        let given = [&[here], args].concat().join("\0") + "\0";
        // Under another name first, so that nobody reads a part of it.
        std::fs::write(folder.join("claude.new"), given).unwrap();
        std::fs::rename(folder.join("claude.new"), folder.join("claude")).unwrap();
    }
    pause("DELAY");
    let told = args
        .windows(2)
        .find(|pair| ["--session-id", "--resume"].contains(&pair[0].as_str()))
        .map(|pair| pair[1].clone());
    let session = variable("SESSION").or(told).unwrap();
    // The first Claude makes them.
    for folder in ["projects", "sessions"] {
        std::fs::create_dir_all(config.join(folder)).unwrap();
    }
    let process = std::process::id();
    let about = format!(
        r#"{{"pid":{process},"sessionId":"{session}","kind":"interactive","entrypoint":"cli","status":"idle"}}"#
    );
    let file = config.join("sessions").join(format!("{process}.json"));
    std::fs::write(file, about).unwrap();
    println!("ready");
    let _ = std::io::copy(&mut std::io::stdin(), &mut std::io::sink());
    ExitCode::SUCCESS
}

/// Says its version, or asks for one command with the terminal set as fish does,
/// and becomes the Claude in it.
#[cfg(unix)]
fn fish(args: &[String]) -> ExitCode {
    use std::io::Read;
    use std::os::unix::process::CommandExt;

    if args == ["--version"] {
        pause("DELAY");
        println!("{}", variable("FISH").unwrap_or_default());
        return ExitCode::SUCCESS;
    }
    let set = |modes: &[&str]| assert!(Command::new("stty").args(modes).status().unwrap().success());
    let edit_a_line = || set(&["-icanon", "-echo", "-icrnl", "isig", "opost"]);
    edit_a_line();
    if variable("BUSY").is_some() {
        std::thread::sleep(Duration::from_millis(200));
        set(&["sane"]);
        pause("BUSY");
        edit_a_line();
    }
    let keys = std::io::stdin().bytes().map(Result::unwrap);
    let command: Vec<u8> = keys.take_while(|key| *key != b'\r').collect();
    set(&["sane"]);
    // Without a shell in front of it, which fish itself is not then, either.
    let command = String::from_utf8(command).unwrap();
    let command = format!("claude() {{ exec claude \"$@\"; }}; {command}");
    let error = Command::new("/bin/sh").args(["-c", &command]).exec();
    panic!("{error}");
}

/// For the milliseconds of a variable.
fn pause(name: &str) {
    if let Some(time) = variable(name) {
        std::thread::sleep(Duration::from_millis(time.parse().unwrap()));
    }
}

fn variable(name: &str) -> Option<String> {
    std::env::var(format!("JIRA_CLI_{name}")).ok()
}

fn notes() -> Option<PathBuf> {
    variable("NOTES").map(PathBuf::from)
}

fn note(what: &str, process: u32, args: &[String]) {
    let Some(folder) = notes() else { return };
    let mut open = OpenOptions::new();
    let calls = open.create(true).append(true).open(folder.join("calls"));
    // In one piece: others write there at the same time.
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
    let line = format!("{what} {process} {} {args:?}\n", now.as_millis());
    // The folder can be gone already.
    let _ = calls.and_then(|mut calls| calls.write_all(line.as_bytes()));
}

fn leave_one(place: &str) {
    let mut command = Command::new(std::env::current_exe().unwrap());
    command.arg(DESCENDANT);
    match place {
        "inside" => {}
        #[cfg(unix)]
        "outside" => {
            std::os::unix::process::CommandExt::process_group(&mut command, 0);
        }
        other => panic!("JIRA_CLI_LEAVES={other}"),
    }
    let descendant = command.spawn().unwrap();
    note("started", descendant.id(), &[DESCENDANT.to_owned()]);
}

fn answer() -> ExitCode {
    match variable("ANSWER").as_deref() {
        None => {}
        Some("malformed") => print!(r#"[{{"key": "ABC-1", "fields": {{"#),
        Some("jira") => return jira(),
        Some("surroundings") => {
            println!("{}", std::env::current_dir().unwrap().display());
            for (name, value) in std::env::vars() {
                println!("{name}={value}");
            }
        }
        Some(other) => panic!("JIRA_CLI_ANSWER={other}"),
    }
    ExitCode::SUCCESS
}

fn fill(sizes: &str) {
    let (out, err) = sizes.split_once(',').unwrap();
    let bytes = |size: &str| vec![b'x'; size.parse().unwrap()];
    // Whoever hears it can have heard enough.
    let _ = std::io::stdout().write_all(&bytes(out));
    let _ = std::io::stderr().write_all(&bytes(err));
}

/// Also ends with the folder, so that nothing is left of a test that failed.
fn hold(name: &str) {
    let folder = notes().unwrap();
    let since = Instant::now();
    while folder.is_dir() && !folder.join(name).exists() && since.elapsed() < MAX_HOLD {
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn jira() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let answer = match args[..] {
        _ if fails("login") => {
            Err("unauthorized: use 'acli jira auth login' to authenticate".to_owned())
        }
        ["jira", "auth", "status"] => who(),
        _ if fails("server") => Err("request failed with status 503".to_owned()),
        ["jira", "workitem", "search", "--jql", query, "--fields", _, "--limit", limit, "--paginate", "--json"] => {
            search(query, limit.parse().unwrap())
        }
        ["jira", "workitem", "view", key, "--fields", _, "--json"] => view(key),
        ["jira", "workitem", "transition", "--key", key, "--status", status, "--yes", "--json"] => {
            change(key, status)
        }
        ["jira", "workitem", "comment", "list", "--key", _, "--order=-created", "--limit", limit, "--json"] => {
            comments(limit.parse().unwrap())
        }
        _ => Err(format!("unknown command {args:?}")),
    };
    match answer {
        Ok(answer) => {
            // It says so in calls that go well, too.
            eprintln!("acli will be replaced by another program.");
            println!("{answer}");
            ExitCode::SUCCESS
        }
        Err(why) => {
            eprintln!("\u{2717} Error: {why}");
            ExitCode::FAILURE
        }
    }
}

type Answer = Result<String, String>;

fn fails(what: &str) -> bool {
    has("FAILS", what)
}

fn moves(how: &str) -> bool {
    has("MOVE", how)
}

fn has(name: &str, what: &str) -> bool {
    variable(name).is_some_and(|all| all.split(',').any(|one| one == what))
}

/// What Jira itself says comes in the language of the account.
fn sentence(english: &str, turkish: &str) -> String {
    let sentence = if fails("turkish") { turkish } else { english };
    sentence.to_owned()
}

fn site() -> String {
    let changed = remembered("site").or_else(|| variable("SITE"));
    changed.unwrap_or("example.atlassian.net".into())
}

/// What a file in the folder for the notes says.
fn remembered(name: &str) -> Option<String> {
    std::fs::read_to_string(notes()?.join(name)).ok()
}

fn who() -> Answer {
    if fails("network") {
        return Err("failed to retrieve authenticated status".into());
    }
    let email = variable("EMAIL").unwrap_or("ada@example.com".into());
    Ok(format!(
        "\u{2713} Authenticated\n  Site: {}\n  Email: {email}\n  Authentication Type: oauth",
        site()
    ))
}

fn search(query: &str, limit: usize) -> Answer {
    if fails("network") {
        return Err("failed to parse JQL".into());
    }
    let refused = |why: String| Err(format!("failed to parse JQL query: {why}"));
    let is_sprint = query.contains("sprint in openSprints()");
    if query.starts_with("project in ") && fails("projects") {
        return refused(sentence(
            "The value 'ABC' does not exist for the field 'project'.",
            "'project' alanı için 'ABC' değeri mevcut değil.",
        ));
    }
    if is_sprint && fails("sprint") {
        return refused(sentence(
            "Field 'sprint' does not exist or you do not have permission to view it.",
            "\"sprint\" alanı mevcut değil veya bu alanı görüntüleme izniniz yok.",
        ));
    }
    let is_own = query.starts_with("assignee = currentUser() ");
    let only = query.strip_prefix("project = \"");
    let only = only.and_then(|rest| rest.strip_suffix("\" ORDER BY updated DESC"));
    if only.is_some() && fails("statuses") {
        return refused(sentence(
            "The value does not exist for the field 'project'.",
            "'project' alanı için bu değer mevcut değil.",
        ));
    }
    let keys = query.strip_prefix("key in (\"");
    let keys = keys.and_then(|rest| rest.strip_suffix("\") ORDER BY updated DESC"));
    if let Some(keys) = keys {
        let all: Vec<&str> = keys.split("\",\"").collect();
        let mut known: Vec<&str> = all.iter().copied().filter(|key| !is_gone(key)).collect();
        if known.is_empty() || (fails("keys") && known.len() < all.len()) {
            return refused(sentence(
                "issue does not exist or you do not have permission to see it.",
                "konu mevcut değil veya konuyu görme izniniz yok.",
            ));
        }
        // By when they were changed, which is not how they were asked for.
        known.sort_unstable();
        let issues = known.iter().take(limit).map(|key| issue(key, true, ""));
        return Ok(format!("[{}]", issues.collect::<Vec<_>>().join(",")));
    }
    if !(is_own || only.is_some() || query.starts_with("project in (\""))
        || !query.ends_with(" ORDER BY updated DESC")
    {
        return refused("Error in the JQL Query".into());
    }
    let is_unfinished = query.contains("AND statusCategory != Done");
    let found = variable("ISSUES").map_or(12, |found| found.parse().unwrap());
    let issues = (1..)
        .filter(|number| !(is_unfinished && number % 4 == 0))
        .take(limit.min(found))
        .map(|number| {
            let project = only.unwrap_or(if number % 3 == 0 { "DEF" } else { "ABC" });
            issue(&format!("{project}-{number}"), is_own, "")
        });
    Ok(format!("[{}]", issues.collect::<Vec<_>>().join(",")))
}

fn is_gone(key: &str) -> bool {
    has("GONE", key)
}

fn number_of(key: &str) -> usize {
    key.split_once('-').unwrap().1.parse().unwrap()
}

/// The own ones, and in a team every third one. Another person there has the
/// same name.
fn assignee(number: usize, is_own: bool) -> &'static str {
    match variable("ASSIGNEE").as_deref() {
        Some("nobody") => return "null",
        Some("other") => return OTHER,
        Some("mixed") if number % 2 == 0 => return OTHER,
        _ => {}
    }
    match number % 3 {
        1 => ADA,
        _ if is_own => ADA,
        2 => OTHER,
        _ => "null",
    }
}

const ADA: &str =
    r#"{"accountId":"account-ada","displayName":"Ada Example","emailAddress":"ada@example.com"}"#;

const OTHER: &str = r#"{"accountId":"account-other","displayName":"Ada Example"}"#;

const STATUSES: [(&str, &str); 4] = [
    ("Done", "done"),
    ("In Progress", "indeterminate"),
    ("To Do", "new"),
    ("Someday", "undefined"),
];

fn status(number: usize) -> String {
    status_called(STATUSES[number % 4].0)
}

/// The one that it was given, or else its first one.
fn status_of(key: &str) -> String {
    let given = remembered(&format!("status-{key}"));
    given.map_or_else(|| status(number_of(key)), |name| status_called(&name))
}

fn status_called(name: &str) -> String {
    let known = STATUSES.iter().find(|(known, _)| *known == name);
    let category = known.map_or("indeterminate", |(_, category)| category);
    format!(
        r#"{{"id":"1","name":"{name}","description":"","statusCategory":{{"id":1,"key":"{category}","name":"{name}"}}}}"#
    )
}

fn issue(key: &str, is_own: bool, more: &str) -> String {
    let number = number_of(key);
    let priority = if number % 5 == 0 {
        "null"
    } else {
        r#"{"id":"3","name":"Medium"}"#
    };
    format!(
        r#"{{"id":"{number}","key":"{key}","self":"https://{}/rest/api/3/issue/{number}","fields":{{"summary":"Title of {key}","status":{},"priority":{priority},"issuetype":{{"id":"1","name":"Task","subtask":false}},"assignee":{}{more}}},"transitions":null}}"#,
        site(),
        status_of(key),
        assignee(number, is_own),
    )
}

fn paragraph(text: &str) -> String {
    format!(r#"{{"type":"paragraph","content":[{{"type":"text","text":"{text}"}}]}}"#)
}

fn change(key: &str, status: &str) -> Answer {
    if moves("waits") {
        hold("move");
    }
    let why = sentence(
        "The status cannot be changed: the field {0} is required.",
        "Durum değiştirilemedi: {0} alanı zorunlu.",
    );
    let report = |result: &str, message: &str, worked: u8| {
        format!(
            r#"{{"results":[{{"id":"{key}","status":"{result}","message":"{message}"}}],"totalCount":1,"successCount":{worked}}}"#
        )
    };
    let is_refused = [
        "refused", "unnamed", "failure", "counts", "offline", "gateway", "crashes", "vague",
    ]
    .into_iter()
    .any(moves);
    let works = !moves("nothing") && (!is_refused || moves("works"));
    if let Some(folder) = notes().filter(|_| works) {
        std::fs::write(folder.join(format!("status-{key}")), status).unwrap();
    }
    if moves("refused") {
        return Err(why);
    }
    if moves("unnamed") {
        println!("\u{2717} {why}");
        return Err("command execution failed".into());
    }
    if moves("failure") {
        return Ok(report("FAILURE", &why, 0));
    }
    if moves("offline") {
        let address = format!("https://{}/rest/api/3/issue/{key}/transitions", site());
        return Err(format!(r#"Post "{address}": dial tcp: lookup example: no such host"#));
    }
    if moves("gateway") {
        let why = format!("Failure: {key} can't be transitioned: 504 Gateway Timeout");
        return Err(why);
    }
    if moves("crashes") {
        eprintln!("panic: runtime error: invalid memory address\n\ngoroutine 1 [running]:");
        std::process::exit(2);
    }
    if moves("vague") {
        return Err("command execution failed".into());
    }
    if moves("counts") {
        return Ok(r#"{"totalCount":1,"successCount":0}"#.into());
    }
    if moves("hangs") {
        hold("never");
    }
    Ok(if moves("empty") {
        String::new()
    } else if moves("strange") {
        format!(r#"[{{"issue":"{key}","from":"A","to":"{status}"}}]"#)
    } else if moves("broken") {
        r#"{"results":[{"id":"#.into()
    } else {
        report("SUCCESS", "", 1)
    })
}

fn view(key: &str) -> Answer {
    if fails("network") || moves("lost") {
        return Err("failed to fetch work item details".into());
    }
    if fails("issue") || is_gone(key) {
        return Err(sentence(
            "Issue does not exist or you do not have permission to see it.",
            "Böyle bir iş yok ya da bu işi görme izniniz yok.",
        ));
    }
    let (given, all) = how_many_comments();
    // The oldest ones come first.
    let comments = (1..=given).map(|number| {
        format!(
            r#"{{"id":"{number}","author":{ADA},"created":"2026-12-{:02}T10:00:00.000+0300","body":{{"type":"doc","version":1,"content":[{}]}}}}"#,
            1 + number % 28,
            paragraph(&format!("Comment {number}")),
        )
    });
    let cell =
        |kind: &str, text: &str| format!(r#"{{"type":"{kind}","content":[{}]}}"#, paragraph(text));
    let row = |kind: &str, texts: [&str; 2]| {
        let cells = texts.map(|text| cell(kind, text)).join(",");
        format!(r#"{{"type":"tableRow","content":[{cells}]}}"#)
    };
    let more = [
        format!(
            r#""description":{{"type":"doc","version":1,"content":[{},{{"type":"table","content":[{},{}]}},{{"type":"mediaSingle","content":[{{"type":"media","attrs":{{"id":"1"}}}}]}}]}}"#,
            paragraph("What to do."),
            row("tableHeader", ["Field", "Kind"]),
            row("tableCell", ["name", "text"]),
        ),
        format!(r#""reporter":{ADA},"updated":"2026-12-28T10:00:00.000+0300""#),
        format!(
            r#""parent":{{"id":"900","key":"ABC-900","fields":{{"summary":"The parent","status":{}}}}}"#,
            status(1)
        ),
        format!(
            r#""subtasks":[{{"id":"901","key":"ABC-901","fields":{{"summary":"A part","status":{}}}}}]"#,
            status(4)
        ),
        r#""attachment":[{"id":"1","filename":"plan.pdf","size":10,"content":"https://example.atlassian.net/1"}]"#.into(),
        format!(
            r#""comment":{{"comments":[{}],"maxResults":{all},"startAt":0,"total":{all}}}"#,
            comments.collect::<Vec<_>>().join(",")
        ),
    ];
    Ok(issue(key, true, &format!(",{}", more.join(","))))
}

fn how_many_comments() -> (usize, usize) {
    let counts = variable("COMMENTS").unwrap_or("2,2".into());
    let (given, all) = counts.split_once(',').unwrap();
    (given.parse().unwrap(), all.parse().unwrap())
}

/// The newest ones first, as plain texts, and without their dates.
fn comments(limit: usize) -> Answer {
    if fails("network") || fails("comments") {
        println!(
            "\u{2717} {}",
            sentence("The issue no longer exists.", "Bu iş artık yok.")
        );
        return Err("command execution failed".into());
    }
    let (_, all) = how_many_comments();
    let comments = (1..=all).rev().take(limit).map(|number| {
        format!(
            r#"{{"id":"{number}","author":"Ada Example","body":"Comment {number}","visibility":"public"}}"#
        )
    });
    Ok(format!(
        r#"{{"comments":[{}],"isLast":false,"maxResults":{limit},"startAt":0,"total":{all}}}"#,
        comments.collect::<Vec<_>>().join(",")
    ))
}
