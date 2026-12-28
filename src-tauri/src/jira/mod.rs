//! Reads the user's Jira through Atlassian's own `acli`, which keeps the login.
//! Terminus sees no password or key.

mod run;

/// The program of `tests/fixtures/jira_cli.rs` in the place of `acli`. What it
/// does is chosen by the variables that are described there.
#[cfg(test)]
mod stand_in {
    use std::collections::HashMap;
    use std::path::Path;
    use std::process::Command;
    use std::sync::OnceLock;
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    use tempfile::TempDir;

    use crate::pty::{process_started_at, LoginEnvironment};

    /// Only against waiting forever: a loaded computer can be slow.
    const PATIENCE: Duration = Duration::from_secs(40);

    /// Where it is. Built once for all tests.
    fn folder() -> &'static Path {
        static FOLDER: OnceLock<TempDir> = OnceLock::new();
        let folder = FOLDER.get_or_init(|| {
            let folder = tempfile::tempdir().unwrap();
            let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/jira_cli.rs");
            let program = format!("acli{}", std::env::consts::EXE_SUFFIX);
            let compiler = std::env::var_os("RUSTC").unwrap_or_else(|| "rustc".into());
            let built = Command::new(compiler)
                .args(["--edition", "2021", "-o"])
                .args([&folder.path().join(program), &source])
                .status()
                .unwrap();
            assert!(built.success());
            folder
        });
        folder.path()
    }

    /// Something that happened to a call, in the order in which it did.
    #[derive(Debug)]
    pub struct Note {
        pub has_started: bool,
        pub process: i32,
        at: SystemTime,
        /// As `{:?}` writes them.
        pub args: String,
    }

    /// Where the calls of one test note what they do, and wait. Those that still
    /// wait end when it is dropped.
    pub struct Stage {
        folder: TempDir,
    }

    impl Note {
        /// Another program can get the number of one that has ended.
        fn is_running(&self) -> bool {
            // Not every system knows it better than to the second.
            let latest = self.at + Duration::from_secs(1);
            process_started_at(self.process).is_some_and(|began| began <= latest)
        }
    }

    impl Stage {
        pub fn new() -> Self {
            Self {
                folder: tempfile::tempdir().unwrap(),
            }
        }

        /// Of a terminal that finds the stand-in, which does what `set` says.
        pub fn env(&self, set: &[(&str, &str)]) -> LoginEnvironment {
            let mut env = HashMap::from([
                ("PATH".to_owned(), folder().display().to_string()),
                (
                    "JIRA_CLI_NOTES".to_owned(),
                    self.folder.path().display().to_string(),
                ),
            ]);
            // Without it Windows finds not all of its own libraries.
            if let Ok(root) = std::env::var("SystemRoot") {
                env.insert("SystemRoot".into(), root);
            }
            env.extend(
                set.iter()
                    .map(|(name, value)| ((*name).into(), (*value).into())),
            );
            LoginEnvironment::from_map(env)
        }

        /// Lets those go on that are held by `name`.
        pub fn release(&self, name: &str) {
            std::fs::write(self.folder.path().join(name), "").unwrap();
        }

        pub fn notes(&self) -> Vec<Note> {
            let calls = std::fs::read_to_string(self.folder.path().join("calls"));
            calls
                .unwrap_or_default()
                .split_inclusive('\n')
                // The last one can be on its way.
                .filter_map(|line| line.strip_suffix('\n'))
                .map(|line| {
                    let mut parts = line.splitn(4, ' ');
                    let mut next = || parts.next().unwrap();
                    Note {
                        has_started: next() == "started",
                        process: next().parse().unwrap(),
                        at: UNIX_EPOCH + Duration::from_millis(next().parse().unwrap()),
                        args: next().to_owned(),
                    }
                })
                .collect()
        }

        /// How often it was started with `arg` alone.
        pub fn starts(&self, arg: &str) -> usize {
            let args = format!("{:?}", [arg]);
            let is_start = |note: &&Note| note.has_started && note.args == args;
            self.notes().iter().filter(is_start).count()
        }

        pub fn wait_for_start(&self, arg: &str) {
            self.wait_until(arg, || self.starts(arg) > 0);
        }

        /// Of all that were started here, and of what they started.
        pub fn wait_for_the_end(&self) {
            self.wait_until("the end", || !self.notes().iter().any(Note::is_running));
        }

        pub fn wait_until(&self, what: &str, is_so: impl Fn() -> bool) {
            let started = Instant::now();
            while !is_so() {
                let notes = self.notes();
                assert!(started.elapsed() < PATIENCE, "{what}: {notes:?}");
                std::thread::sleep(Duration::from_millis(10));
            }
        }

        /// The most that ran at the same time.
        pub fn peak(&self) -> usize {
            let mut running = 0;
            let count = |note: Note| {
                running = if note.has_started {
                    running + 1
                } else {
                    running - 1
                };
                running
            };
            self.notes().into_iter().map(count).max().unwrap_or(0)
        }
    }
}
