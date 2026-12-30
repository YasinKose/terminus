//! What Windows keeps in its registry.

use windows_sys::Win32::Foundation::{ERROR_MORE_DATA, ERROR_SUCCESS};
use windows_sys::Win32::System::Registry::{
    RegGetValueW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ,
};

/// More than a variable can have.
const MAX_UNITS: usize = 1 << 16;

pub(crate) fn text_of_user(key: &str, name: &str) -> Option<String> {
    text(HKEY_CURRENT_USER, key, name)
}

/// The PATH of the computer and that of the user, as they are now. A program only
/// gets those from its start.
pub(crate) fn registered_paths() -> Vec<String> {
    const OF_COMPUTER: &str = r"SYSTEM\CurrentControlSet\Control\Session Manager\Environment";
    [
        text(HKEY_LOCAL_MACHINE, OF_COMPUTER, "Path"),
        text(HKEY_CURRENT_USER, "Environment", "Path"),
    ]
    .into_iter()
    .flatten()
    .collect()
}

/// With the values of the variables that it names.
fn text(root: HKEY, key: &str, name: &str) -> Option<String> {
    let wide = |text: &str| -> Vec<u16> { text.encode_utf16().chain([0]).collect() };
    let (key, name) = (wide(key), wide(name));
    let mut text = vec![0_u16; 512];
    loop {
        let mut bytes = std::mem::size_of_val(&text[..]) as u32;
        // SAFETY: both names end with a zero, and `bytes` is the size of `text`,
        // which gets a text that ends with a zero, or nothing.
        let result = unsafe {
            RegGetValueW(
                root,
                key.as_ptr(),
                name.as_ptr(),
                RRF_RT_REG_SZ,
                std::ptr::null_mut(),
                text.as_mut_ptr().cast(),
                &mut bytes,
            )
        };
        match result {
            ERROR_SUCCESS => break,
            // The size that it asks for is the one before the names are replaced.
            ERROR_MORE_DATA if text.len() < MAX_UNITS => text = vec![0; text.len() * 2],
            _ => return None,
        }
    }
    let length = text.iter().position(|unit| *unit == 0)?;
    let text = String::from_utf16(&text[..length]).ok()?;
    (!text.is_empty()).then_some(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::System::Registry::{RegDeleteTreeW, RegSetKeyValueW, REG_EXPAND_SZ};

    #[test]
    fn reads_long_texts_with_the_values_of_their_variables() {
        let wide = |text: &str| -> Vec<u16> { text.encode_utf16().chain([0]).collect() };
        let key = format!(r"Software\TerminusTest-{}", uuid::Uuid::new_v4());
        let folders: Vec<_> = (0..300).map(|at| format!(r"%SystemRoot%\{at}")).collect();
        let written = wide(&folders.join(";"));
        // SAFETY: the names and the text end with a zero, and the size is that of
        // the text.
        let result = unsafe {
            RegSetKeyValueW(
                HKEY_CURRENT_USER,
                wide(&key).as_ptr(),
                wide("Path").as_ptr(),
                REG_EXPAND_SZ,
                written.as_ptr().cast(),
                std::mem::size_of_val(&written[..]) as u32,
            )
        };
        assert_eq!(result, ERROR_SUCCESS);
        let read = text_of_user(&key, "Path");
        let missing = text_of_user(&key, "Other");
        // SAFETY: the name ends with a zero.
        unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, wide(&key).as_ptr()) };
        let root = std::env::var("SystemRoot").unwrap();
        assert_eq!(read, Some(folders.join(";").replace("%SystemRoot%", &root)));
        assert_eq!(missing, None);
    }

    #[test]
    fn knows_the_path_of_the_computer() {
        let paths = registered_paths().join(";").to_lowercase();
        assert!(paths.contains(r"\system32"), "{paths}");
        assert!(!paths.contains("%systemroot%"), "{paths}");
    }
}
