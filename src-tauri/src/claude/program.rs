//! Where the `claude` program is, and others that a terminal finds.

use std::path::{Path, PathBuf};

/// The one that a terminal with `env` finds. Looked up each time: while Claude
/// updates itself on Windows, it is gone for a moment.
#[cfg(not(windows))]
pub(crate) fn find_claude(env: impl Fn(&str) -> Option<String>) -> Option<PathBuf> {
    find_program("claude", &env("PATH")?)
}

/// The program `name` in the folders of `path`. A folder that is not a whole
/// path would be another one in each place.
#[cfg(any(not(windows), test))]
pub(crate) fn find_program(name: &str, path: &str) -> Option<PathBuf> {
    let file = format!("{name}{}", std::env::consts::EXE_SUFFIX);
    std::env::split_paths(path)
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(&file))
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

#[cfg(all(windows, test))]
use is_program as can_run;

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
    fn finds_programs_only_in_whole_paths() {
        let dir = tempfile::tempdir().unwrap();
        let file = format!("acli{}", std::env::consts::EXE_SUFFIX);
        let place = |folder: &str| {
            let folder = dir.path().join(folder);
            fs::create_dir_all(&folder).unwrap();
            folder
        };
        let program = |folder: &str| {
            let program = place(folder).join(&file);
            fs::write(&program, "MZ").unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
            }
            program
        };
        let find = |path: &[PathBuf]| {
            let path = std::env::join_paths(path).unwrap();
            find_program("acli", path.to_str().unwrap())
        };
        assert_eq!(find_program("acli", ""), None);

        // Something with its name that cannot be run.
        fs::write(place("text").join(&file), "a text").unwrap();
        fs::create_dir_all(place("folder").join(&file)).unwrap();
        let not_programs = [place("text"), place("folder")];
        assert_eq!(find(&not_programs), None);

        let [first, second] = ["first", "second"].map(program);
        let [text, folder] = not_programs;
        let path = [text, folder, place("first"), place("second")];
        assert_eq!(find(&path), Some(first));
        assert_eq!(find(&path[3..]), Some(second));

        // The same folder as seen from here. On Windows it can be on another drive.
        #[cfg(unix)]
        {
            let here = std::env::current_dir().unwrap();
            let up = here.components().skip(1).map(|_| "..");
            let down = path[2].strip_prefix("/").unwrap();
            let relative = up.collect::<PathBuf>().join(down);
            assert!(relative.join(&file).is_file());
            assert_eq!(find(&[relative]), None);
        }
    }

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
