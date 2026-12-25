//! A command that Terminus types for the user, tried with real shells.
#![cfg(unix)]

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, Weak};
use std::thread::sleep;
use std::time::{Duration, Instant};

use tempfile::TempDir;
use terminus_lib::pty::{
    CommandRun, EventSink, OpenSessionRequest, PromptState, PtyEvent, PtySession, ResolvedProfile,
    SessionManager,
};

const ID: &str = "prompt";
const COMMAND: &str = "echo x > ran";

struct Terminal {
    manager: Arc<SessionManager>,
    session: Arc<PtySession>,
    output: Arc<Mutex<String>>,
    dir: TempDir,
    name: String,
}

impl Terminal {
    fn open(executable: &str, args: &[&str], startup: &str) -> Self {
        let dir = tempfile::tempdir().expect("tempdir");
        let home = dir.path().join("home");
        std::fs::create_dir_all(home.join("fish")).expect("home");
        for file in [".zshrc", "bashrc", "fish/config.fish"] {
            std::fs::write(home.join(file), startup).expect("start-up file");
        }
        let work = dir.path().join("work");
        std::fs::create_dir(&work).expect("work");
        let home_text = home.to_string_lossy().into_owned();
        let env = [
            ("PS1", "READY> "),
            ("PATH", "/usr/bin:/bin"),
            ("TERM", "xterm-256color"),
            ("HOME", &home_text),
            ("ZDOTDIR", &home_text),
            ("XDG_CONFIG_HOME", &home_text),
            ("XDG_DATA_HOME", &home_text),
            ("XDG_CACHE_HOME", &home_text),
            // The zsh of Ubuntu asks something first where others can write in
            // its folders, as on the machines of GitHub.
            ("skip_global_compinit", "1"),
        ];
        let manager = Arc::new(SessionManager::new());
        let output = Arc::new(Mutex::new(String::new()));
        let args = args
            .iter()
            .map(|arg| arg.replace("BASHRC", &home.join("bashrc").to_string_lossy()));
        manager
            .open(
                OpenSessionRequest {
                    session_id: ID.into(),
                    profile: ResolvedProfile {
                        executable: executable.into(),
                        args: args.collect(),
                        env: env.map(|(key, value)| (key.into(), value.into())).into(),
                        cwd: work,
                    },
                    cols: 80,
                    rows: 24,
                },
                terminal(Arc::downgrade(&manager), Arc::clone(&output)),
            )
            .expect("open");
        Self {
            session: manager.get_session(ID).expect("session"),
            manager,
            output,
            dir,
            name: executable.into(),
        }
    }

    fn write(&self, data: &str) {
        self.manager.write(ID, data).expect("write");
    }

    fn wait_for_output(&self, text: &str) {
        self.wait(text, || self.output.lock().expect("output").contains(text));
    }

    fn wait(&self, what: &str, done: impl Fn() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(10);
        while !done() {
            let output = self.output.lock().expect("output").clone();
            assert!(
                Instant::now() < deadline,
                "{} never came to {what:?}: {output:?}",
                self.name
            );
            sleep(Duration::from_millis(20));
        }
    }

    /// Runs `COMMAND` like Terminus does; None when the prompt was not free.
    fn run(&self) -> Option<CommandRun> {
        match self.session.wait_for_prompt(false) {
            PromptState::Ready(typed) => Some(
                self.session
                    .run_at_prompt(typed, COMMAND, || true)
                    .expect("run"),
            ),
            _ => None,
        }
    }

    fn work(&self) -> PathBuf {
        self.dir.path().join("work")
    }

    fn wait_for_file(&self, name: &str) {
        let path = self.work().join(name);
        self.wait(name, || path.exists());
    }

    fn files(&self) -> Vec<String> {
        let mut files: Vec<_> = std::fs::read_dir(self.work())
            .expect("read dir")
            .map(|entry| {
                let name = entry.expect("entry").file_name();
                name.to_string_lossy().into_owned()
            })
            .collect();
        files.sort();
        files
    }
}

impl Drop for Terminal {
    fn drop(&mut self) {
        self.manager.close_all();
    }
}

/// Keeps the output, and answers what fish asks a terminal before it starts.
fn terminal(manager: Weak<SessionManager>, output: Arc<Mutex<String>>) -> EventSink {
    Arc::new(move |event| {
        let PtyEvent::Output { data, seq, .. } = event else {
            return;
        };
        output.lock().expect("output").push_str(&data);
        if let Some(manager) = manager.upgrade() {
            let _ = manager.ack_output(ID, seq);
            if data.contains("\x1b[0c") || data.contains("\x1b[c") {
                let _ = manager.write(ID, "\x1b[?62;22c");
            }
        }
    })
}

/// The shells of this computer, with the start-up file set to `startup`.
fn shells(startup: &str) -> Vec<Terminal> {
    let fish = std::env::var("TERMINUS_TEST_FISH").unwrap_or("/opt/homebrew/bin/fish".into());
    [
        ("/bin/zsh", vec!["-i"]),
        ("/bin/bash", vec!["--rcfile", "BASHRC", "-i"]),
        ("/opt/homebrew/bin/bash", vec!["--rcfile", "BASHRC", "-i"]),
        (fish.as_str(), vec!["-i"]),
        ("/usr/bin/fish", vec!["-i"]),
    ]
    .into_iter()
    .filter(|(shell, _)| Path::new(shell).exists())
    .map(|(shell, args)| Terminal::open(shell, &args, startup))
    .collect()
}

#[test]
fn runs_a_command_nobody_asked_for_once_the_shell_is_ready() {
    for shell in shells("sleep 1\n") {
        let PromptState::Ready(typed) = shell.session.wait_for_prompt(true) else {
            panic!("{} shows a prompt", shell.name);
        };
        let ran = shell
            .session
            .run_at_prompt(typed, COMMAND, || true)
            .expect("run");
        assert_eq!(ran, CommandRun::Started, "{}", shell.name);
        shell.wait_for_file("ran");
    }
}

#[test]
fn never_answers_a_question_of_the_start_up_files() {
    for (executable, args, question) in [
        ("/bin/zsh", vec!["-i"], "read 'a?QUESTION '"),
        ("/bin/zsh", vec!["-i"], "read -s 'a?QUESTION '"),
        ("/bin/zsh", vec!["-i"], "read -sk1 'a?QUESTION '"),
        (
            "/bin/bash",
            vec!["--rcfile", "BASHRC", "-i"],
            "read -p 'QUESTION ' a",
        ),
        (
            "/bin/bash",
            vec!["--rcfile", "BASHRC", "-i"],
            "read -s -n1 -p 'QUESTION ' a",
        ),
    ] {
        if !Path::new(executable).exists() {
            continue;
        }
        let shell = Terminal::open(
            executable,
            &args,
            &format!("{question}\necho \"$a\" > answer\n"),
        );
        shell.wait_for_output("QUESTION");
        assert_eq!(
            shell.session.wait_for_prompt(false),
            PromptState::Busy,
            "{question}"
        );
        assert!(shell.files().is_empty(), "{question}");
        shell.write("y\r");
        shell.wait_for_file("answer");
        let answer = std::fs::read_to_string(shell.work().join("answer")).expect("answer");
        assert_eq!(answer.trim(), "y", "{question}");
        assert_eq!(
            shell.session.wait_for_prompt(true),
            PromptState::Unfinished,
            "the user already works in it"
        );
    }
}

#[test]
fn leaves_programs_alone() {
    for program in ["/bin/cat", "/usr/bin/vi"] {
        if !Path::new(program).exists() {
            continue;
        }
        let terminal = Terminal::open(program, &[], "");
        sleep(Duration::from_millis(300));
        assert_eq!(
            terminal.session.wait_for_prompt(false),
            PromptState::Busy,
            "{program}"
        );
    }
    for shell in shells("") {
        shell.run().expect("prompt");
        shell.wait_for_file("ran");
        std::fs::remove_file(shell.work().join("ran")).expect("remove");
        shell.write("printf 'is-%s' on; cat\r");
        shell.wait_for_output("is-on");
        sleep(Duration::from_millis(300));
        assert_eq!(shell.run(), None, "{}", shell.name);
        assert!(shell.files().is_empty(), "{}", shell.name);
    }
}

#[test]
fn keeps_what_the_user_has_begun_to_type() {
    for shell in shells("") {
        assert!(matches!(
            shell.session.wait_for_prompt(true),
            PromptState::Ready(_)
        ));
        shell.write("touch mi");
        for unasked in [true, false] {
            assert_eq!(
                shell.session.wait_for_prompt(unasked),
                PromptState::Unfinished,
                "{}",
                shell.name
            );
        }
        shell.write("ne\r");
        shell.wait_for_file("mine");
        assert_eq!(shell.files(), ["mine"], "{}", shell.name);
    }
}

/// Enter does not end a command when a quote is open or the line goes on.
#[test]
fn never_joins_a_command_that_goes_on_after_enter() {
    for begun in ["touch 'joined\r", "touch joined \\\r", "ls\r"] {
        for shell in shells("") {
            assert!(matches!(
                shell.session.wait_for_prompt(true),
                PromptState::Ready(_)
            ));
            shell.write(begun);
            sleep(Duration::from_millis(300));
            assert_eq!(
                shell.run(),
                Some(CommandRun::Started),
                "{} after {begun:?}",
                shell.name
            );
            shell.wait_for_file("ran");
            assert_eq!(shell.files(), ["ran"], "{} after {begun:?}", shell.name);
        }
    }
}

#[test]
fn keys_of_the_user_call_it_off() {
    for shell in shells("") {
        let PromptState::Ready(typed) = shell.session.wait_for_prompt(true) else {
            panic!("{} shows a prompt", shell.name);
        };
        shell.write("touch mine\r");
        let ran = shell
            .session
            .run_at_prompt(typed, COMMAND, || true)
            .expect("run");
        assert_eq!(ran, CommandRun::Unfinished, "{}", shell.name);
        shell.wait_for_file("mine");
        sleep(Duration::from_millis(300));
        assert_eq!(shell.files(), ["mine"], "{}", shell.name);
    }
}

/// A click in front of the terminal, where the user has worked before.
#[test]
fn runs_what_the_user_clicked_only_at_a_free_prompt() {
    for shell in shells("") {
        let click = |command: &str| shell.session.run_if_free(command).expect("click");
        let settle = || sleep(Duration::from_millis(300));
        shell.session.wait_for_prompt(true);
        shell.write("true\r");
        settle();
        let before = shell.output.lock().expect("output").len();
        assert!(click("touch one"), "{}", shell.name);
        shell.wait_for_file("one");
        let shown = shell.output.lock().expect("output")[before..].to_string();
        assert!(!shown.contains("^C"), "{}: {shown:?}", shell.name);
        settle();

        shell.write("touch mi");
        assert!(!click("touch two"), "{} has a begun line", shell.name);
        shell.write("ne\r");
        shell.wait_for_file("mine");
        settle();

        shell.write("cat > said\r");
        shell.wait_for_file("said");
        settle();
        assert!(!click("touch two"), "{} runs a program", shell.name);
        shell.write("\x04");
        settle();
        assert_eq!(shell.files(), ["mine", "one", "said"], "{}", shell.name);
        let said = std::fs::read_to_string(shell.work().join("said")).expect("said");
        assert_eq!(said, "", "{}", shell.name);
    }
}

#[test]
fn runs_the_first_command_of_a_new_shell_unless_the_user_is_faster() {
    for shell in shells("sleep 1\n") {
        assert!(shell.session.run_first(COMMAND).expect("run"));
        shell.wait_for_file("ran");
    }
    for shell in shells("sleep 1\n") {
        shell.write("touch mine\r");
        assert!(!shell.session.run_first(COMMAND).expect("run"));
        shell.wait_for_file("mine");
        sleep(Duration::from_millis(300));
        assert_eq!(shell.files(), ["mine"], "{}", shell.name);
    }
}

#[test]
fn runs_several_pasted_lines_with_one_enter() {
    for shell in shells("") {
        // The old one of macOS does not know the marks around a paste.
        if cfg!(target_os = "macos") && shell.name == "/bin/bash" {
            continue;
        }
        shell.session.wait_for_prompt(true);
        shell.wait_for_output("\x1b[?2004h");
        let lines = "\x1b[200~for a in 1 2; do\r  touch f$a\rdone\x1b[201~";
        let lines = if shell.name.ends_with("fish") {
            "\x1b[200~touch f1\rtouch f2\x1b[201~"
        } else {
            lines
        };
        assert!(shell.session.run_if_free(lines).expect("run"));
        shell.wait_for_file("f2");
        assert_eq!(shell.files(), ["f1", "f2"], "{}", shell.name);
    }
}

/// Getting a new prompt takes time, in which the reason can go away.
#[test]
fn asks_last_whether_it_is_still_wanted() {
    for shell in shells("") {
        shell.session.wait_for_prompt(true);
        shell.write("ls\r");
        sleep(Duration::from_millis(300));
        let PromptState::Ready(typed) = shell.session.wait_for_prompt(false) else {
            panic!("{} shows a prompt", shell.name);
        };
        let output = || shell.output.lock().expect("output").len();
        let before = output();
        let ran = shell.session.run_at_prompt(typed, COMMAND, || {
            // fish draws nothing when there was nothing to drop.
            assert!(output() > before || shell.name.ends_with("fish"));
            false
        });
        assert_eq!(ran.expect("run"), CommandRun::Unwanted, "{}", shell.name);
        shell.write("touch free\r");
        shell.wait_for_file("free");
        assert_eq!(shell.files(), ["free"], "{}", shell.name);
    }
}

#[test]
fn types_nothing_when_the_prompt_cannot_be_cleared() {
    for shell in shells("") {
        if shell.name.ends_with("fish") {
            continue; // It handles Ctrl-C by itself, whatever the terminal is set to.
        }
        shell.session.wait_for_prompt(true);
        shell.write("stty intr undef\r");
        sleep(Duration::from_millis(500));
        shell.write("touch 'joined\r");
        sleep(Duration::from_millis(300));
        assert_eq!(shell.run(), Some(CommandRun::Busy), "{}", shell.name);
        assert!(shell.files().is_empty(), "{}", shell.name);
    }
}

/// A restarted terminal has a new shell under the same id.
#[test]
fn never_reaches_the_shell_that_came_after() {
    for shell in shells("") {
        let PromptState::Ready(typed) = shell.session.wait_for_prompt(true) else {
            panic!("{} shows a prompt", shell.name);
        };
        shell.manager.close(ID).expect("close");
        assert_eq!(shell.session.wait_for_prompt(false), PromptState::Busy);
        assert!(!matches!(
            shell.session.run_at_prompt(typed, COMMAND, || true),
            Ok(CommandRun::Started)
        ));
    }
}

#[test]
fn gives_what_the_shell_was_started_with() {
    let terminal = Terminal::open("/bin/cat", &[], "");
    assert_eq!(terminal.session.env("PS1").as_deref(), Some("READY> "));
    assert_eq!(terminal.session.env("TERMINUS_NOT_SET"), None);
}
