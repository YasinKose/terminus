//! Where a Claude Code keeps its records: on this computer, or on Windows also
//! in a Linux inside it. There it names folders and processes as Linux does.

#[cfg(windows)]
use std::io::ErrorKind;
use std::ops::Deref;
use std::path::{Path, PathBuf};
#[cfg(windows)]
use std::sync::Arc;

use super::config_dir;
#[cfg(windows)]
use crate::wsl::{System, Target};
use crate::AppError;

/// Stands for the folder with the records, too.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Place {
    config: PathBuf,
    #[cfg(windows)]
    pub(super) wsl: Option<Arc<System>>,
}

impl Deref for Place {
    type Target = Path;

    fn deref(&self) -> &Path {
        &self.config
    }
}

impl From<PathBuf> for Place {
    fn from(config: PathBuf) -> Self {
        Self {
            config,
            #[cfg(windows)]
            wsl: None,
        }
    }
}

impl Place {
    /// That of the Claude in a terminal that runs `executable` with `args` and
    /// `env`, if it was ever used there. An error when nobody can tell now.
    #[cfg_attr(not(windows), allow(unused_variables))]
    pub fn of(
        executable: Option<&str>,
        args: &[String],
        env: impl Fn(&str) -> Option<String>,
    ) -> Result<Option<Self>, AppError> {
        #[cfg(windows)]
        if let Some(target) = executable.and_then(|executable| Target::of(executable, args, &env)) {
            return Self::in_system(target.system()?);
        }
        Ok(Self::here(env))
    }

    /// Whether [`Self::of`] would start a system that does not run.
    #[cfg_attr(not(windows), allow(unused_variables))]
    pub fn is_asleep(
        executable: Option<&str>,
        args: &[String],
        env: impl Fn(&str) -> Option<String>,
    ) -> bool {
        #[cfg(windows)]
        return executable
            .and_then(|executable| Target::of(executable, args, &env))
            .is_some_and(|target| !target.is_awake());
        #[cfg(not(windows))]
        false
    }

    /// That of the Claude which runs on this computer itself with `env`.
    pub fn here(env: impl Fn(&str) -> Option<String>) -> Option<Self> {
        config_dir(env).map(Self::from)
    }

    /// That of the Claude in a Linux inside Windows.
    #[cfg(windows)]
    pub(crate) fn in_system(system: Arc<System>) -> Result<Option<Self>, AppError> {
        let Some(config) = system.claude_config() else {
            return Ok(None);
        };
        match std::fs::metadata(config.join("projects")) {
            Ok(projects) => Ok(projects.is_dir().then_some(Self {
                config,
                wsl: Some(system),
            })),
            // The start-up files of the user can name another folder.
            Err(error) if error.kind() == ErrorKind::NotFound && system.shell.is_some() => Ok(None),
            Err(_) => Err(AppError::WslNoAnswer),
        }
    }

    /// The home of the user there, when it is not that of this computer.
    pub fn other_home(&self) -> Option<PathBuf> {
        #[cfg(windows)]
        return self.wsl.as_ref()?.home();
        #[cfg(not(windows))]
        None
    }

    pub(super) fn is_linux_in_windows(&self) -> bool {
        #[cfg(windows)]
        return self.wsl.is_some();
        #[cfg(not(windows))]
        false
    }

    /// How this computer names a folder that Claude has noted.
    pub(super) fn folder_noted_as(&self, folder: &Path) -> Option<PathBuf> {
        #[cfg(windows)]
        if let Some(system) = &self.wsl {
            return system.to_windows(folder.to_str()?);
        }
        Some(folder.to_path_buf())
    }

    /// How Claude names a folder of this computer.
    pub(super) fn to_claude(&self, folder: &Path) -> Option<String> {
        #[cfg(windows)]
        if let Some(system) = &self.wsl {
            return system.to_linux(folder);
        }
        Some(folder.to_string_lossy().into_owned())
    }
}
