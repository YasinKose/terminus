//! What the Claude Code sessions in the terminals ask the user, and what the
//! user has written for them elsewhere in the app. Nothing is written here that
//! the user did not send, and nothing is decided for them.

use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};

use super::claude::{blocking, env_to_ask, ClaudeSearch};
use crate::claude::{
    answers, config_dir, explain, is_unchanged, look, Answers, Asked, Language, Look, SearchAnswer,
    Seen,
};
use crate::pty::PtySession;
use crate::state::SharedAppState;
use crate::AppError;

/// Nobody types more than this for an agent.
const MAX_TEXT_CHARS: usize = 100_000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaudeLook {
    #[serde(flatten)]
    look: Look,
    /// Belongs to what was seen: see [`PtySession::write_if`].
    typed: u64,
    can_type: bool,
}

fn look_at(session: &PtySession) -> Option<ClaudeLook> {
    // First, so that anything the user does meanwhile counts as done later.
    let typed = session.typed().acts();
    let look = look(
        &config_dir(|key| session.env(key))?,
        session.program_in_front()?,
    )?;
    Some(ClaudeLook {
        // On Windows it is not certain yet who gets what is written.
        can_type: cfg!(unix) && look.process.is_some() && look.state.is_some(),
        look,
        typed,
    })
}

/// What the Claude in a terminal asks now. None when there is none.
#[tauri::command]
pub async fn claude_look(
    state: State<'_, SharedAppState>,
    session_id: String,
) -> Result<Option<ClaudeLook>, AppError> {
    let session = state.sessions().get_session(&session_id)?;
    blocking(move || Ok(look_at(&session))).await
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", tag = "key")]
pub enum Keys {
    /// Pasted in one piece, so that no line of it is sent by itself.
    Text {
        text: String,
    },
    Digit {
        digit: u8,
    },
    Tab,
    Enter,
}

impl Keys {
    fn data(&self) -> Option<String> {
        match self {
            Self::Text { text } => {
                let text = text.replace("\r\n", "\n").replace('\r', "\n");
                // An escape in it could end the paste.
                let text: String = text
                    .chars()
                    .filter(|letter| matches!(letter, '\n' | '\t') || !letter.is_control())
                    .collect();
                let is_fine = !text.trim().is_empty() && text.chars().count() <= MAX_TEXT_CHARS;
                is_fine.then(|| format!("\x1b[200~{text}\x1b[201~"))
            }
            Self::Digit { digit } => (1..=9).contains(digit).then(|| digit.to_string()),
            Self::Tab => Some("\t".into()),
            Self::Enter => Some("\r".into()),
        }
    }
}

/// Writes one step of what the user has sent to the Claude in a terminal, while
/// everything there still is as it was `seen` with `typed`. Gives the new number
/// for the next step, or None when nothing was written.
#[tauri::command]
pub async fn claude_type(
    state: State<'_, SharedAppState>,
    session_id: String,
    seen: Seen,
    typed: u64,
    keys: Keys,
) -> Result<Option<u64>, AppError> {
    let session = state.sessions().get_session(&session_id)?;
    blocking(move || {
        let Some(config) = config_dir(|key| session.env(key)).filter(|_| cfg!(unix)) else {
            return Ok(None);
        };
        let Some(data) = keys.data() else {
            return Ok(None);
        };
        // The thread that writes must not keep the terminal alive.
        let there = Arc::downgrade(&session);
        session.write_if(&data, typed, move || {
            there
                .upgrade()
                .and_then(|session| session.program_in_front())
                .is_some_and(|process_id| is_unchanged(&config, process_id, &seen))
        })
    })
    .await
}

/// What came of the question `call` in the session `claude` of a terminal.
#[tauri::command]
pub async fn claude_answers(
    state: State<'_, SharedAppState>,
    session_id: String,
    claude: String,
    call: String,
) -> Result<Option<Answers>, AppError> {
    let session = state.sessions().get_session(&session_id)?;
    blocking(move || {
        Ok(config_dir(|key| session.env(key)).and_then(|config| answers(&config, &claude, &call)))
    })
    .await
}

/// Lets the user's own Claude explain what the one in a terminal has `asked`.
/// This is what the page shows, so that nothing else is sent when that one asks
/// something new meanwhile. `number` is as for a search.
#[tauri::command]
pub async fn claude_explain(
    app: AppHandle,
    state: State<'_, SharedAppState>,
    number: u64,
    asked: Asked,
    language: Language,
) -> Result<ClaudeSearch, AppError> {
    let state = Arc::clone(state.inner());
    let run = state.claude_search().begin(number);
    blocking(move || {
        let env = env_to_ask(&app, &state)?;
        let answer = explain(&run, &asked, language, &env).map(|reply| SearchAnswer {
            reply,
            is_answer: true,
            ..SearchAnswer::default()
        });
        Ok(answer.into())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn data(keys: serde_json::Value) -> Option<String> {
        serde_json::from_value::<Keys>(keys).unwrap().data()
    }

    #[test]
    fn a_text_cannot_press_a_key() {
        let text = |text: &str| data(json!({"key": "text", "text": text}));
        assert_eq!(
            text("one\r\ntwo\rthree\n\tfour ğ").as_deref(),
            Some("\x1b[200~one\ntwo\nthree\n\tfour ğ\x1b[201~")
        );
        assert_eq!(
            text("a\x1b[201~\u{9b}201~\rb\x03").as_deref(),
            Some("\x1b[200~a[201~201~\nb\x1b[201~")
        );
        assert_eq!(text(" \n"), None);
        assert_eq!(text(&"a".repeat(MAX_TEXT_CHARS + 1)), None);
    }

    #[test]
    fn knows_the_keys_of_the_page() {
        assert_eq!(
            data(json!({"key": "digit", "digit": 3})).as_deref(),
            Some("3")
        );
        assert_eq!(data(json!({"key": "digit", "digit": 0})), None);
        assert_eq!(data(json!({"key": "digit", "digit": 10})), None);
        assert_eq!(data(json!({"key": "tab"})).as_deref(), Some("\t"));
        assert_eq!(data(json!({"key": "enter"})).as_deref(), Some("\r"));
    }
}
