//! Shows desktop notifications and reports clicks on them.

#[cfg(target_os = "macos")]
mod macos;
#[cfg(not(target_os = "macos"))]
mod plugin;

#[cfg(target_os = "macos")]
use macos as platform;
#[cfg(not(target_os = "macos"))]
use plugin as platform;

pub use platform::{listen, show};

/// Already cleaned text about one terminal.
pub struct Notification {
    pub session_id: String,
    pub title: String,
    pub body: String,
}
