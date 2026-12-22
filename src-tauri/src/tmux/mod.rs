use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Serialize;

use crate::pty::LoginEnvironment;
use crate::AppError;

const SESSION_NAME_RE: &str = r"^[A-Za-z0-9._:-]+$";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TmuxDetect {
    pub available: bool,
    pub path: Option<String>,
    pub version: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TmuxSession {
    pub name: String,
    pub windows: u32,
    pub attached: u32,
}

pub fn validate_session_name(name: &str) -> Result<(), AppError> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(AppError::tmux_op_failed("tmux session name is empty"));
    }
    if trimmed.len() > 128 {
        return Err(AppError::tmux_op_failed(
            "tmux session name is too long (max 128)",
        ));
    }
    let ok = trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '-'));
    if !ok {
        return Err(AppError::tmux_op_failed(format!(
            "invalid tmux session name: {trimmed} (allowed: A-Za-z0-9._:-)"
        )));
    }
    let _ = SESSION_NAME_RE;
    Ok(())
}

pub fn which_tmux(login_env: &LoginEnvironment) -> Result<PathBuf, AppError> {
    let process_tmux_bin = std::env::var("TMUX_BIN").ok();
    if let Some(explicit) = tmux_bin_override(process_tmux_bin.as_deref(), login_env) {
        let p = PathBuf::from(explicit);
        if p.is_file() {
            return Ok(p);
        }
    }

    let process_path = std::env::var("PATH").ok();
    let dirs = tmux_search_dirs(process_path.as_deref(), login_env.get("PATH"));
    if let Some(found) = find_in_dirs(&dirs, "tmux") {
        return Ok(found);
    }

    let searched = dirs
        .iter()
        .map(|d| d.to_string_lossy().to_string())
        .collect::<Vec<_>>()
        .join(", ");
    Err(AppError::tmux_unavailable(format!(
        "tmux not found (install tmux or set TMUX_BIN); searched: {searched}"
    )))
}

/// `TMUX_BIN` as seen by the app process, falling back to the login shell
/// environment so a `TMUX_BIN` exported from a shell rc file still applies when
/// the app is launched from Finder/Dock (which does not source shell rc files).
fn tmux_bin_override(process_value: Option<&str>, login_env: &LoginEnvironment) -> Option<String> {
    process_value
        .and_then(non_empty)
        .or_else(|| login_env.get("TMUX_BIN").and_then(non_empty))
}

fn non_empty(value: &str) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

/// Directories searched for the tmux binary, in priority order.
///
/// GUI launches on macOS inherit a minimal `PATH` from launchd
/// (`/usr/bin:/bin:/usr/sbin:/sbin`), which excludes package-manager prefixes
/// such as Homebrew's. So the login shell `PATH` and the well-known install
/// prefixes are searched in addition to the process `PATH`.
fn tmux_search_dirs(process_path: Option<&str>, login_path: Option<&str>) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    for source in [process_path, login_path].into_iter().flatten() {
        for dir in std::env::split_paths(source) {
            push_unique(&mut dirs, dir);
        }
    }
    for dir in known_tmux_dirs() {
        push_unique(&mut dirs, PathBuf::from(dir));
    }
    dirs
}

fn push_unique(dirs: &mut Vec<PathBuf>, dir: PathBuf) {
    if !dir.as_os_str().is_empty() && !dirs.contains(&dir) {
        dirs.push(dir);
    }
}

fn known_tmux_dirs() -> &'static [&'static str] {
    #[cfg(windows)]
    {
        &[]
    }
    #[cfg(target_os = "macos")]
    {
        &[
            "/opt/homebrew/bin", // Homebrew on Apple Silicon
            "/usr/local/bin",    // Homebrew on Intel, manual installs
            "/opt/local/bin",    // MacPorts
            "/usr/bin",
        ]
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    {
        &[
            "/usr/local/bin",
            "/home/linuxbrew/.linuxbrew/bin",
            "/snap/bin",
            "/usr/bin",
            "/bin",
        ]
    }
}

fn find_in_dirs(dirs: &[PathBuf], name: &str) -> Option<PathBuf> {
    for dir in dirs {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
        #[cfg(windows)]
        {
            let with_exe = dir.join(format!("{name}.exe"));
            if with_exe.is_file() {
                return Some(with_exe);
            }
        }
    }
    None
}

pub fn detect(login_env: &LoginEnvironment) -> TmuxDetect {
    match which_tmux(login_env) {
        Ok(path) => {
            let version = Command::new(&path).arg("-V").output().ok().and_then(|out| {
                if !out.status.success() {
                    return None;
                }
                let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if s.is_empty() {
                    None
                } else {
                    Some(s)
                }
            });
            TmuxDetect {
                available: true,
                path: Some(path.to_string_lossy().to_string()),
                version,
            }
        }
        Err(_) => TmuxDetect {
            available: false,
            path: None,
            version: None,
        },
    }
}

pub fn list_sessions(login_env: &LoginEnvironment) -> Result<Vec<TmuxSession>, AppError> {
    let tmux = which_tmux(login_env)?;
    let output = Command::new(&tmux)
        .args([
            "list-sessions",
            "-F",
            "#{session_name}|#{session_windows}|#{session_attached}",
        ])
        .output()
        .map_err(|e| AppError::tmux_op_failed(format!("failed to run tmux: {e}")))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        if stderr.contains("no server running")
            || stderr.contains("error connecting")
            || stderr.contains("No such file")
            || output.status.code() == Some(1)
        {
            let stdout = String::from_utf8_lossy(&output.stdout);
            if stdout.trim().is_empty() {
                return Ok(Vec::new());
            }
        }
        return Err(AppError::tmux_op_failed(if stderr.is_empty() {
            "tmux list-sessions failed".into()
        } else {
            stderr
        }));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    Ok(parse_list_sessions_output(&stdout))
}

pub fn parse_list_sessions_output(stdout: &str) -> Vec<TmuxSession> {
    stdout
        .lines()
        .filter_map(|line| {
            let line = line.trim();
            if line.is_empty() {
                return None;
            }
            let mut parts = line.splitn(3, '|');
            let name = parts.next()?.trim();
            if name.is_empty() || validate_session_name(name).is_err() {
                return None;
            }
            let windows = parts
                .next()
                .and_then(|s| s.trim().parse::<u32>().ok())
                .unwrap_or(0);
            let attached = parts
                .next()
                .and_then(|s| s.trim().parse::<u32>().ok())
                .unwrap_or(0);
            Some(TmuxSession {
                name: name.to_string(),
                windows,
                attached,
            })
        })
        .collect()
}

pub fn attach_args(
    session_name: &str,
    login_env: &LoginEnvironment,
) -> Result<(PathBuf, Vec<String>), AppError> {
    let args = attach_command_args(session_name)?;
    let tmux = which_tmux(login_env)?;
    Ok((tmux, args))
}

fn attach_command_args(session_name: &str) -> Result<Vec<String>, AppError> {
    validate_session_name(session_name)?;
    Ok(vec![
        "attach".into(),
        "-t".into(),
        session_name.trim().to_string(),
    ])
}

pub fn tmux_profile(
    session_name: &str,
    project_root: &Path,
    login_env: &LoginEnvironment,
) -> Result<crate::persistence::ProfileRecord, AppError> {
    let (executable, args) = attach_args(session_name, login_env)?;
    let args_json = serde_json::to_string(&args)
        .map_err(|e| AppError::tmux_op_failed(format!("serialize args: {e}")))?;
    Ok(crate::persistence::ProfileRecord {
        id: format!("tmux:{}", session_name.trim()),
        name: format!("tmux:{}", session_name.trim()),
        executable: Some(executable.to_string_lossy().to_string()),
        args_json,
        env_json: "{}".into(),
        cwd_override: Some(project_root.to_string_lossy().to_string()),
        is_default: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_session_names() {
        assert!(validate_session_name("main").is_ok());
        assert!(validate_session_name("dev-1").is_ok());
        assert!(validate_session_name("proj:0").is_ok());
        assert!(validate_session_name("a.b_c").is_ok());
        assert!(validate_session_name("").is_err());
        assert!(validate_session_name("bad name").is_err());
        assert!(validate_session_name("x;rm").is_err());
        assert!(validate_session_name("$(id)").is_err());
    }

    #[test]
    fn parses_list_sessions() {
        let rows = parse_list_sessions_output("main|2|1\ndev|1|0\nbad name|1|0\n\nwork:1|3|2\n");
        assert_eq!(rows.len(), 3);
        assert_eq!(
            rows[0],
            TmuxSession {
                name: "main".into(),
                windows: 2,
                attached: 1,
            }
        );
        assert_eq!(rows[1].name, "dev");
        assert_eq!(rows[2].name, "work:1");
        assert_eq!(rows[2].windows, 3);
    }

    #[test]
    fn attach_args_are_fixed() {
        let args = attach_command_args("main").expect("attach");
        assert_eq!(args, vec!["attach", "-t", "main"]);
    }

    #[cfg(not(windows))]
    #[test]
    fn search_dirs_prefer_process_path_then_login_path() {
        let dirs = tmux_search_dirs(Some("/usr/bin:/bin"), Some("/opt/homebrew/bin:/usr/bin"));
        assert_eq!(dirs[0], PathBuf::from("/usr/bin"));
        assert_eq!(dirs[1], PathBuf::from("/bin"));
        assert!(dirs.contains(&PathBuf::from("/opt/homebrew/bin")));
    }

    #[cfg(not(windows))]
    #[test]
    fn search_dirs_are_deduplicated() {
        let dirs = tmux_search_dirs(Some("/usr/bin:/bin"), Some("/usr/bin:/bin"));
        let usr_bin = dirs
            .iter()
            .filter(|d| *d == &PathBuf::from("/usr/bin"))
            .count();
        assert_eq!(usr_bin, 1);
    }

    #[cfg(not(windows))]
    #[test]
    fn search_dirs_fall_back_to_known_locations_under_minimal_path() {
        // macOS GUI apps inherit `/usr/bin:/bin:/usr/sbin:/sbin` from launchd.
        let dirs = tmux_search_dirs(Some("/usr/bin:/bin:/usr/sbin:/sbin"), None);
        for known in known_tmux_dirs() {
            assert!(dirs.contains(&PathBuf::from(known)), "missing {known}");
        }
    }

    /// Regression: a macOS GUI launch sees only `/usr/bin:/bin:/usr/sbin:/sbin`,
    /// so a Homebrew tmux must still be discovered.
    #[cfg(not(windows))]
    #[test]
    fn finds_tmux_under_minimal_path_when_installed_in_a_known_prefix() {
        let installed = known_tmux_dirs()
            .iter()
            .any(|d| Path::new(d).join("tmux").is_file());
        if !installed {
            return; // tmux genuinely absent from every known prefix.
        }
        let dirs = tmux_search_dirs(Some("/usr/bin:/bin:/usr/sbin:/sbin"), None);
        assert!(find_in_dirs(&dirs, "tmux").is_some());
    }

    /// End-to-end discovery with an empty login environment: run this test
    /// binary under `env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin` to reproduce the
    /// exact environment a Finder/Dock launch gets.
    #[cfg(not(windows))]
    #[test]
    fn which_tmux_discovers_tmux_without_relying_on_login_env() {
        let installed = known_tmux_dirs()
            .iter()
            .any(|d| Path::new(d).join("tmux").is_file());
        if !installed {
            return;
        }
        assert!(which_tmux(&login_env_with([])).is_ok());
    }

    #[cfg(not(windows))]
    #[test]
    fn search_dirs_survive_missing_path_vars() {
        let dirs = tmux_search_dirs(None, None);
        assert!(!dirs.is_empty());
    }

    #[test]
    fn tmux_bin_override_prefers_process_env_over_login_env() {
        let login = login_env_with([("TMUX_BIN", "/login/tmux")]);
        assert_eq!(
            tmux_bin_override(Some("/process/tmux"), &login).as_deref(),
            Some("/process/tmux")
        );
        assert_eq!(
            tmux_bin_override(None, &login).as_deref(),
            Some("/login/tmux")
        );
        assert_eq!(
            tmux_bin_override(Some("   "), &login).as_deref(),
            Some("/login/tmux")
        );
        assert_eq!(tmux_bin_override(None, &login_env_with([])), None);
    }

    fn login_env_with<const N: usize>(pairs: [(&str, &str); N]) -> LoginEnvironment {
        LoginEnvironment::from_map(
            pairs
                .into_iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect(),
        )
    }
}
