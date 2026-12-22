//! Windows and Linux: the Tauri plugin.

use tauri::AppHandle;
use tauri_plugin_notification::NotificationExt;

use super::Notification;

const SESSION_KEY: &str = "sessionId";

/// Linux notification servers may read the body as markup.
fn escape_body(body: String) -> String {
    if cfg!(windows) {
        body
    } else {
        body.replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
    }
}

pub fn show(app: &AppHandle, notification: Notification) -> Result<(), String> {
    app.notification()
        .builder()
        .title(notification.title)
        .body(escape_body(notification.body))
        .extra(SESSION_KEY, notification.session_id)
        .show()
        .map_err(|error| error.to_string())
}

pub fn listen(
    app: &AppHandle,
    on_click: impl Fn(&str) + Send + Sync + 'static,
) -> Result<(), String> {
    app.notification()
        .on_action(move |performed| {
            let session_id = performed
                .notification()
                .and_then(|notification| notification.extra().get(SESSION_KEY))
                .and_then(|value| value.as_str());
            if let Some(session_id) = session_id {
                on_click(session_id);
            }
        })
        .map(|_| ())
        .map_err(|error| error.to_string())
}
