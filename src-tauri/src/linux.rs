//! What Terminus asks inside a Linux that runs in Windows, and what the answers
//! mean. Nothing here needs Windows, so it can be tried on any Linux.
//!
//! The scripts are for `sh`, also for that of BusyBox.

use crate::claude::shell_quoted;

/// What `/proc/<id>/stat` tells about a process.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Process {
    pub name: String,
    pub parent: i32,
    /// Whether it runs in a terminal at all.
    pub has_terminal: bool,
    /// The process group that has this terminal now.
    pub front: i32,
    /// When it began, as Claude Code notes it, too.
    pub started: String,
}

impl Process {
    /// `921 (claude) S 874 …`; the name can have anything in it. None when it
    /// has ended, and only its parent has not looked yet.
    pub(crate) fn read(stat: &str) -> Option<Self> {
        let (start, rest) = stat.rsplit_once(')')?;
        let (_, name) = start.split_once('(')?;
        let fields: Vec<_> = rest.split_whitespace().collect();
        if matches!(*fields.first()?, "Z" | "X") {
            return None;
        }
        Some(Self {
            name: name.to_owned(),
            parent: fields.get(1)?.parse().ok()?,
            has_terminal: *fields.get(4)? != "0",
            front: fields.get(5)?.parse().ok()?,
            started: (*fields.get(19)?).to_owned(),
        })
    }
}

/// Where a system has its things.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Facts {
    /// As `wsl -d` names it.
    pub name: String,
    pub home: String,
    /// Where the user has told Claude Code to keep its records.
    pub config: Option<String>,
    /// The folder with drive C of Windows.
    pub drive: String,
    /// The shell that a command finds what a terminal finds in. None as long as
    /// no start-up files were asked: they can name another folder.
    pub shell: Option<String>,
}

/// Puts the shell of the user into `s`. Others than these read other commands.
const USER_SHELL: &str = r#"s=$(getent passwd "$(id -u)" 2>/dev/null | cut -d: -f7)
[ -x "$s" ] || s=${SHELL:-/bin/sh}
case ${s##*/} in sh|ash|dash|ksh|bash|zsh|fish) ;; *) s=/bin/sh ;; esac
"#;

/// Asks for them, first without the shell of the user, should it not get far.
/// Start-up files can write in between, and keep the pipe open.
pub(crate) fn ask_for_facts() -> String {
    const TELL: &str = r#"printf '\nsystem\n%s\n%s\n%s\n%s\n%s\n' "$WSL_DISTRO_NAME" "$HOME" "$CLAUDE_CONFIG_DIR" "$(wslpath -u 'C:\' 2>/dev/null)" "$TERMINUS_ASKS""#;
    // Start-up files can go on with another shell, which reads its commands from
    // here. It is no terminal, so only asked anew it reads its own files.
    const ASK_THE_OTHER: &str = r#"read -r s <"/proc/$PPID/comm"
case $s in bash|zsh|fish) ;; *) exit ;; esac
TERMINUS_ASKS=$s exec "$s" -lic "$TERMINUS_LINE" </dev/null"#;
    let line = shell_quoted(&format!("exec /bin/sh -c {}", shell_quoted(TELL)));
    let ask_the_other = format!("/bin/sh -c {}", shell_quoted(ASK_THE_OTHER));
    // The empty lines are for start-up files that ask something.
    let commands = shell_quoted(&format!("\n\n\n{ask_the_other}\n"));
    format!(
        "{USER_SHELL}unset TERMINUS_ASKS\n{TELL}\n\
         TERMINUS_ASKS=$s TERMINUS_LINE={line}\nexport TERMINUS_ASKS TERMINUS_LINE\n\
         printf %s {commands} | \"$s\" -lic \"$TERMINUS_LINE\" 2>/dev/null"
    )
}

impl Facts {
    /// Whether start-up files were asked, too. There is nothing after that.
    pub(crate) fn are_all(said: &str) -> bool {
        Self::read(said).is_some_and(|facts| facts.shell.is_some())
    }

    /// The last ones, of those that are complete.
    pub(crate) fn read(said: &str) -> Option<Self> {
        let (said, _) = said.rsplit_once('\n')?;
        let lines: Vec<_> = said.split('\n').collect();
        let starts = (0..lines.len()).rev().filter(|at| lines[*at] == "system");
        let some = |text: &str| Some(text.to_owned()).filter(|text| !text.trim().is_empty());
        starts.into_iter().find_map(|at| {
            let [name, home, config, drive, shell] = *lines.get(at + 1..at + 6)? else {
                return None;
            };
            let is_name = !name.is_empty() && !name.contains(['\\', '/']);
            (is_name && home.starts_with('/')).then(|| Self {
                name: name.to_owned(),
                home: home.to_owned(),
                config: some(config),
                drive: drive.to_owned(),
                shell: some(shell),
            })
        })
    }
}

/// Runs `line` with sh, as it finds things in `shell`, that of the user. Only
/// what `line` itself says is heard: start-up files can write anything, or read
/// what is meant for it.
pub(crate) fn run_as_user(shell: Option<&str>, line: &str) -> String {
    // Where Claude Code installs itself is in the PATH only with some
    // installers. Start-up files can set a new PATH, so this comes after them.
    let line = format!("PATH=$PATH:$HOME/.local/bin:$HOME/.claude/local\nexport PATH\n{line}");
    let line = format!("exec /bin/sh -c {} <&3 >&4 2>&5", shell_quoted(&line));
    let shell = match shell {
        Some(shell) => format!(
            "s={}\ncommand -v \"$s\" >/dev/null || s=/bin/sh\n",
            shell_quoted(shell)
        ),
        None => USER_SHELL.to_owned(),
    };
    format!(
        "{shell}exec 3<&0 4>&1 5>&2 </dev/null >/dev/null 2>&1\nexec \"$s\" -lic {}",
        shell_quoted(&line)
    )
}

/// The shell of a terminal. It stays the same process when it becomes another
/// shell, as with `exec zsh`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Shell {
    pub process_id: i32,
    /// Only with this the number still means the same program.
    pub started: String,
}

/// Names the shell of the terminal whose processes have `$1` in their
/// environment. All that it starts has that, too, and so do other terminals that
/// were opened from there: in tmux, in an editor, or with a second `wsl`. The
/// shell is the first process of its terminal, was not started by any of the
/// others, and began before them.
pub(crate) const FIND_SHELL: &str = r#"has() {
  tr '\0' '\n' 2>/dev/null <"$1" | grep -qxF "$2"
}
files=$(grep -lsF "$1" /proc/[0-9]*/environ)
# That of BusyBox stops at the end of the first variable.
[ -n "$files" ] || for file in /proc/[0-9]*/environ; do
  [ -r "$file" ] && has "$file" "$1" && files="$files $file"
done
shell= first=
for file in $files; do
  process=${file%/environ}
  read -r line 2>/dev/null <"$process/stat" || continue
  set -- "$1" ${line##*) }
  [ "$5" = "${process#/proc/}" ] && [ "$6" != 0 ] || continue
  [ -r "/proc/$3/environ" ] && has "/proc/$3/environ" "$1" && continue
  if [ -z "$shell" ] || [ "${21}" -lt "$first" ]; then
    shell=$5 first=${21}
  fi
done
[ -z "$shell" ] || echo "$shell $first""#;

impl Shell {
    pub(crate) fn read(said: &str) -> Option<Self> {
        let (process_id, started) = said.trim().split_once(' ')?;
        Some(Self {
            process_id: process_id.parse().ok()?,
            started: started.to_owned(),
        })
    }
}

/// A shell that waits for a command.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Prompt {
    pub shell: String,
    /// Ctrl-C makes it drop what stands there.
    pub is_interrupted_by_ctrl_c: bool,
    pub folder: String,
}

/// Looks up to `$3` times, ten times a second, whether the shell `$1` that began
/// at `$2` waits for a command. Goes by the same signs as `edits_a_line`.
pub(crate) const FIND_PROMPT: &str = r#"look() {
  read -r line 2>/dev/null <"/proc/$1/stat" || exit 1
  name=${line#*\(} name=${name%\)*}
  set -- "$1" "$2" ${line##*) }
  [ "${22}" = "$2" ] || exit 1
  [ "$8" = "$1" ] || return 1
  case $name in sh|bash|zsh|fish) ;; *) return 1 ;; esac
  modes=" $(stty -a 2>/dev/null <"/proc/$1/fd/0" | tr '\n;' '  ') "
  for mode in -icanon -echo isig opost; do
    case $modes in *" $mode "*) ;; *) return 1 ;; esac
  done
  case $modes in *' inlcr '*|*' -icrnl '*) ;; *) return 1 ;; esac
}
looks=$3
until look "$1" "$2"; do
  looks=$((looks - 1))
  [ "$looks" -gt 0 ] || exit 1
  sleep 0.1
done
case $modes in *' intr = ^C '*) key=yes ;; *) key=no ;; esac
printf 'prompt\n%s\n%s\n%s\n' "$name" "$key" "$(readlink "/proc/$1/cwd")""#;

impl Prompt {
    pub(crate) fn read(said: &str) -> Option<Self> {
        let mut lines = said.lines();
        // The name of a folder can have more than one line.
        let [Some("prompt"), Some(shell), Some(key), Some(folder), None] =
            [(); 5].map(|()| lines.next())
        else {
            return None;
        };
        folder.starts_with('/').then(|| Self {
            shell: shell.to_owned(),
            is_interrupted_by_ctrl_c: key == "yes",
            folder: folder.to_owned(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_what_linux_tells_about_a_process() {
        let stat = |state: &str| {
            format!(
                "7 (a) (b) {state} 5 7 7 34816 9 {}49211 9 9",
                "0 ".repeat(13)
            )
        };
        assert_eq!(
            Process::read(&stat("S")),
            Some(Process {
                name: "a) (b".into(),
                parent: 5,
                has_terminal: true,
                front: 9,
                started: "49211".into(),
            })
        );
        assert_eq!(Process::read(&stat("Z")), None);
        assert_eq!(Process::read(""), None);
        let daemon = stat("S").replace("34816 9", "0 -1");
        assert!(!Process::read(&daemon).unwrap().has_terminal);
    }

    #[test]
    fn takes_only_whole_answers() {
        assert_eq!(Shell::read(""), None);
        assert_eq!(Shell::read("12\n"), None);
        assert_eq!(Prompt::read("prompt\nbash\nyes\n"), None);
        assert_eq!(Prompt::read("prompt\nbash\nyes\n\n"), None);
        let two_lines = "prompt\nbash\nyes\n/srv/shop\nold\n";
        assert_eq!(Prompt::read(two_lines), None, "it is another folder");
        let prompt = Prompt::read("prompt\nbash\nno\n/srv/a b\n").unwrap();
        assert_eq!(prompt.folder, "/srv/a b");
        assert!(!prompt.is_interrupted_by_ctrl_c);
    }

    #[test]
    fn takes_the_last_complete_facts() {
        let first = "system\nUbuntu\n/home/ada\n\n/mnt/c/\n\n";
        let facts = Facts::read(first).unwrap();
        assert_eq!(facts.name, "Ubuntu");
        assert_eq!((facts.config, facts.shell), (None, None));
        for cut in [
            "system\nUbuntu",
            "system\nUbuntu\n/root\n/x\n/mnt/c/\n/bin/z",
        ] {
            let facts = Facts::read(&format!("{first}{cut}")).unwrap();
            assert_eq!(facts.home, "/home/ada", "{cut}");
        }
        let second = "system\nUbuntu\n/home/ada\n/srv/claude\n/mnt/c/\n/bin/zsh\n";
        let facts = Facts::read(&format!("{first}{second}")).unwrap();
        assert_eq!(facts.config.as_deref(), Some("/srv/claude"));
        assert_eq!(facts.shell.as_deref(), Some("/bin/zsh"));
        assert_eq!(Facts::read(""), None);
    }

    /// With the start-up files of a user whose shell is bash.
    #[cfg(target_os = "linux")]
    mod as_a_user {
        use std::io::Write;
        use std::os::unix::fs::PermissionsExt;
        use std::process::{Command, Stdio};
        use std::time::Duration;

        use super::*;
        use crate::pipes::said_by;

        struct Home(tempfile::TempDir);

        impl Home {
            fn with(files: &[(&str, &str)]) -> Self {
                let home = tempfile::tempdir().unwrap();
                let profile = [(".profile", ". ~/.bashrc\n")];
                for (name, text) in profile.iter().chain(files) {
                    std::fs::write(home.path().join(name), text).unwrap();
                }
                Self(home)
            }

            fn command(&self, script: &str) -> Command {
                let mut command = Command::new("/bin/sh");
                command
                    .args(["-c", script])
                    .env("HOME", self.0.path())
                    .env("WSL_DISTRO_NAME", "Ubuntu")
                    .env_remove("CLAUDE_CONFIG_DIR")
                    .env_remove("ZDOTDIR")
                    .env_remove("XDG_CONFIG_HOME");
                command
            }

            fn facts(&self, patience: Duration) -> Facts {
                let command = self.command(&ask_for_facts());
                Facts::read(&said_by(command, patience, Facts::are_all)).unwrap()
            }

            fn says(&self, shell: Option<&str>, line: &str, input: &str) -> String {
                let mut child = self
                    .command(&run_as_user(shell, line))
                    .stdin(Stdio::piped())
                    .stdout(Stdio::piped())
                    .spawn()
                    .unwrap();
                let mut stdin = child.stdin.take().unwrap();
                stdin.write_all(input.as_bytes()).unwrap();
                drop(stdin);
                String::from_utf8(child.wait_with_output().unwrap().stdout).unwrap()
            }
        }

        const LONG: Duration = Duration::from_secs(20);

        #[test]
        fn start_up_files_can_name_another_folder() {
            let startup = "echo noise\nread x\nexport CLAUDE_CONFIG_DIR=/srv/claude\n";
            let home = Home::with(&[(".bashrc", startup)]);
            let facts = home.facts(LONG);
            assert_eq!(facts.name, "Ubuntu");
            assert_eq!(facts.home, home.0.path().to_string_lossy());
            assert_eq!(facts.config.as_deref(), Some("/srv/claude"));
            assert_eq!(facts.shell.as_deref(), Some("/bin/bash"));
        }

        #[test]
        fn does_not_wait_for_what_start_up_files_leave_behind() {
            let home = Home::with(&[(".bashrc", "sleep 30 &\nprintf noise\n")]);
            let started = std::time::Instant::now();
            assert!(home.facts(LONG).shell.is_some());
            assert!(started.elapsed() < LONG / 2);
        }

        #[test]
        fn a_shell_that_never_gets_ready_does_not_hide_the_rest() {
            let home = Home::with(&[(".bashrc", "sleep 30\n")]);
            let facts = home.facts(Duration::from_secs(1));
            assert_eq!(facts.home, home.0.path().to_string_lossy());
            assert_eq!(facts.shell, None);
        }

        #[test]
        fn follows_a_shell_that_becomes_another_one() {
            for (other, file, set) in [
                ("zsh", ".zshrc", "export CLAUDE_CONFIG_DIR=/srv/other"),
                (
                    "fish",
                    ".config/fish/config.fish",
                    "set -x CLAUDE_CONFIG_DIR /srv/other",
                ),
            ] {
                let home = Home::with(&[(".bashrc", &format!("exec {other}\n"))]);
                let file = home.0.path().join(file);
                std::fs::create_dir_all(file.parent().unwrap()).unwrap();
                std::fs::write(file, set).unwrap();
                let facts = home.facts(LONG);
                assert_eq!(facts.shell.as_deref(), Some(other));
                assert_eq!(facts.config.as_deref(), Some("/srv/other"));
                let said = home.says(facts.shell.as_deref(), "cat", "hello");
                assert_eq!(said, "hello");
            }
        }

        #[test]
        fn does_not_ask_a_shell_that_reads_other_commands() {
            let home = Home::with(&[(".bashrc", "")]);
            let folder = home.0.path().to_string_lossy().into_owned();
            let nu = format!("#!/bin/sh\necho x > {folder}/asked\n");
            let getent = format!("#!/bin/sh\necho ada:x:0:0::/:{folder}/nu\n");
            for (name, text) in [("nu", nu), ("getent", getent)] {
                let file = home.0.path().join(name);
                std::fs::write(&file, text).unwrap();
                let mode = std::fs::Permissions::from_mode(0o755);
                std::fs::set_permissions(&file, mode).unwrap();
            }
            let mut command = home.command(&ask_for_facts());
            let path = std::env::var("PATH").unwrap();
            command.env("PATH", format!("{folder}:{path}"));
            let facts = Facts::read(&said_by(command, LONG, Facts::are_all)).unwrap();
            assert_eq!(facts.shell.as_deref(), Some("/bin/sh"));
            assert!(!home.0.path().join("asked").exists());
        }

        #[test]
        fn hears_only_what_the_command_says() {
            let startup = "echo noise\nread x\nalias cat='echo no'\n";
            let home = Home::with(&[(".bashrc", startup)]);
            let line = "exec env A='b c' sh -c 'cat; echo \"$A\"'";
            for shell in [Some("/bin/bash"), None] {
                let said = home.says(shell, line, "it's\n");
                assert_eq!(said, "it's\nb c\n", "{shell:?}");
            }
        }

        #[test]
        fn finds_a_program_where_claude_code_installs_itself() {
            let home = Home::with(&[(".bashrc", "")]);
            let folder = home.0.path().join(".local/bin");
            std::fs::create_dir_all(&folder).unwrap();
            let file = folder.join("claude-for-a-test");
            std::fs::write(&file, "#!/bin/sh\necho here\n").unwrap();
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
            for shell in [Some("/bin/bash"), None] {
                assert_eq!(home.says(shell, "claude-for-a-test", ""), "here\n");
            }
        }
    }

    /// With the shells of this computer.
    #[cfg(target_os = "linux")]
    mod in_a_terminal {
        use std::io::{Read, Write};
        use std::path::Path;
        use std::process::Command;
        use std::sync::{Arc, Mutex};
        use std::time::{Duration, Instant};

        use portable_pty::{native_pty_system, Child, CommandBuilder, MasterPty, PtySize};

        use super::*;

        type Writer = Arc<Mutex<Box<dyn Write + Send>>>;

        struct Terminal {
            mark: String,
            child: Box<dyn Child + Send + Sync>,
            writer: Writer,
            home: tempfile::TempDir,
            _master: Box<dyn MasterPty + Send>,
        }

        fn new_mark() -> String {
            static NUMBER: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
            let number = NUMBER.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            format!("TERMINUS_SHELL={}.{number}", std::process::id())
        }

        impl Terminal {
            fn open(shell: &str) -> Self {
                Self::with(shell, new_mark(), "")
            }

            fn with(shell: &str, mark: String, startup: &str) -> Self {
                let size = PtySize {
                    rows: 24,
                    cols: 80,
                    pixel_width: 0,
                    pixel_height: 0,
                };
                let pair = native_pty_system().openpty(size).unwrap();
                let home = tempfile::tempdir().unwrap();
                std::fs::create_dir(home.path().join("fish")).unwrap();
                for file in [".bashrc", ".zshrc", "fish/config.fish"] {
                    std::fs::write(home.path().join(file), startup).unwrap();
                }
                let mut command = CommandBuilder::new(shell);
                for name in ["HOME", "ZDOTDIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME"] {
                    command.env(name, home.path());
                }
                command.env("TERM", "xterm-256color");
                // The zsh of Ubuntu asks something first where others can write
                // in its folders, as on the machines of GitHub.
                command.env("skip_global_compinit", "1");
                let (name, value) = mark.split_once('=').unwrap();
                command.env(name, value);
                command.cwd(home.path());
                let child = pair.slave.spawn_command(command).unwrap();
                let mut reader = pair.master.try_clone_reader().unwrap();
                let writer: Writer = Arc::new(Mutex::new(pair.master.take_writer().unwrap()));
                let answers = Arc::clone(&writer);
                std::thread::spawn(move || {
                    let mut part = [0; 4096];
                    while let Ok(length @ 1..) = reader.read(&mut part) {
                        // fish waits until its terminal says what it is.
                        let said = String::from_utf8_lossy(&part[..length]);
                        if said.contains("\x1b[c") || said.contains("\x1b[0c") {
                            let _ = answers.lock().unwrap().write_all(b"\x1b[?1;2c");
                        }
                    }
                });
                Self {
                    mark,
                    child,
                    writer,
                    home,
                    _master: pair.master,
                }
            }

            fn process_id(&self) -> i32 {
                self.child.process_id().unwrap() as i32
            }

            fn types(&self, text: &str) {
                self.writer
                    .lock()
                    .unwrap()
                    .write_all(text.as_bytes())
                    .unwrap();
            }

            fn shell(&self) -> Option<Shell> {
                Shell::read(&run(FIND_SHELL, &[&self.mark]))
            }

            fn prompt(&self, looks: u32) -> Option<Prompt> {
                prompt_of(&self.shell().expect("the shell"), looks)
            }

            fn front(&self) -> i32 {
                process(self.process_id()).unwrap().front
            }

            /// Something else has the terminal.
            fn waits_for_a_program(&self) {
                wait_for("a program", || self.front() != self.process_id());
            }
        }

        impl Drop for Terminal {
            fn drop(&mut self) {
                let _ = self.child.kill();
                let _ = self.child.wait();
            }
        }

        fn run(script: &str, args: &[&str]) -> String {
            let output = Command::new("/bin/sh")
                .args(["-c", script, "sh"])
                .args(args)
                .output()
                .unwrap();
            assert_eq!(String::from_utf8_lossy(&output.stderr), "");
            String::from_utf8(output.stdout).unwrap()
        }

        fn prompt_of(shell: &Shell, looks: u32) -> Option<Prompt> {
            let id = shell.process_id.to_string();
            let args = [&*id, &shell.started, &looks.to_string()];
            Prompt::read(&run(FIND_PROMPT, &args))
        }

        fn process(id: i32) -> Option<Process> {
            Process::read(&std::fs::read_to_string(format!("/proc/{id}/stat")).ok()?)
        }

        fn wait_for(what: &str, is_there: impl Fn() -> bool) {
            let started = Instant::now();
            while !is_there() {
                assert!(started.elapsed() < Duration::from_secs(10), "no {what}");
                std::thread::sleep(Duration::from_millis(20));
            }
        }

        /// Those that are installed; `verify-v02.yml` installs all of them.
        fn shells() -> Vec<&'static str> {
            let known = ["bash", "zsh", "fish"];
            let is_there = |shell: &&str| {
                let folders = ["/bin", "/usr/bin"];
                folders
                    .iter()
                    .any(|dir| Path::new(dir).join(shell).exists())
            };
            known.into_iter().filter(is_there).collect()
        }

        #[test]
        fn finds_the_shell_among_all_that_it_started() {
            for name in shells() {
                let terminal = Terminal::open(name);
                assert!(terminal.prompt(50).is_some(), "{name}");
                terminal.types("sleep 40 &\r");
                terminal.types("script -qc 'sleep 41' /dev/null\r");
                terminal.waits_for_a_program();
                // Of a second `wsl` that was started there.
                let later = Terminal::with(name, terminal.mark.clone(), "");
                wait_for("the later one", || process(later.process_id()).is_some());
                std::thread::sleep(Duration::from_millis(300));
                let found = terminal.shell().expect(name);
                assert_eq!(found.process_id, terminal.process_id(), "{name}");
                let started = process(terminal.process_id()).unwrap().started;
                assert_eq!(found.started, started);
            }
        }

        #[test]
        fn finds_nothing_without_the_mark() {
            assert_eq!(Shell::read(&run(FIND_SHELL, &[&new_mark()])), None);
        }

        #[test]
        fn a_shell_that_becomes_another_one_stays_the_same() {
            for name in shells() {
                let terminal = Terminal::open("bash");
                assert!(terminal.prompt(50).is_some());
                let shell = terminal.shell().unwrap();
                terminal.types(&format!("exec {name}\r"));
                wait_for(name, || {
                    prompt_of(&shell, 1).is_some_and(|prompt| prompt.shell == name)
                });
                assert_eq!(terminal.shell(), Some(shell));
            }
        }

        #[test]
        fn waits_until_the_start_up_files_are_done() {
            for name in shells() {
                let start_up = "sh -c 'until [ -e ~/go ]; do sleep 0.1; done'\n";
                let terminal = Terminal::with(name, new_mark(), start_up);
                wait_for("the shell", || terminal.shell().is_some());
                assert_eq!(terminal.prompt(2), None, "{name}");
                std::fs::write(terminal.home.path().join("go"), "").unwrap();
                assert!(terminal.prompt(50).is_some(), "{name}");
            }
        }

        #[test]
        fn a_shell_at_its_prompt_tells_where_it_is() {
            for name in shells() {
                let terminal = Terminal::open(name);
                let home = std::fs::canonicalize(terminal.home.path()).unwrap();
                let prompt = terminal.prompt(50).expect(name);
                assert_eq!(prompt.shell, name);
                assert_eq!(Path::new(&prompt.folder), home);
                assert!(prompt.is_interrupted_by_ctrl_c);
                terminal.types("sleep 40 &\r");
                terminal.types("mkdir 'a b' && cd 'a b'\r");
                wait_for("the other folder", || {
                    terminal
                        .prompt(1)
                        .is_some_and(|prompt| Path::new(&prompt.folder) == home.join("a b"))
                });
            }
        }

        #[test]
        fn a_program_or_a_question_is_no_prompt() {
            for name in shells() {
                for busy in ["cat", "sleep 40", "read x", "read -s x"] {
                    let terminal = Terminal::open(name);
                    assert!(terminal.prompt(50).is_some(), "{name}");
                    let is_question = busy.starts_with("read");
                    if is_question && name == "fish" {
                        // Its own line editor asks.
                        continue;
                    }
                    terminal.types(&format!("{busy}\r"));
                    if is_question {
                        wait_for(busy, || terminal.prompt(1).is_none());
                    } else {
                        terminal.waits_for_a_program();
                    }
                    assert_eq!(terminal.prompt(3), None, "{busy} in {name}");
                }
            }
        }

        #[test]
        fn another_program_with_the_same_number_is_not_the_shell() {
            let terminal = Terminal::open("bash");
            assert!(terminal.prompt(50).is_some());
            let id = terminal.process_id().to_string();
            assert_eq!(Prompt::read(&run(FIND_PROMPT, &[&id, "1", "3"])), None);
        }
    }
}
