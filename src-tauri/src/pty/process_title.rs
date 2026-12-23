use std::path::Path;
use std::time::SystemTime;
#[cfg(any(target_os = "macos", target_os = "linux"))]
use std::time::{Duration, UNIX_EPOCH};

pub fn recognized_process_title(process_name: &str) -> Option<&'static str> {
    let executable = Path::new(process_name)
        .file_name()
        .and_then(|name| name.to_str())?;
    let normalized = executable
        .strip_suffix(".exe")
        .unwrap_or(executable)
        .to_ascii_lowercase();

    match normalized.as_str() {
        "codex" => Some("Codex"),
        "claude" => Some("Claude Code"),
        "opencode" => Some("OpenCode"),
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

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
pub(crate) fn process_name(_process_id: i32) -> Option<String> {
    None
}

#[cfg(target_os = "macos")]
pub(crate) fn process_started_at(process_id: i32) -> Option<SystemTime> {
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
    (written == size).then(|| UNIX_EPOCH + Duration::from_secs(info.pbi_start_tvsec))
}

#[cfg(target_os = "linux")]
pub(crate) fn process_started_at(process_id: i32) -> Option<SystemTime> {
    let stat = std::fs::read_to_string(format!("/proc/{process_id}/stat")).ok()?;
    // The name stands in parentheses and may hold spaces; field 22 counts from
    // the first one.
    let (_, fields) = stat.rsplit_once(')')?;
    let ticks: u64 = fields.split_whitespace().nth(19)?.parse().ok()?;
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

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
pub(crate) fn process_started_at(_process_id: i32) -> Option<SystemTime> {
    None
}
