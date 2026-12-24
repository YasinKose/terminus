//! Where a Claude Code keeps its records: on this computer, or on Windows also
//! in a Linux inside it. There it names folders and processes as Linux does.

use std::ops::Deref;
use std::path::{Path, PathBuf};
#[cfg(windows)]
use std::sync::Arc;

use super::config_dir;
#[cfg(windows)]
use crate::wsl::{System, Target};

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
    /// `env`, if it was ever used there.
    #[cfg_attr(not(windows), allow(unused_variables))]
    pub fn of(
        executable: Option<&str>,
        args: &[String],
        env: impl Fn(&str) -> Option<String>,
    ) -> Option<Self> {
        #[cfg(windows)]
        if let Some(target) = executable.and_then(|executable| Target::of(executable, args)) {
            return Self::in_linux(&target);
        }
        config_dir(env).map(Self::from)
    }

    #[cfg(windows)]
    pub(crate) fn in_linux(target: &Target) -> Option<Self> {
        let system = target.system()?;
        let config = system.claude_config()?;
        config.join("projects").is_dir().then_some(Self {
            config,
            wsl: Some(system),
        })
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

    /// As [`crate::wsl::first_command`]. `folder` is one of this computer. None
    /// when Linux has no such folder.
    #[cfg(windows)]
    pub(crate) fn first_command(
        &self,
        session_id: &str,
        folder: PathBuf,
        skip_permissions: bool,
    ) -> Option<crate::pty::FirstCommand> {
        let there = self.wsl.as_ref()?.to_linux(&folder)?;
        let first = crate::wsl::first_command(session_id, &there, folder, skip_permissions);
        Some(first)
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
