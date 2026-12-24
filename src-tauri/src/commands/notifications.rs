//! Desktop notifications for terminals that wait for the user.
//!
//! The web view asks for one typed notification per terminal and gets no
//! notification permission of its own. Names come from terminal output, so they are
//! untrusted: they are cleaned, shortened and rate limited here.

use std::collections::{HashMap, VecDeque};
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::Deserialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::notifier::{self, Notification};
use crate::AppError;

/// Tells the web view which terminal's notification was clicked.
const OPENED_EVENT: &str = "notification-opened";
const MAIN_WINDOW: &str = "main";

const MAX_SESSION_ID_CHARS: usize = 128;
const MAX_TITLE_CHARS: usize = 80;
/// What Claude calls the user for has up to 200.
const MAX_BODY_CHARS: usize = 200;
/// A program can change state as fast as it writes.
const REPEAT_AFTER: Duration = Duration::from_secs(3);
const BURST: usize = 8;
const BURST_WINDOW: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum NotificationReason {
    Blocked,
    Finished,
    Failed,
    Notice,
    /// The words of Claude. The page passes each on once.
    Message,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotifyInput {
    pub session_id: String,
    pub reason: NotificationReason,
    pub title: String,
    pub body: String,
}

#[derive(Default)]
pub struct NotificationState {
    limiter: Mutex<Limiter>,
}

#[derive(Default)]
struct Limiter {
    last: HashMap<(String, NotificationReason), Instant>,
    recent: VecDeque<Instant>,
}

impl Limiter {
    fn allow(&mut self, session_id: &str, reason: NotificationReason, now: Instant) -> bool {
        self.last
            .retain(|_, sent| now.duration_since(*sent) < REPEAT_AFTER);
        while self
            .recent
            .front()
            .is_some_and(|sent| now.duration_since(*sent) >= BURST_WINDOW)
        {
            self.recent.pop_front();
        }
        let key = (session_id.to_string(), reason);
        let repeats = reason != NotificationReason::Message && self.last.contains_key(&key);
        if repeats || self.recent.len() >= BURST {
            return false;
        }
        self.last.insert(key, now);
        self.recent.push_back(now);
        true
    }
}

/// Invisible characters that can hide or reorder text outside the terminal.
fn is_hidden(character: char) -> bool {
    matches!(
        character,
        '\u{00AD}'
            | '\u{061C}'
            | '\u{180E}'
            | '\u{200B}'..='\u{200F}'
            | '\u{2028}'..='\u{202E}'
            | '\u{2060}'..='\u{206F}'
            | '\u{FEFF}'
            | '\u{FFF9}'..='\u{FFFB}'
            | '\u{E0000}'..='\u{E007F}'
    )
}

fn clean(text: &str, max_chars: usize) -> String {
    let visible: String = text
        .chars()
        .filter(|character| !character.is_control() && !is_hidden(*character))
        .take(max_chars)
        .collect();
    visible.trim().to_string()
}

#[tauri::command]
pub fn notify_terminal(
    app: AppHandle,
    state: State<'_, NotificationState>,
    input: NotifyInput,
) -> Result<(), AppError> {
    let title = clean(&input.title, MAX_TITLE_CHARS);
    if title.is_empty()
        || input.session_id.is_empty()
        || input.session_id.chars().count() > MAX_SESSION_ID_CHARS
    {
        return Err(AppError::Message("invalid notification".into()));
    }
    if !state
        .limiter
        .lock()
        .allow(&input.session_id, input.reason, Instant::now())
    {
        return Ok(());
    }
    notifier::show(
        &app,
        Notification {
            session_id: input.session_id,
            is_message: input.reason == NotificationReason::Message,
            title,
            body: clean(&input.body, MAX_BODY_CHARS),
        },
    )
    .map_err(|error| AppError::Message(format!("failed to show the notification: {error}")))
}

/// Brings Terminus forward and opens the terminal when its notification is clicked.
pub fn listen_for_clicks(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let handle = app.clone();
    notifier::listen(app, move |session_id| {
        if let Some(window) = handle.get_webview_window(MAIN_WINDOW) {
            // Each step is best effort: a window that is already visible may refuse.
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
        // Fails only while the app is closing.
        let _ = handle.emit_to(MAIN_WINDOW, OPENED_EVENT, session_id);
    })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_from_terminal_output_are_cleaned_and_shortened() {
        assert_eq!(clean("  build\u{7} ok\n", 80), "build ok");
        assert_eq!(clean("a\u{202e}b\u{200b}c\u{feff}", 80), "abc");
        assert_eq!(clean(&"ş".repeat(200), 80).chars().count(), 80);
        assert_eq!(clean("\u{1b}\u{0}", 80), "");
    }

    #[test]
    fn one_terminal_cannot_repeat_itself_but_others_still_get_through() {
        let mut limiter = Limiter::default();
        let start = Instant::now();
        assert!(limiter.allow("a", NotificationReason::Finished, start));
        assert!(!limiter.allow("a", NotificationReason::Finished, start));
        assert!(limiter.allow("a", NotificationReason::Blocked, start));
        assert!(limiter.allow("b", NotificationReason::Finished, start));
        assert!(limiter.allow("a", NotificationReason::Finished, start + REPEAT_AFTER));
        // Two of them say different things.
        assert!(limiter.allow("a", NotificationReason::Message, start));
        assert!(limiter.allow("a", NotificationReason::Message, start));
    }

    #[test]
    fn a_burst_over_all_terminals_is_capped() {
        let mut limiter = Limiter::default();
        let start = Instant::now();
        let sent = (0..50)
            .filter(|n| limiter.allow(&n.to_string(), NotificationReason::Notice, start))
            .count();
        assert_eq!(sent, BURST);
        assert!(limiter.allow("later", NotificationReason::Notice, start + BURST_WINDOW));
    }
}
