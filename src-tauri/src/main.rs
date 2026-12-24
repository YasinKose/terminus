// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    #[cfg(windows)]
    if let Some(code) = terminus_lib::quit_helper() {
        std::process::exit(code);
    }
    terminus_lib::run();
}
