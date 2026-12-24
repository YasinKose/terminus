//! Asks Windows about processes.

use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use parking_lot::Mutex;
use windows_sys::Win32::Foundation::{
    ERROR_INVALID_PARAMETER, ERROR_NO_MORE_FILES, FILETIME, INVALID_HANDLE_VALUE,
};
use windows_sys::Win32::System::Diagnostics::ToolHelp::{
    CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
};
use windows_sys::Win32::System::Threading::{
    GetExitCodeProcess, GetProcessTimes, OpenProcess, QueryFullProcessImageNameW,
    PROCESS_QUERY_LIMITED_INFORMATION,
};

use super::process_table::{Process, ProcessTable};

/// What GetExitCodeProcess gives while a process runs.
const STILL_ACTIVE: u32 = 259;
/// Between 1601, where Windows begins to count, and 1970.
const TO_1970: Duration = Duration::from_secs(11_644_473_600);
/// A table of all processes takes some milliseconds, and every terminal asks.
const TABLE_AGE: Duration = Duration::from_secs(1);

/// Processes that have ended can still be opened while somebody else has them.
fn open(process_id: i32) -> std::io::Result<OwnedHandle> {
    let gone = || std::io::Error::from_raw_os_error(ERROR_INVALID_PARAMETER as i32);
    let id = u32::try_from(process_id).map_err(|_| gone())?;
    // SAFETY: only takes numbers; the handle is checked below.
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, id) };
    if handle.is_null() {
        return Err(std::io::Error::last_os_error());
    }
    // SAFETY: a new handle that belongs to nobody else.
    let handle = unsafe { OwnedHandle::from_raw_handle(handle) };
    let mut code = 0;
    // SAFETY: the handle is open and `code` is a place for one number.
    let known = unsafe { GetExitCodeProcess(handle.as_raw_handle(), &mut code) } != 0;
    if known && code != STILL_ACTIVE {
        return Err(gone());
    }
    Ok(handle)
}

/// The name of its program file.
pub(crate) fn process_name(process_id: i32) -> Option<String> {
    let handle = open(process_id).ok()?;
    let mut buffer = [0u16; 1024];
    let mut length = buffer.len() as u32;
    // SAFETY: at most `length` units are written into the buffer, and the
    // length of what was written into `length`.
    let is_known = unsafe {
        QueryFullProcessImageNameW(handle.as_raw_handle(), 0, buffer.as_mut_ptr(), &mut length)
    } != 0;
    let path = String::from_utf16_lossy(buffer.get(..length as usize)?);
    let name = path.rsplit('\\').next()?;
    (is_known && !name.is_empty()).then(|| name.to_owned())
}

/// It runs, but may not be looked at.
pub(crate) fn hides_its_name(process_id: i32) -> bool {
    match open(process_id) {
        Ok(_) => process_name(process_id).is_none(),
        Err(error) => error.raw_os_error() != Some(ERROR_INVALID_PARAMETER as i32),
    }
}

pub(crate) fn process_started_at(process_id: i32) -> Option<SystemTime> {
    let handle = open(process_id).ok()?;
    let none = FILETIME::default();
    let (mut started, mut ended, mut kernel, mut user) = (none, none, none, none);
    // SAFETY: the handle is open, and each of the others is a place for a time.
    let is_known = unsafe {
        GetProcessTimes(
            handle.as_raw_handle(),
            &mut started,
            &mut ended,
            &mut kernel,
            &mut user,
        )
    } != 0;
    let ticks = (u64::from(started.dwHighDateTime) << 32) | u64::from(started.dwLowDateTime);
    is_known.then(|| time_of(ticks)).flatten()
}

/// Windows counts in steps of 100 nanoseconds.
pub(crate) fn time_of(ticks: u64) -> Option<SystemTime> {
    let since = Duration::from_micros(ticks / 10).checked_sub(TO_1970)?;
    UNIX_EPOCH.checked_add(since)
}

pub(crate) fn parent_process(process_id: i32) -> Option<i32> {
    recent_processes()?.parent_of(process_id, process_started_at)
}

static LAST: Mutex<Option<Arc<ProcessTable>>> = Mutex::new(None);

/// At most [`TABLE_AGE`] old, for all terminals together.
pub(crate) fn recent_processes() -> Option<Arc<ProcessTable>> {
    // Held while it is taken: the others want the same one.
    let mut last = LAST.lock();
    if let Some(table) = last
        .as_ref()
        .filter(|table| table.taken.elapsed() < TABLE_AGE)
    {
        return Some(Arc::clone(table));
    }
    let table = Arc::new(all_processes()?);
    *last = Some(Arc::clone(&table));
    Some(table)
}

/// For those that must know the newest ones, too.
pub(crate) fn forget_processes() {
    *LAST.lock() = None;
}

/// All that run now, or None when Windows does not tell.
pub(crate) fn all_processes() -> Option<ProcessTable> {
    let taken = Instant::now();
    // SAFETY: only takes numbers; the handle is checked below.
    let handle = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if handle == INVALID_HANDLE_VALUE {
        return None;
    }
    // SAFETY: a new handle that belongs to nobody else.
    let handle = unsafe { OwnedHandle::from_raw_handle(handle) };
    let mut entry = PROCESSENTRY32W {
        dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
        ..PROCESSENTRY32W::default()
    };
    let mut processes = Vec::new();
    // SAFETY: here and below, `entry` says how large it is, and the handle is
    // open.
    let mut is_there = unsafe { Process32FirstW(handle.as_raw_handle(), &mut entry) } != 0;
    while is_there {
        let name = &entry.szExeFile;
        let end = name.iter().position(|unit| *unit == 0);
        if let (Ok(id), Ok(parent)) = (
            i32::try_from(entry.th32ProcessID),
            i32::try_from(entry.th32ParentProcessID),
        ) {
            processes.push(Process {
                id,
                parent,
                name: String::from_utf16_lossy(&name[..end.unwrap_or(name.len())]),
            });
        }
        // SAFETY: as above.
        is_there = unsafe { Process32NextW(handle.as_raw_handle(), &mut entry) } != 0;
    }
    // A part of them would make a shell with a program look idle.
    let is_all = std::io::Error::last_os_error().raw_os_error() == Some(ERROR_NO_MORE_FILES as i32);
    (is_all && !processes.is_empty()).then_some(ProcessTable { taken, processes })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pty::{began_at, descends_from};

    /// A shell that starts a program once it is told to.
    fn family() -> std::process::Child {
        std::process::Command::new("cmd.exe")
            .args(["/d", "/c", "pause >nul & ping -n 30 127.0.0.1 >nul"])
            .stdin(std::process::Stdio::piped())
            .spawn()
            .unwrap()
    }

    #[test]
    fn knows_itself() {
        let own = std::process::id() as i32;
        let exe = std::env::current_exe().unwrap();
        let name = exe.file_name().unwrap().to_string_lossy().into_owned();
        assert_eq!(process_name(own), Some(name));
        assert!(!hides_its_name(own));
        let started = process_started_at(own).unwrap();
        let age = SystemTime::now().duration_since(started).unwrap();
        assert!(age < Duration::from_secs(3600), "{age:?}");
    }

    #[test]
    fn reads_the_time_that_claude_notes() {
        // Claude Code 2.1.358 noted these two about itself.
        let started = time_of(134_425_653_237_505_528).unwrap();
        let ready = UNIX_EPOCH + Duration::from_millis(1_798_091_724_714);
        let between = ready.duration_since(started).unwrap();
        assert!(between < Duration::from_secs(2), "{between:?}");
        assert_eq!(time_of(0), None);

        let own = std::process::id() as i32;
        let since = |time: SystemTime| time.duration_since(UNIX_EPOCH).unwrap() + TO_1970;
        let ticks = since(process_started_at(own).unwrap()).as_micros() * 10;
        assert!(began_at(own, &ticks.to_string()));
        assert!(!began_at(own, &(ticks + 100_000).to_string()));
        // Older versions counted from the year 1, in local time.
        assert!(!began_at(own, "639023349237505528"));
    }

    fn start_below(shell: &mut std::process::Child) -> i32 {
        use std::io::Write;
        shell.stdin.take().unwrap().write_all(b"\r\n").unwrap();
        let shell = shell.id() as i32;
        let started = Instant::now();
        loop {
            let table = all_processes().unwrap();
            // Others can still name an old process that had the same number.
            if let Some(process) = table.started_by(shell, &process_started_at).next() {
                return process.id;
            }
            assert!(started.elapsed() < Duration::from_secs(20));
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn ends_all_that_a_program_started() {
        let mut shell = family();
        let job = crate::platform::Job::of(&shell).unwrap();
        let below = start_below(&mut shell);
        let began = process_started_at(below);
        assert!(began.is_some());
        job.end_all();
        shell.wait().unwrap();
        let started = Instant::now();
        // Its number can belong to another one right after.
        while process_started_at(below) == began {
            let name = process_name(below);
            assert!(started.elapsed() < Duration::from_secs(10), "{name:?} runs");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    #[test]
    fn knows_who_started_whom_and_who_is_gone() {
        let own = std::process::id() as i32;
        let mut shell = family();
        let shell_id = shell.id() as i32;
        let below = start_below(&mut shell);
        // A table from before may still be in use.
        std::thread::sleep(TABLE_AGE);
        assert!(descends_from(below, own));
        assert!(!descends_from(own, shell_id));
        assert!(all_processes()
            .unwrap()
            .runs_anything(shell_id, process_started_at));

        shell.kill().unwrap();
        shell.wait().unwrap();
        // `shell` still has it open.
        assert_eq!(process_name(shell_id), None);
        assert!(!hides_its_name(shell_id));
        assert_eq!(process_started_at(shell_id), None);
        let _ = std::process::Command::new("taskkill")
            .args(["/f", "/pid", &below.to_string()])
            .output();
    }
}
