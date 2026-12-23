//! A shell that begins with a session, for Windows. Nothing tells there whether
//! a shell waits for a command or asks for a password, so nothing is typed.

use std::path::Path;

use crate::pty::FirstCommand;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Shell {
    Cmd,
    PowerShell,
}

/// The shell of a profile, if it can begin with a command: one with arguments
/// of its own may do something else with it.
pub(crate) fn shell_of(executable: &str, args: &[String]) -> Option<Shell> {
    let name = executable.rsplit(['\\', '/']).next()?.to_ascii_lowercase();
    let args: Vec<_> = args.iter().map(|arg| arg.to_ascii_lowercase()).collect();
    match name.strip_suffix(".exe").unwrap_or(&name) {
        "cmd" => args
            .iter()
            .all(|arg| matches!(&**arg, "/d" | "/q"))
            .then_some(Shell::Cmd),
        "powershell" | "pwsh" => {
            let mut args = args.iter();
            while let Some(arg) = args.next() {
                match &**arg {
                    "-nologo" | "-noprofile" | "-noexit" => {}
                    "-executionpolicy" => {
                        args.next()?;
                    }
                    _ => return None,
                }
            }
            Some(Shell::PowerShell)
        }
        _ => None,
    }
}

/// Goes to `folder` and then on with a session there, in `claude`, the program
/// itself. Neither becomes part of a command: they are in variables, so no name
/// can do anything. None when this shell cannot go to that folder.
pub(crate) fn first_command(
    shell: Shell,
    session_id: &str,
    folder: &Path,
    claude: &Path,
    skip_permissions: bool,
) -> Option<FirstCommand> {
    const FOLDER: &str = "TERMINUS_CLAUDE_DIR";
    const CLAUDE: &str = "TERMINUS_CLAUDE";
    let places = [folder.to_str()?, claude.to_str()?];
    // Not in a name on Windows; a record can say anything.
    if places
        .iter()
        .any(|place| place.contains(|letter: char| letter == '"' || letter.is_control()))
    {
        return None;
    }
    let mut resume = vec!["--resume", session_id];
    if skip_permissions {
        resume.push("--dangerously-skip-permissions");
    }
    let (args, [folder_value, claude_value]) = match shell {
        // It cannot go to a folder in the network.
        Shell::Cmd if places[0].starts_with(r"\\") => return None,
        Shell::Cmd => {
            let mut args = Vec::new();
            // It would look for a variable between two of them, if set up so.
            if places.iter().any(|place| place.contains('!')) {
                args.push("/V:OFF");
            }
            args.extend(["/K", "cd", "/d", "%TERMINUS_CLAUDE_DIR%", "&&"]);
            args.push("%TERMINUS_CLAUDE%");
            args.extend(resume);
            let args = args.into_iter().map(str::to_owned).collect();
            // The shell reads the quotes only after it has put them in.
            (args, places.map(|place| format!("\"{place}\"")))
        }
        Shell::PowerShell => {
            // Its start-up files can have changed the folder, and what a short
            // name does.
            let command = format!(
                "Microsoft.PowerShell.Management\\Set-Location -LiteralPath $env:{FOLDER}; \
                 if ($?) {{ & $env:{CLAUDE} {} }}",
                resume.join(" ")
            );
            (
                vec!["-NoExit".into(), "-Command".into(), command],
                places.map(str::to_owned),
            )
        }
    };
    Some(FirstCommand {
        args,
        env: vec![(FOLDER.into(), folder_value), (CLAUDE.into(), claude_value)],
        cwd: folder.to_path_buf(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "0b9d6a52-6c1e-4a53-9d0a-0f0c6f4f1a01";

    #[test]
    fn knows_the_shells_that_can_begin_with_a_command() {
        let shell = |executable: &str, args: &[&str]| {
            let args: Vec<_> = args.iter().map(|arg| (*arg).to_owned()).collect();
            shell_of(executable, &args)
        };
        let cmd = Some(Shell::Cmd);
        let powershell = Some(Shell::PowerShell);
        assert_eq!(shell(r"C:\WINDOWS\system32\cmd.exe", &[]), cmd);
        assert_eq!(shell("CMD.EXE", &["/D", "/q"]), cmd);
        assert_eq!(shell("powershell", &["-NoLogo"]), powershell);
        assert_eq!(
            shell(
                r"C:\Program Files\PowerShell\7\pwsh.exe",
                &["-NoProfile", "-ExecutionPolicy", "Bypass"]
            ),
            powershell
        );
        for (executable, args) in [
            ("cmd.exe", &["/K", "setup.bat"][..]),
            ("powershell.exe", &["-File", "x.ps1"]),
            ("powershell.exe", &["-ExecutionPolicy"]),
            ("wsl.exe", &[]),
            (r"C:\Program Files\Git\bin\bash.exe", &[]),
            ("nu.exe", &[]),
        ] {
            assert_eq!(shell(executable, args), None, "{executable} {args:?}");
        }
    }

    #[test]
    fn a_name_never_becomes_part_of_a_command() {
        let folder = Path::new(r"C:\a & b\%TEMP%\it's $(x)");
        let claude = Path::new(r"C:\Users\A B\.local\bin\claude.exe");
        let cmd = first_command(Shell::Cmd, ID, folder, claude, false).unwrap();
        assert_eq!(
            cmd.args.join(" "),
            format!("/K cd /d %TERMINUS_CLAUDE_DIR% && %TERMINUS_CLAUDE% --resume {ID}")
        );
        assert_eq!(
            cmd.env,
            [
                (
                    "TERMINUS_CLAUDE_DIR".to_owned(),
                    r#""C:\a & b\%TEMP%\it's $(x)""#.to_owned()
                ),
                (
                    "TERMINUS_CLAUDE".to_owned(),
                    r#""C:\Users\A B\.local\bin\claude.exe""#.to_owned()
                ),
            ]
        );
        let powershell = first_command(Shell::PowerShell, ID, folder, claude, true).unwrap();
        assert_eq!(powershell.args[..2], ["-NoExit", "-Command"]);
        assert_eq!(
            powershell.args[2],
            format!(
                "Microsoft.PowerShell.Management\\Set-Location -LiteralPath \
                 $env:TERMINUS_CLAUDE_DIR; if ($?) {{ & $env:TERMINUS_CLAUDE \
                 --resume {ID} --dangerously-skip-permissions }}"
            )
        );
        assert_eq!(powershell.args.len(), 3);
        assert_eq!(powershell.env[0].1, r"C:\a & b\%TEMP%\it's $(x)");
        assert_eq!(powershell.cwd, folder);
    }

    #[test]
    fn cmd_looks_for_no_variable_between_exclamation_marks() {
        let folder = Path::new(r"C:\Final !Draft!");
        let first = first_command(Shell::Cmd, ID, folder, Path::new("claude"), false).unwrap();
        assert_eq!(first.args[..2], ["/V:OFF", "/K"]);
    }

    #[test]
    fn says_no_where_the_shell_cannot_go() {
        let claude = Path::new(r"C:\claude.exe");
        let network = Path::new(r"\\server\share\shop");
        let command = |shell, folder| first_command(shell, ID, folder, claude, false);
        assert_eq!(command(Shell::Cmd, network), None);
        assert!(command(Shell::PowerShell, network).is_some());
        for folder in ["C:\\a\" & calc & \"", "C:\\a\rcalc"] {
            assert_eq!(command(Shell::PowerShell, Path::new(folder)), None);
        }
    }
}
