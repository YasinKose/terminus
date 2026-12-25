//! A program in the place of `claude.exe`. Windows starts only real programs
//! without a shell, so it is built once for all tests.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::OnceLock;

/// The variable that names the file it writes to.
pub const NOTES: &str = "TERMINUS_TEST_NOTES";

/// Asked a question, it repeats what it was given. Otherwise it notes where it
/// runs and with what, and stays open. As with Claude, Ctrl+C is only a key then;
/// with `--stays` it only notes that another program sent it.
const SOURCE: &str = r#"
use std::io::Read;

#[link(name = "kernel32")]
extern "system" {
    fn GetStdHandle(which: u32) -> *mut std::ffi::c_void;
    fn GetConsoleMode(handle: *mut std::ffi::c_void, mode: *mut u32) -> i32;
    fn SetConsoleMode(handle: *mut std::ffi::c_void, mode: u32) -> i32;
    fn SetConsoleCtrlHandler(handler: extern "system" fn(u32) -> i32, add: i32) -> i32;
}

extern "system" fn note(_event: u32) -> i32 {
    let _ = std::fs::write(std::env::var_os("TERMINUS_TEST_NOTES").unwrap(), "asked");
    1
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.first().is_some_and(|arg| arg == "-p") {
        let mut asked = String::new();
        std::io::stdin().read_to_string(&mut asked).unwrap();
        if asked == "company" && args.iter().any(|arg| arg == "--strict-mcp-config") {
            eprintln!("You cannot use --strict-mcp-config when an enterprise MCP config is present");
            std::process::exit(1);
        }
        if asked == "fail" {
            eprintln!("Error: no shell");
            std::process::exit(1);
        }
        if asked == "updates" {
            print!("{}", std::env::var("DISABLE_AUTOUPDATER").unwrap_or_default());
            return;
        }
        print!("{}\u{1f}{asked}", args.join("\u{1f}"));
        return;
    }
    unsafe {
        let input = GetStdHandle(-10i32 as u32);
        let mut mode = 0;
        if GetConsoleMode(input, &mut mode) != 0 {
            SetConsoleMode(input, mode & !1);
        }
        if args.iter().any(|arg| arg == "--stays") {
            SetConsoleCtrlHandler(note, 1);
        }
    }
    let mut lines = vec![std::env::current_dir().unwrap().display().to_string()];
    lines.extend(args);
    lines.push("end".into());
    let notes = std::env::var_os("TERMINUS_TEST_NOTES").unwrap();
    std::fs::write(notes, lines.join("\n")).unwrap();
    println!("ready");
    std::thread::sleep(std::time::Duration::from_secs(120));
}
"#;

pub fn program() -> &'static Path {
    static PROGRAM: OnceLock<PathBuf> = OnceLock::new();
    PROGRAM.get_or_init(|| {
        let dir = std::env::temp_dir().join(format!("terminus-stand-in-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let source = dir.join("claude.rs");
        std::fs::write(&source, SOURCE).unwrap();
        let program = dir.join("claude.exe");
        let compiler = std::env::var_os("RUSTC").unwrap_or_else(|| "rustc".into());
        let built = Command::new(compiler)
            .args(["--edition", "2021", "-o"])
            .args([&program, &source])
            .status()
            .unwrap();
        assert!(built.success());
        program
    })
}
