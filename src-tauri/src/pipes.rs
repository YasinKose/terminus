//! What other programs write into a pipe, while they do, and the end of those
//! that start others.

use std::io::{ErrorKind, Read};
use std::process::{Child, Command};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::Mutex;

#[derive(Default)]
pub(crate) struct Heard {
    pub bytes: Mutex<Vec<u8>>,
    has_ended: AtomicBool,
}

impl Heard {
    /// Keeps the first `limit` bytes. The rest is read, too: a full pipe would
    /// stop the program.
    pub(crate) fn listen(mut pipe: impl Read + Send + 'static, limit: usize) -> Arc<Self> {
        let heard = Arc::new(Self::default());
        let hears = Arc::clone(&heard);
        std::thread::spawn(move || {
            let mut part = [0; 8 * 1024];
            loop {
                match pipe.read(&mut part) {
                    Ok(0) => break,
                    Ok(length) => {
                        let mut bytes = hears.bytes.lock();
                        let room = limit.saturating_sub(bytes.len());
                        bytes.extend_from_slice(&part[..length.min(room)]);
                    }
                    Err(error) if error.kind() == ErrorKind::Interrupted => {}
                    Err(_) => break,
                }
            }
            hears.has_ended.store(true, Ordering::SeqCst);
        });
        heard
    }

    /// Whether nothing can come any more.
    pub(crate) fn ended(&self) -> bool {
        self.has_ended.load(Ordering::SeqCst)
    }

    pub(crate) fn wait(&self, until: Instant) {
        while !self.ended() && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}

/// So that a [`ChildGroup`] can end all of it, and without a window.
pub(crate) fn in_own_group(command: &mut Command) {
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(command, 0);
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;
        std::os::windows::process::CommandExt::creation_flags(command, CREATE_NO_WINDOW);
    }
}

/// A program that was started [`in_own_group`], with what it starts itself.
pub(crate) struct ChildGroup {
    pub child: Child,
    #[cfg(windows)]
    job: Option<crate::platform::Job>,
}

impl ChildGroup {
    pub(crate) fn new(child: Child) -> Self {
        Self {
            #[cfg(windows)]
            job: crate::platform::Job::of(&child),
            child,
        }
    }

    /// Also what it started: it can be a script that runs the real program.
    pub(crate) fn end_all(&mut self) {
        #[cfg(unix)]
        if let Ok(group) = i32::try_from(self.child.id()) {
            // SAFETY: kill() only takes numbers; the process was started as the
            // first one of a group with its number.
            unsafe { libc::kill(-group, libc::SIGKILL) };
        }
        #[cfg(windows)]
        if let Some(job) = &self.job {
            job.end_all();
        }
        // It can have ended by itself.
        let _ = self.child.kill();
    }
}

/// For what is still in the pipe when a program has ended.
#[cfg(any(windows, test))]
const LAST_WORDS: Duration = Duration::from_millis(500);
#[cfg(any(windows, test))]
const MAX_SAID_BYTES: usize = 1024 * 1024;

/// What a short command says within `patience`, or until `is_enough`. It is
/// ended then: it can wait for something that it started, or never end.
#[cfg(any(windows, test))]
pub(crate) fn said_by(
    mut command: Command,
    patience: Duration,
    is_enough: impl Fn(&str) -> bool,
) -> String {
    use std::process::Stdio;

    let deadline = Instant::now() + patience;
    let child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn();
    let Ok(mut child) = child else {
        return String::new();
    };
    let heard = child
        .stdout
        .take()
        .map(|pipe| Heard::listen(pipe, MAX_SAID_BYTES))
        .unwrap_or_default();
    let said = || String::from_utf8_lossy(&heard.bytes.lock()).into_owned();
    let has_ended = loop {
        if is_enough(&said()) {
            break false;
        }
        if !matches!(child.try_wait(), Ok(None)) {
            break true;
        }
        if Instant::now() >= deadline {
            break false;
        }
        std::thread::sleep(Duration::from_millis(10));
    };
    if has_ended {
        heard.wait(Instant::now() + LAST_WORDS);
    } else {
        // It can have ended by itself just now.
        let _ = child.kill();
        let _ = child.wait();
    }
    said()
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn said(script: &str, patience: Duration) -> (String, Duration) {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", script]);
        let started = Instant::now();
        let said = said_by(command, patience, |said| said.contains("enough"));
        (said, started.elapsed())
    }

    const LONG: Duration = Duration::from_secs(20);
    const SOON: Duration = Duration::from_secs(4);

    #[test]
    fn ends_a_program_with_all_that_it_started() {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", "sleep 60 & echo one; wait"]);
        command.stdout(std::process::Stdio::piped());
        in_own_group(&mut command);
        let mut child = command.spawn().unwrap();
        let heard = Heard::listen(child.stdout.take().unwrap(), 64);
        let mut group = ChildGroup::new(child);
        let started = Instant::now();
        while heard.bytes.lock().is_empty() {
            assert!(started.elapsed() < LONG);
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(!heard.ended());
        group.end_all();
        assert!(!group.child.wait().unwrap().success());
        // Both had the pipe.
        heard.wait(Instant::now() + LONG);
        assert!(heard.ended());
        assert_eq!(*heard.bytes.lock(), b"one\n");
    }

    #[test]
    fn hears_a_program_to_its_end() {
        let (said, _) = said("echo one; sleep 0.2; echo two", LONG);
        assert_eq!(said, "one\ntwo\n");
    }

    #[test]
    fn keeps_what_was_said_before_it_took_too_long() {
        let (said, took) = said("echo one; exec sleep 9", Duration::from_millis(500));
        assert_eq!(said, "one\n");
        assert!(took < SOON, "{took:?}");
    }

    #[test]
    fn does_not_wait_for_what_the_program_leaves_behind() {
        let (said, took) = said("echo one; sleep 9 & echo two", LONG);
        assert_eq!(said, "one\ntwo\n");
        assert!(took < SOON, "{took:?}");
    }

    #[test]
    fn does_not_wait_forever_for_one_that_says_nothing_more() {
        let quiet = "echo one; exec sleep 9 >/dev/null";
        let (said, took) = said(quiet, Duration::from_millis(500));
        assert_eq!(said, "one\n");
        assert!(took < SOON, "{took:?}");
    }

    #[test]
    fn ends_it_when_it_has_said_enough() {
        let (said, took) = said("echo enough; exec sleep 9", LONG);
        assert_eq!(said, "enough\n");
        assert!(took < SOON, "{took:?}");
    }
}
