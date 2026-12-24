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
    /// The words of a program, not news of what it does.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub is_message: bool,
    pub title: String,
    pub body: String,
}
