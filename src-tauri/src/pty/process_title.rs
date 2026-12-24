use std::path::Path;
use std::time::SystemTime;
#[cfg(any(target_os = "macos", target_os = "linux"))]
use std::time::{Duration, UNIX_EPOCH};

pub fn recognized_process_title(process_name: &str) -> Option<&'static str> {
    let executable = Path::new(process_name)
        .file_name()
        .and_then(|name| name.to_str())?;
    let normalized = executable.to_ascii_lowercase();

    match normalized.strip_suffix(".exe").unwrap_or(&normalized) {
        "codex" => Some("Codex"),
        "claude" => Some("Claude Code"),
        "opencode" => Some("OpenCode"),
        // An update on Windows renames the program that runs.
        name if name.starts_with("claude.exe.old.") => Some("Claude Code"),
        _ => None,
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn process_name(process_id: i32) -> Option<String> {
    let mut buffer = [0u8; 1024];
    // SAFETY: proc_name writes at most buffer.len() bytes to the valid buffer
    // for the process ID returned by tcgetpgrp.
    let length =
        unsafe { libc::proc_name(process_id, buffer.as_mut_ptr().cast(), buffer.len() as u32) };
    if length <= 0 {
        return None;
    }
    std::str::from_utf8(&buffer[..length as usize])
        .ok()
        .map(str::to_owned)
}

#[cfg(target_os = "linux")]
pub(crate) fn process_name(process_id: i32) -> Option<String> {
    std::fs::read_to_string(format!("/proc/{process_id}/comm"))
        .ok()
        .map(|name| name.trim().to_owned())
        .filter(|name| !name.is_empty())
}

#[cfg(windows)]
use super::windows_processes::parent_process;
#[cfg(windows)]
pub(crate) use super::windows_processes::{hides_its_name, process_name, process_started_at};

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
pub(crate) fn process_name(_process_id: i32) -> Option<String> {
    None
}

/// A process that runs but may not be looked at; its name is never missing for
/// another reason elsewhere.
#[cfg(not(windows))]
pub(crate) fn hides_its_name(_process_id: i32) -> bool {
    false
}

#[cfg(target_os = "macos")]
fn process_info(process_id: i32) -> Option<libc::proc_bsdinfo> {
    // SAFETY: proc_bsdinfo is plain data for which all zeroes is valid.
    let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as libc::c_int;
    // SAFETY: the kernel writes at most `size` bytes into the struct above.
    let written = unsafe {
        libc::proc_pidinfo(
            process_id,
            libc::PROC_PIDTBSDINFO,
            0,
            std::ptr::addr_of_mut!(info).cast(),
            size,
        )
    };
    (written == size).then_some(info)
}

/// When a process began, to the second.
#[cfg(target_os = "macos")]
pub(crate) fn process_started_at(process_id: i32) -> Option<SystemTime> {
    process_info(process_id).map(|info| UNIX_EPOCH + Duration::from_secs(info.pbi_start_tvsec))
}

#[cfg(target_os = "macos")]
fn parent_process(process_id: i32) -> Option<i32> {
    i32::try_from(process_info(process_id)?.pbi_ppid).ok()
}

/// A field of `/proc/<id>/stat`, counted from 1 as in its manual page.
#[cfg(target_os = "linux")]
fn stat_field(process_id: i32, field: usize) -> Option<u64> {
    let stat = std::fs::read_to_string(format!("/proc/{process_id}/stat")).ok()?;
    // The second field, the name, stands in parentheses and may hold spaces.
    let (_, fields) = stat.rsplit_once(')')?;
    fields.split_whitespace().nth(field - 3)?.parse().ok()
}

#[cfg(target_os = "linux")]
fn parent_process(process_id: i32) -> Option<i32> {
    i32::try_from(stat_field(process_id, 4)?).ok()
}

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
fn parent_process(_process_id: i32) -> Option<i32> {
    None
}

/// Whether a process began at `start`, to the second. It is written in UTC as
/// `ps -o lstart` prints it, on Linux as in the stat file of the process, or on
/// Windows as it counts time.
pub(crate) fn began_at(process_id: i32, start: &str) -> bool {
    #[cfg(target_os = "linux")]
    if let Ok(ticks) = start.parse::<u64>() {
        return stat_field(process_id, 22) == Some(ticks);
    }
    let Some(started) = process_started_at(process_id) else {
        return false;
    };
    #[cfg(windows)]
    if let Ok(ticks) = start.parse::<u64>() {
        // The last digits do not fit into a number of JavaScript.
        let lost = std::time::Duration::from_micros(10);
        return super::windows_processes::time_of(ticks)
            .is_some_and(|noted| noted < started + lost && started < noted + lost);
    }
    let seconds = started
        .duration_since(SystemTime::UNIX_EPOCH)
        .map_or(0, |since| since.as_secs());
    parse_start(start) == Some(seconds)
}

/// `Tue Dec 22 06:00:08 2026` in seconds since 1970.
fn parse_start(text: &str) -> Option<u64> {
    const MONTHS: [&str; 12] = [
        "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec", "Jan", "Feb",
    ];
    let [_, month, day, time, year] = text.split_whitespace().collect::<Vec<_>>()[..] else {
        return None;
    };
    let [hours, minutes, seconds] = time.split(':').collect::<Vec<_>>()[..] else {
        return None;
    };
    let number = |text: &str| text.parse::<u64>().ok();
    let month = MONTHS.iter().position(|name| *name == month)? as u64;
    let year = number(year).filter(|year| (1970..=9999).contains(year))?;
    // Years that begin in March, so that a leap day is the last one.
    let year = if month >= 10 { year - 1 } else { year };
    let days = year * 365 + year / 4 - year / 100 + year / 400 + (month * 153 + 2) / 5;
    // This many lie between the first March and 1970.
    let days = (days + number(day)?).checked_sub(719_469)?;
    Some(((days * 24 + number(hours)?) * 60 + number(minutes)?) * 60 + number(seconds)?)
}

/// Whether `ancestor` started the process, or one that led to it.
pub(crate) fn descends_from(process_id: i32, ancestor: i32) -> bool {
    std::iter::successors(Some(process_id), |id| parent_process(*id))
        .take_while(|id| *id > 1)
        .take(64)
        .any(|id| id == ancestor)
}

#[cfg(target_os = "linux")]
pub(crate) fn process_started_at(process_id: i32) -> Option<SystemTime> {
    let ticks = stat_field(process_id, 22)?;
    let system = std::fs::read_to_string("/proc/stat").ok()?;
    let boot: u64 = system
        .lines()
        .find_map(|line| line.strip_prefix("btime "))?
        .trim()
        .parse()
        .ok()?;
    // SAFETY: sysconf only reads a constant of the system.
    let per_second = u64::try_from(unsafe { libc::sysconf(libc::_SC_CLK_TCK) }).ok()?;
    let seconds = boot + ticks.checked_div(per_second)?;
    Some(UNIX_EPOCH + Duration::from_secs(seconds))
}

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
pub(crate) fn process_started_at(_process_id: i32) -> Option<SystemTime> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_when_a_process_began() {
        for (text, seconds) in [
            ("Thu Jan  1 00:00:00 1970", 0),
            ("Tue Feb 29 23:59:59 2000", 951_868_799),
            ("Wed Mar 1 00:00:00 2000", 951_868_800),
            ("Tue Dec 22 06:00:08 2026", 1_797_919_208),
        ] {
            assert_eq!(parse_start(text), Some(seconds), "{text}");
        }
        for text in [
            "",
            "Tue Dec 22 2026",
            "Tue Foo 22 06:00:08 2026",
            "a b c d e",
        ] {
            assert_eq!(parse_start(text), None, "{text}");
        }
    }

    #[cfg(any(target_os = "macos", target_os = "linux"))]
    #[test]
    fn knows_which_processes_it_started() {
        use std::io::{BufRead, BufReader};
        let own = std::process::id() as i32;
        let mut child = std::process::Command::new("/bin/sh")
            .args(["-c", "sleep 5 & echo $!; wait"])
            .stdout(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let mut line = String::new();
        BufReader::new(child.stdout.take().unwrap())
            .read_line(&mut line)
            .unwrap();
        let grandchild: i32 = line.trim().parse().unwrap();
        assert!(descends_from(grandchild, own));
        assert!(!descends_from(own, child.id() as i32));
        assert!(!descends_from(1, own));
        // SAFETY: a number of a process that this test started.
        unsafe { libc::kill(grandchild, libc::SIGKILL) };
        child.wait().unwrap();
    }
}
