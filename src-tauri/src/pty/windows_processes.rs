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
    let since_1601 = Duration::from_micros(ticks / 10);
    is_known
        .then(|| since_1601.checked_sub(TO_1970))
        .flatten()
        .map(|since| UNIX_EPOCH + since)
}

pub(crate) fn parent_process(process_id: i32) -> Option<i32> {
    recent_processes()?.parent_of(process_id, process_started_at)
}

/// At most [`TABLE_AGE`] old, for all terminals together.
pub(crate) fn recent_processes() -> Option<Arc<ProcessTable>> {
    static LAST: Mutex<Option<Arc<ProcessTable>>> = Mutex::new(None);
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
    use crate::pty::descends_from;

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

    fn start_below(shell: &mut std::process::Child) -> i32 {
        use std::io::Write;
        shell.stdin.take().unwrap().write_all(b"\r\n").unwrap();
        let shell = shell.id() as i32;
        let started = Instant::now();
        loop {
            let table = all_processes().unwrap();
            let found = table
                .processes
                .iter()
                .find(|process| process.parent == shell && process.name != "conhost.exe");
            if let Some(process) = found {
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
        job.end_all();
        shell.wait().unwrap();
        let started = Instant::now();
        while process_name(below).is_some() {
            assert!(started.elapsed() < Duration::from_secs(10));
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
