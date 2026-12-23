//! The clipboard of the system. The page has no right to read it: a web view
//! asks the user each time, or refuses, and on macOS it wants a second click.

use arboard::{Clipboard, Error};
use parking_lot::Mutex;

use crate::AppError;

/// More than anybody pastes into a terminal on purpose.
const MAX_TEXT_BYTES: usize = 8 * 1024 * 1024;

/// Stays open: on Linux the text would be gone together with its owner.
#[derive(Default)]
pub struct SystemClipboard(Mutex<Option<Clipboard>>);

impl SystemClipboard {
    /// None when there is no text on it, such as with a picture.
    pub fn text(&self) -> Result<Option<String>, AppError> {
        let text = self.with(|clipboard| match clipboard.get_text() {
            Err(Error::ContentNotAvailable) => Ok(None),
            text => text.map(Some),
        })?;
        text.filter(|text| !text.is_empty())
            .map(within_limit)
            .transpose()
    }

    pub fn set_text(&self, text: String) -> Result<(), AppError> {
        let text = within_limit(text)?;
        self.with(|clipboard| clipboard.set_text(text))
    }

    /// Hands the text to the system before the app ends. That does not wait for
    /// a program that has offered its text and never sends it.
    pub fn close(&self) {
        if let Some(mut open) = self.0.try_lock() {
            open.take();
        }
    }

    fn with<T>(&self, run: impl FnOnce(&mut Clipboard) -> Result<T, Error>) -> Result<T, AppError> {
        let mut open = self.0.lock();
        let result = match open.take().map_or_else(Clipboard::new, Ok) {
            Ok(mut clipboard) => {
                let result = run(&mut clipboard);
                // One that failed may have lost its connection.
                *open = result.is_ok().then_some(clipboard);
                result
            }
            Err(error) => Err(error),
        };
        result.map_err(|error| AppError::Message(format!("clipboard not available: {error}")))
    }
}

fn within_limit(text: String) -> Result<String, AppError> {
    if text.len() > MAX_TEXT_BYTES {
        return Err(AppError::Message("the text is too long".into()));
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    // The clipboard itself belongs to whoever runs the tests.
    #[test]
    fn takes_no_endless_text() {
        assert!(within_limit("a".repeat(MAX_TEXT_BYTES)).is_ok());
        assert!(within_limit("a".repeat(MAX_TEXT_BYTES + 1)).is_err());
    }
}
