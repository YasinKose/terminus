use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};

use crate::persistence::ProfileRecord;
use crate::platform::{env_value, set_env_value, without_verbatim_prefix};
use crate::AppError;

#[derive(Debug, Clone)]
pub struct LoginEnvironment {
    vars: HashMap<String, String>,
}

impl LoginEnvironment {
    pub fn from_map(mut vars: HashMap<String, String>) -> Self {
        vars.retain(|key, _| !identifies_another_terminal(key));
        apply_term_defaults(&mut vars);
        Self { vars }
    }

    pub fn get(&self, key: &str) -> Option<&str> {
        env_value(&self.vars, key).map(String::as_str)
    }

    pub fn iter(&self) -> impl Iterator<Item = (&String, &String)> {
        self.vars.iter()
    }

    pub fn as_map(&self) -> &HashMap<String, String> {
        &self.vars
    }

    /// As a program would get it that starts now: with what was installed since
    /// Terminus has started. Only Windows says so without a new login.
    pub fn as_of_now(&self) -> Cow<'_, Self> {
        #[cfg(windows)]
        let paths = crate::platform::registered_paths();
        #[cfg(not(windows))]
        let paths = Vec::new();
        self.with_folders_of(&paths)
    }

    /// `paths` are such as PATH is. Their folders that it does not have yet come
    /// after its own, whose order decides which of two programs is meant.
    fn with_folders_of(&self, paths: &[String]) -> Cow<'_, Self> {
        // Somebody can have typed the same folder in another way.
        let name_of = |folder: &PathBuf| {
            let name = folder.to_string_lossy();
            let name = name.trim_end_matches(std::path::is_separator);
            if cfg!(windows) {
                name.to_lowercase()
            } else {
                name.to_owned()
            }
        };
        let path = self.get("PATH").unwrap_or_default();
        let mut known: HashSet<String> = std::env::split_paths(path)
            .map(|dir| name_of(&dir))
            .collect();
        let new: Vec<PathBuf> = paths
            .iter()
            .flat_map(std::env::split_paths)
            .filter(|dir| dir.is_absolute() && known.insert(name_of(dir)))
            .collect();
        let new = std::env::join_paths(new).ok();
        let Some(new) = new.and_then(|new| new.into_string().ok()) else {
            return Cow::Borrowed(self);
        };
        if new.is_empty() {
            return Cow::Borrowed(self);
        }
        let separator = if cfg!(windows) { ";" } else { ":" };
        let is_open = path.is_empty() || path.ends_with(separator);
        let between = if is_open { "" } else { separator };
        let path = format!("{path}{between}{new}");
        let mut now = self.clone();
        set_env_value(&mut now.vars, "PATH".to_owned(), path);
        Cow::Owned(now)
    }
}

#[derive(Debug, Clone)]
pub struct ResolvedProfile {
    pub executable: String,
    pub args: Vec<String>,
    pub env: HashMap<String, String>,
    pub cwd: PathBuf,
}

pub struct ResolveProfileInput<'a> {
    pub profile: &'a ProfileRecord,
    pub project_root: &'a Path,
    pub login_env: &'a LoginEnvironment,
    pub shell_override: Option<String>,
}

/// Whether a variable tells programs which terminal they run in. Terminus gets
/// these when it is started from another terminal; passed on, programs would use
/// that terminal's features, such as its notifications.
pub(crate) fn identifies_another_terminal(key: &str) -> bool {
    const NAMES: [&str; 10] = [
        "TERM_PROGRAM",
        "TERM_PROGRAM_VERSION",
        "TERM_SESSION_ID",
        "TERM_FEATURES",
        "LC_TERMINAL",
        "LC_TERMINAL_VERSION",
        "VTE_VERSION",
        "WT_SESSION",
        "TMUX",
        "TMUX_PANE",
    ];
    const PREFIXES: [&str; 5] = ["ITERM_", "KITTY_", "GHOSTTY_", "WEZTERM_", "ALACRITTY_"];
    NAMES.contains(&key) || PREFIXES.iter().any(|prefix| key.starts_with(prefix))
}

pub fn capture_login_environment() -> LoginEnvironment {
    LoginEnvironment::from_map(crate::platform::capture_login_environment_raw())
}

pub fn resolve_profile(input: ResolveProfileInput<'_>) -> Result<ResolvedProfile, AppError> {
    let executable = resolve_executable(
        input.profile,
        input.login_env,
        input.shell_override.as_deref(),
    )?;
    let args = resolve_args(input.profile)?;
    let env = resolve_env(input.profile, input.login_env)?;
    let cwd = resolve_cwd(input.profile, input.project_root)?;

    Ok(ResolvedProfile {
        executable,
        args,
        env,
        cwd,
    })
}

fn resolve_executable(
    profile: &ProfileRecord,
    login_env: &LoginEnvironment,
    shell_override: Option<&str>,
) -> Result<String, AppError> {
    let candidate = profile
        .executable
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .or_else(|| {
            shell_override
                .map(str::trim)
                .filter(|value| !value.is_empty())
                .map(str::to_string)
        })
        .or_else(|| login_environment_shell(login_env))
        .unwrap_or_else(crate::platform::default_shell_executable);

    validate_executable(&candidate)?;
    Ok(candidate)
}

fn login_environment_shell(login_env: &LoginEnvironment) -> Option<String> {
    #[cfg(windows)]
    {
        let _ = login_env;
        None
    }
    #[cfg(not(windows))]
    {
        login_env
            .get("SHELL")
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
    }
}

fn validate_executable(path: &str) -> Result<(), AppError> {
    let p = Path::new(path);
    if p.is_absolute() {
        if !p.exists() {
            return Err(AppError::profile_invalid(format!(
                "executable does not exist: {path}"
            )));
        }
        if !p.is_file() {
            return Err(AppError::profile_invalid(format!(
                "executable is not a file: {path}"
            )));
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let meta = std::fs::metadata(p).map_err(|e| {
                AppError::profile_invalid(format!("cannot read executable metadata: {e}"))
            })?;
            if meta.permissions().mode() & 0o111 == 0 {
                return Err(AppError::profile_invalid(format!(
                    "executable is not executable: {path}"
                )));
            }
        }
        return Ok(());
    }

    if which_exists(path) {
        Ok(())
    } else {
        Err(AppError::profile_invalid(format!(
            "executable not found on PATH: {path}"
        )))
    }
}

fn which_exists(name: &str) -> bool {
    if name.contains('/') {
        return Path::new(name).is_file();
    }
    let Ok(path_var) = std::env::var("PATH") else {
        return false;
    };
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return true;
        }
        #[cfg(windows)]
        if Path::new(name).extension().is_none() {
            for extension in ["exe", "cmd", "bat"] {
                if dir.join(format!("{name}.{extension}")).is_file() {
                    return true;
                }
            }
        }
    }
    false
}

fn resolve_args(profile: &ProfileRecord) -> Result<Vec<String>, AppError> {
    let args: Vec<String> = serde_json::from_str(&profile.args_json)
        .map_err(|e| AppError::profile_invalid(format!("invalid profile args_json: {e}")))?;

    if profile
        .executable
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .is_none()
        && args.is_empty()
    {
        return Ok(crate::platform::default_shell_login_args());
    }

    Ok(args)
}

/// What a terminal with this profile gets on top of the environment of Terminus.
pub fn resolve_env(
    profile: &ProfileRecord,
    login_env: &LoginEnvironment,
) -> Result<HashMap<String, String>, AppError> {
    // In a fixed order, should Windows take two of the names for the same.
    let overrides: BTreeMap<String, String> = serde_json::from_str(&profile.env_json)
        .map_err(|e| AppError::profile_invalid(format!("invalid profile env_json: {e}")))?;

    let mut env = login_env.as_map().clone();
    for (key, value) in overrides {
        set_env_value(&mut env, key, value);
    }
    apply_term_defaults(&mut env);
    Ok(env)
}

fn resolve_cwd(profile: &ProfileRecord, project_root: &Path) -> Result<PathBuf, AppError> {
    let raw = match profile.cwd_override.as_deref() {
        Some(path) if !path.trim().is_empty() => PathBuf::from(path),
        _ => project_root.to_path_buf(),
    };

    if !raw.exists() {
        return Err(AppError::profile_invalid(format!(
            "cwd does not exist: {}",
            raw.display()
        )));
    }
    if !raw.is_dir() {
        return Err(AppError::profile_invalid(format!(
            "cwd is not a directory: {}",
            raw.display()
        )));
    }

    let canonical = raw
        .canonicalize()
        .map_err(|e| AppError::profile_invalid(format!("cannot canonicalize cwd: {e}")))?;
    Ok(without_verbatim_prefix(canonical))
}

fn apply_term_defaults(vars: &mut HashMap<String, String>) {
    for (key, value) in [("TERM", "xterm-256color"), ("COLORTERM", "truecolor")] {
        if env_value(vars, key).is_none() {
            vars.insert(key.to_owned(), value.to_owned());
        }
    }
    // Claude Code only knows by name which terminals draw images. This is its
    // switch for others that do; a profile can set it to 0. The console of
    // Windows lets no image through.
    if !cfg!(windows) {
        vars.entry("CLAUDE_CODE_FORCE_TERMINAL_IMAGES".to_string())
            .or_insert_with(|| "1".to_string());
    }
}

#[cfg(test)]
mod tests {
    use super::{apply_term_defaults, LoginEnvironment};
    use std::borrow::Cow;
    use std::collections::HashMap;

    fn joined(folders: &[&str]) -> String {
        let folders = folders.iter().map(|name| {
            let root = if cfg!(windows) { r"C:\" } else { "/" };
            format!("{root}{name}")
        });
        let path = std::env::join_paths(folders).unwrap();
        path.into_string().unwrap()
    }

    fn with_path(path: &str) -> LoginEnvironment {
        // As Windows writes it.
        let name = if cfg!(windows) { "Path" } else { "PATH" };
        LoginEnvironment::from_map(HashMap::from([(name.to_owned(), path.to_owned())]))
    }

    #[test]
    fn has_the_folders_of_what_was_installed_after_the_start() {
        let env = with_path(&joined(&["b", "a"]));
        let now = env.with_folders_of(&[joined(&["a", "c"]), joined(&["d", "b", "c"])]);
        assert_eq!(now.get("PATH"), Some(&*joined(&["b", "a", "c", "d"])));
        let paths = now
            .iter()
            .filter(|(name, _)| name.eq_ignore_ascii_case("path"));
        assert_eq!(paths.count(), 1);

        let empty = LoginEnvironment::from_map(HashMap::new());
        let now = empty.with_folders_of(&[joined(&["a"])]);
        assert_eq!(now.get("PATH"), Some(&*joined(&["a"])));
    }

    #[test]
    fn stays_the_same_when_nothing_was_installed() {
        let separator = std::path::MAIN_SEPARATOR;
        let path = joined(&["b", "a"]);
        let env = with_path(&path);
        let elsewhere = format!("{}{separator}", joined(&["a"]));
        // One that is not a whole path would be another one in each place.
        for known in [vec![], vec![path, elsewhere], vec!["c".into(), "".into()]] {
            let now = env.with_folders_of(&known);
            assert!(matches!(now, Cow::Borrowed(_)), "{known:?}");
        }
        #[cfg(windows)]
        assert!(matches!(
            env.with_folders_of(&[r"c:\B;C:\A\".into()]),
            Cow::Borrowed(_)
        ));
    }

    #[test]
    fn tells_claude_that_images_can_be_drawn_unless_the_profile_says_no() {
        const IMAGES: &str = "CLAUDE_CODE_FORCE_TERMINAL_IMAGES";
        let mut vars = HashMap::new();
        apply_term_defaults(&mut vars);
        let is_set = vars.get(IMAGES).is_some_and(|value| value == "1");
        assert_eq!(is_set, !cfg!(windows));
        vars.insert(IMAGES.into(), "0".into());
        apply_term_defaults(&mut vars);
        assert_eq!(vars[IMAGES], "0");
    }
}
