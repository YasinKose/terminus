//! macOS Quit item that asks before terminals are closed.
//!
//! The predefined item sends `terminate:`, which ends the process without a
//! window close request, so Cmd+Q skipped the confirmation dialog.

use tauri::menu::{Menu, MenuItem, MenuItemKind};
use tauri::{AppHandle, Builder, Manager, Wry};

const QUIT_ID: &str = "quit-with-confirmation";
const MAIN_WINDOW: &str = "main";

pub fn install(builder: Builder<Wry>) -> Builder<Wry> {
    builder.menu(build_menu).on_menu_event(|app, event| {
        if event.id() == QUIT_ID {
            request_quit(app);
        }
    })
}

fn build_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let menu = Menu::default(app)?;
    if let Some(MenuItemKind::Submenu(app_menu)) = menu.items()?.into_iter().next() {
        // Quit is the last entry of the default application menu.
        if let Some(position) = app_menu.items()?.len().checked_sub(1) {
            app_menu.remove_at(position)?;
        }
        let label = format!("Quit {}", app.package_info().name);
        app_menu.append(&MenuItem::with_id(
            app,
            QUIT_ID,
            label,
            true,
            Some("Cmd+Q"),
        )?)?;
    }
    Ok(menu)
}

fn request_quit(app: &AppHandle) {
    match app.get_webview_window(MAIN_WINDOW) {
        // Emits the same close request as the window's close button.
        Some(window) if window.close().is_ok() => {
            let _ = window.show();
            let _ = window.set_focus();
        }
        _ => app.exit(0),
    }
}
