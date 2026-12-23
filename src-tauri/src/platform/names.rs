//! Names that Windows writes in more than one way.

use std::collections::HashMap;
use std::path::PathBuf;

/// The variable that names the folder of the user.
pub const HOME: &str = if cfg!(windows) { "USERPROFILE" } else { "HOME" };

/// A variable of a terminal. Windows does not tell `Path` from `PATH`.
pub fn env_value<'a>(env: &'a HashMap<String, String>, key: &str) -> Option<&'a String> {
    env.get(key).or_else(|| {
        cfg!(windows)
            .then(|| env.iter().find(|(name, _)| name.eq_ignore_ascii_case(key)))
            .flatten()
            .map(|(_, value)| value)
    })
}

/// Also in the place of the same variable in another spelling.
pub fn set_env_value(env: &mut HashMap<String, String>, key: String, value: String) {
    if cfg!(windows) {
        env.retain(|name, _| !name.eq_ignore_ascii_case(&key));
    }
    env.insert(key, value);
}

/// Resolved paths begin with `\\?\` on Windows, which no program shows, and
/// which shells do not take for a folder.
pub fn without_verbatim_prefix(path: PathBuf) -> PathBuf {
    let Some(raw) = path.to_str() else {
        return path;
    };
    let Some(stripped) = raw.strip_prefix(r"\\?\") else {
        return path;
    };
    if let Some(unc) = stripped.strip_prefix(r"UNC\") {
        return PathBuf::from(format!(r"\\{unc}"));
    }
    PathBuf::from(stripped)
}

/// Whether two names of files mean the same one. On Windows the drive letter
/// and the folders keep the case that somebody typed.
pub fn same_name(one: &str, other: &str) -> bool {
    if cfg!(windows) {
        one.eq_ignore_ascii_case(other)
    } else {
        one == other
    }
}

/// The rest of `path` after `root`, or None when it begins with something else.
pub fn strip_root<'a>(path: &'a str, root: &str) -> Option<&'a str> {
    let start = path.get(..root.len())?;
    same_name(start, root).then(|| &path[root.len()..])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn removes_the_windows_verbatim_prefix() {
        for (given, plain) in [
            (
                r"\\?\C:\Users\Public\PPL_ANTREMAN",
                r"C:\Users\Public\PPL_ANTREMAN",
            ),
            (r"\\?\UNC\server\share\shop", r"\\server\share\shop"),
            (r"C:\Users\me", r"C:\Users\me"),
            ("/tmp/terminus", "/tmp/terminus"),
        ] {
            assert_eq!(
                without_verbatim_prefix(PathBuf::from(given)),
                PathBuf::from(plain)
            );
        }
    }

    #[test]
    fn finds_a_variable_as_windows_spells_it() {
        let mut env = HashMap::from([("Path".to_owned(), "old".to_owned())]);
        assert_eq!(env_value(&env, "PATH").is_some(), cfg!(windows));
        set_env_value(&mut env, "PATH".into(), "new".into());
        assert_eq!(env_value(&env, "PATH").unwrap(), "new");
        assert_eq!(env.contains_key("Path"), !cfg!(windows));
    }

    #[test]
    fn cuts_the_root_of_a_path() {
        assert_eq!(strip_root("/w/shop/api", "/w/shop"), Some("/api"));
        assert_eq!(strip_root("/w/other", "/w/shop"), None);
        assert_eq!(strip_root("/w", "/w/shop"), None);
        // Not in the middle of a letter.
        assert_eq!(strip_root("/w/ğ", "/w/x"), None);
        let other_case = strip_root(r"c:\w\Shop\api", r"C:\w\shop");
        assert_eq!(other_case.is_some(), cfg!(windows));
    }
}
