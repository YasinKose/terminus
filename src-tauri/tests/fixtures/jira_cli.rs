//! Stands in for Atlassian's `acli`, in tests and to try the real app without
//! Jira. It needs only the standard library:
//!
//! ```sh
//! rustc --edition 2021 jira_cli.rs -o acli
//! ```
//!
//! What it does is chosen by variables. Without them it says nothing and ends
//! well.
//!
//! - `JIRA_CLI_NOTES`: a folder. In its file `calls` each call notes when it
//!   starts and when it ends by itself, with its process, the milliseconds since
//!   1970, and its arguments.
//! - `JIRA_CLI_LEAVES`: it starts another program, noted as `descendant`, which
//!   keeps the pipes open: `inside` its process group, or `outside` of it.
//! - `JIRA_CLI_ANSWER`: what it says: something `malformed`, that the login is
//!   `unauthorized`, or its `surroundings`, which are its folder and variables.
//! - `JIRA_CLI_FILLS`: two numbers, `out,err`. It says so many bytes there.
//! - `JIRA_CLI_HOLD`: it ends only when a file with this name is in the folder
//!   for the notes.
//! - `JIRA_CLI_DELAY`: it ends only after so many milliseconds more.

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
    if let Some(delay) = variable("DELAY") {
        std::thread::sleep(Duration::from_millis(delay.parse().unwrap()));
    }
    note("ended", std::process::id(), &args);
    code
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
        Some("unauthorized") => {
            eprintln!("Error: unauthorized: use 'acli jira auth login' to authenticate");
            return ExitCode::FAILURE;
        }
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
