//! Asks a Claude in another terminal of Windows to quit, as Ctrl+C from outside
//! does there. Only a program in the same console can send that. Terminus starts
//! itself once more for it: whoever is in a console can be ended with it.

use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::os::windows::process::CommandExt;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use windows_sys::Win32::Foundation::WAIT_OBJECT_0;
use windows_sys::Win32::System::Console::{
    AttachConsole, FreeConsole, GenerateConsoleCtrlEvent, GetConsoleProcessList,
    SetConsoleCtrlHandler, CTRL_C_EVENT,
};
use windows_sys::Win32::System::Threading::{
    OpenProcess, WaitForSingleObject, DETACHED_PROCESS, PROCESS_QUERY_LIMITED_INFORMATION,
    PROCESS_SYNCHRONIZE,
};

use crate::pty::{descends_from, process_name, process_started_at};

/// The first argument of the Terminus that only does this.
const ROLE: &str = "--ask-claude-to-quit";
/// It ends with that Claude, or when the one that waits for it ends it.
const STAYS: Duration = Duration::from_secs(60);

/// While it is held, no other program gets its number.
struct Held(OwnedHandle);

impl Held {
    fn new(process_id: i32, started: SystemTime) -> Option<Self> {
        let id = u32::try_from(process_id).ok()?;
        let access = PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE;
        // SAFETY: only takes numbers; the handle is checked below.
        let handle = unsafe { OpenProcess(access, 0, id) };
        if handle.is_null() {
            return None;
        }
        // SAFETY: a new handle that belongs to nobody else.
        let held = Self(unsafe { OwnedHandle::from_raw_handle(handle) });
        (process_started_at(process_id) == Some(started)).then_some(held)
    }

    fn is_gone_within(&self, time: Duration) -> bool {
        // SAFETY: the handle is open and may be waited for.
        let ended = unsafe { WaitForSingleObject(self.0.as_raw_handle(), time.as_millis() as u32) };
        ended == WAIT_OBJECT_0
    }
}

/// False when it goes on. It is never forced.
pub(super) fn ask(process_id: i32, started: SystemTime, patience: Duration) -> bool {
    let Some(claude) = Held::new(process_id, started) else {
        return false;
    };
    let Ok(mut helper) = helper(process_id, started).and_then(|mut helper| helper.spawn()) else {
        return false;
    };
    let deadline = Instant::now() + patience;
    let is_gone = loop {
        if claude.is_gone_within(Duration::from_millis(50)) {
            break true;
        }
        let helps = matches!(helper.try_wait(), Ok(None));
        if !helps || Instant::now() >= deadline {
            break claude.is_gone_within(Duration::ZERO);
        }
    };
    // It can have ended by itself.
    let _ = helper.kill();
    let _ = helper.wait();
    is_gone
}

fn helper(process_id: i32, started: SystemTime) -> std::io::Result<Command> {
    let started = started.duration_since(UNIX_EPOCH).unwrap_or_default();
    let mut command = Command::new(std::env::current_exe()?);
    #[cfg(not(test))]
    command.arg(ROLE);
    #[cfg(test)]
    command.args(["--exact", "claude::quit::tests::helps", "--"]);
    command
        .arg(process_id.to_string())
        .arg(started.as_micros().to_string())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .creation_flags(DETACHED_PROCESS);
    Ok(command)
}

/// In the Terminus that was started for this: does it and gives its exit code.
/// None in any other.
pub fn quit_helper() -> Option<i32> {
    let mut args = std::env::args_os().skip(1);
    if args.next()? != ROLE {
        return None;
    }
    let numbers: Option<Vec<_>> = args.map(|arg| arg.into_string().ok()).collect();
    Some(i32::from(!help(&numbers.unwrap_or_default())))
}

fn help(numbers: &[String]) -> bool {
    let [process_id, started] = numbers else {
        return false;
    };
    let (Ok(process_id), Ok(started)) = (process_id.parse(), started.parse()) else {
        return false;
    };
    UNIX_EPOCH
        .checked_add(Duration::from_micros(started))
        .is_some_and(|started| send_ctrl_c(process_id, started))
}

fn send_ctrl_c(process_id: i32, started: SystemTime) -> bool {
    let Some(claude) = Held::new(process_id, started) else {
        return false;
    };
    // SAFETY: these only take numbers. This program has nothing else to do, so
    // nobody misses its own console, and it goes on when it gets Ctrl+C itself.
    let is_in = unsafe {
        FreeConsole();
        AttachConsole(process_id as u32) != 0 && SetConsoleCtrlHandler(None, 1) != 0
    };
    if !is_in || !is_alone(process_id) {
        return false;
    }
    // SAFETY: only takes numbers. 0 means all in this console. It cannot be sent
    // to one of them: with the number of one, Windows sends it to all later on.
    if unsafe { GenerateConsoleCtrlEvent(CTRL_C_EVENT, 0) } == 0 {
        return false;
    }
    // Before Windows 11 24H2, the ones after a program that has ended do not get it.
    claude.is_gone_within(STAYS)
}

/// These go on after a Ctrl+C.
const SHELLS: [&str; 8] = [
    "cmd",
    "powershell",
    "pwsh",
    "bash",
    "sh",
    "zsh",
    "fish",
    "nu",
];

/// Nothing is in this console but Claude, what it started, and the shells that
/// it was started from. Any other program would be ended, too, such as one that
/// the user runs there in the background or that started Claude for its own use.
fn is_alone(claude: i32) -> bool {
    let is_shell = |id: i32| {
        process_name(id).is_some_and(|name| {
            let name = name.to_ascii_lowercase();
            SHELLS.contains(&name.strip_suffix(".exe").unwrap_or(&name))
        })
    };
    let belongs = |id: i32| {
        id == claude || descends_from(id, claude) || (descends_from(claude, id) && is_shell(id))
    };
    let there = in_console();
    there.contains(&claude) && there.iter().all(|id| belongs(*id)) && in_console() == there
}

/// All others in the console of this program; none when Windows does not tell.
fn in_console() -> Vec<i32> {
    let mut ids = [0u32; 256];
    // SAFETY: at most as many numbers as `ids` has places are written into it.
    let count = unsafe { GetConsoleProcessList(ids.as_mut_ptr(), ids.len() as u32) } as usize;
    let own = std::process::id();
    let ids = ids.get(..count).unwrap_or_default().iter();
    ids.filter(|id| **id != own).map(|id| *id as i32).collect()
}

#[cfg(test)]
mod tests {
    /// Not a test by itself: `helper` starts it.
    #[test]
    fn helps() {
        let told = std::env::args().skip_while(|arg| arg != "--").skip(1);
        let numbers: Vec<_> = told.collect();
        if !numbers.is_empty() {
            super::help(&numbers);
        }
    }
}
