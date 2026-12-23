//! Where the `claude` program is.

use std::path::{Path, PathBuf};

/// The one that a terminal with `env` finds. Looked up each time: while Claude
/// updates itself on Windows, it is gone for a moment.
#[cfg(not(windows))]
pub(crate) fn find_claude(env: impl Fn(&str) -> Option<String>) -> Option<PathBuf> {
    std::env::split_paths(&env("PATH")?)
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join("claude"))
        .find(|file| can_run(file))
}

#[cfg(not(windows))]
fn can_run(file: &Path) -> bool {
    let Ok(metadata) = file.metadata() else {
        return false;
    };
    #[cfg(unix)]
    if std::os::unix::fs::PermissionsExt::mode(&metadata.permissions()) & 0o111 == 0 {
        return false;
    }
    metadata.is_file()
}

#[cfg(windows)]
pub(crate) fn find_claude(env: impl Fn(&str) -> Option<String>) -> Option<PathBuf> {
    let path = env("PATH").unwrap_or_default();
    find_claude_exe(
        std::env::split_paths(&path),
        env(crate::platform::HOME).map(PathBuf::from).as_deref(),
    )
}

/// Always the program itself. A .cmd cuts what it is given at the first quote.
#[cfg(any(windows, test))]
fn find_claude_exe(path: impl Iterator<Item = PathBuf>, home: Option<&Path>) -> Option<PathBuf> {
    // The installer says to add this folder to the PATH, but does not do it.
    let installed = home.map(|home| home.join(".local").join("bin"));
    path.chain(installed)
        .filter(|dir| dir.is_absolute() && !holds_store_apps(dir))
        .flat_map(|dir| {
            let mut places = vec![dir.join("claude.exe")];
            // npm puts only scripts into the PATH.
            if dir.join("claude.cmd").is_file() {
                let scope = dir.join("node_modules").join("@anthropic-ai");
                let package = scope.join("claude-code");
                places.push(package.join("bin").join("claude.exe"));
                for system in ["claude-code-win32-x64", "claude-code-win32-arm64"] {
                    for scope in [
                        package.join("node_modules").join("@anthropic-ai"),
                        scope.clone(),
                    ] {
                        places.push(scope.join(system).join("claude.exe"));
                    }
                }
            }
            places
        })
        .find(|file| is_program(file))
}

/// `Claude.exe` in there is the desktop app.
#[cfg(any(windows, test))]
fn holds_store_apps(dir: &Path) -> bool {
    dir.file_name()
        .is_some_and(|name| name.eq_ignore_ascii_case("WindowsApps"))
}

/// npm can leave a text in the place of the program.
#[cfg(any(windows, test))]
fn is_program(file: &Path) -> bool {
    use std::io::Read;

    let mut start = [0; 2];
    file.is_file()
        && std::fs::File::open(file)
            .and_then(|mut file| file.read_exact(&mut start))
            .is_ok()
        && start == *b"MZ"
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn finds_the_program_behind_the_scripts_of_npm() {
        let dir = tempfile::tempdir().unwrap();
        let place = |name: &str| dir.path().join(name);
        let program = |path: PathBuf, content: &str| {
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, content).unwrap();
            path
        };
        let find = |path: &[&str]| {
            let path: Vec<_> = path.iter().map(|name| place(name)).collect();
            find_claude_exe(path.into_iter(), Some(&place("home")))
        };
        assert_eq!(find(&["npm"]), None);

        program(place("Microsoft/WindowsApps/claude.exe"), "MZ desktop");
        let app = "Microsoft/WindowsApps";
        assert_eq!(find(&[app]), None);

        let package = place("npm/node_modules/@anthropic-ai/claude-code");
        for script in ["claude", "claude.cmd", "claude.ps1"] {
            program(place("npm").join(script), "a script");
        }
        // npm did not run the last step of the installation.
        let bin = program(package.join("bin/claude.exe"), "#!/bin/sh\n");
        assert_eq!(find(&["npm"]), None);
        let nested = program(
            package.join("node_modules/@anthropic-ai/claude-code-win32-x64/claude.exe"),
            "MZ",
        );
        assert_eq!(find(&["npm"]), Some(nested));
        fs::write(&bin, "MZ").unwrap();
        assert_eq!(find(&["empty", app, "npm"]), Some(bin.clone()));

        let installed = program(place("home/.local/bin/claude.exe"), "MZ");
        assert_eq!(find(&["empty"]), Some(installed));
        assert_eq!(find(&["npm"]), Some(bin), "the PATH decides");
        let relative = [PathBuf::from("npm")].into_iter();
        assert_eq!(find_claude_exe(relative, None), None);
    }
}
