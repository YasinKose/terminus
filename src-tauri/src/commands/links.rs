use crate::AppError;

const MAX_URL_LENGTH: usize = 2048;

/// Terminal output is untrusted, so only web pages may be opened: never files,
/// other apps' URL schemes or anything the shell would interpret.
fn validate_web_url(url: &str) -> Result<tauri::Url, AppError> {
    let rejected = || AppError::Message("only http and https links can be opened".into());
    if url.len() > MAX_URL_LENGTH {
        return Err(rejected());
    }
    let parsed = tauri::Url::parse(url).map_err(|_| rejected())?;
    if !matches!(parsed.scheme(), "http" | "https") || !parsed.has_host() {
        return Err(rejected());
    }
    Ok(parsed)
}

/// Opens a web page in the default browser.
#[tauri::command]
pub fn open_web_url(url: String) -> Result<(), AppError> {
    let url = validate_web_url(&url)?;
    open::that_detached(url.as_str())
        .map_err(|error| AppError::Message(format!("failed to open the link: {error}")))
}

#[cfg(test)]
mod tests {
    use super::validate_web_url;

    #[test]
    fn accepts_web_pages_only() {
        assert!(validate_web_url("https://example.com/a?b=c#d").is_ok());
        assert!(validate_web_url("http://localhost:3000").is_ok());
        for url in [
            "file:///etc/passwd",
            "javascript:alert(1)",
            "ssh://host",
            "x-apple.systempreferences:",
            "/Applications/Calculator.app",
            "-a Calculator",
            "",
        ] {
            assert!(validate_web_url(url).is_err(), "{url}");
        }
        assert!(validate_web_url(&format!("https://e.com/{}", "a".repeat(3000))).is_err());
    }
}
