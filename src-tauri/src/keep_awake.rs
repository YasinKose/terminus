//! Keeps the computer from going to sleep by itself while Terminus is open, so
//! that what runs in the terminals goes on. The screen may turn off, and the
//! user can still put the computer to sleep.

use std::sync::Arc;

use parking_lot::Mutex;
use serde_json::Value;

use crate::AppError;

/// The setting of the page that this follows. On until the user turns it off.
pub const KEEP_AWAKE_SETTING: &str = "system.keepAwake";

const REASON: &str = "Terminus is open";

/// The system lets go of it by itself when Terminus ends, also in a crash.
#[derive(Default)]
pub struct KeepAwake {
    held: Arc<Mutex<Option<Hold>>>,
    #[cfg(windows)]
    renewal: std::sync::OnceLock<()>,
}

impl KeepAwake {
    /// `None` is a setting that was never saved.
    pub fn follow(&self, saved: Option<&Value>) -> Result<(), AppError> {
        self.change(saved, || Ok(()))
    }

    /// Saves the setting only when the system goes along with it, and leaves the
    /// computer as it was when it cannot be saved.
    pub fn change(
        &self,
        setting: Option<&Value>,
        save: impl FnOnce() -> Result<(), AppError>,
    ) -> Result<(), AppError> {
        let mut held = self.held.lock();
        if setting == Some(&Value::Bool(false)) {
            save()?;
            *held = None;
        } else if held.is_some() {
            save()?;
        } else {
            let hold = Hold::because(REASON)?;
            save()?;
            *held = Some(hold);
            #[cfg(windows)]
            self.renewal.get_or_init(|| renew_regularly(&self.held));
        }
        Ok(())
    }

    #[cfg(test)]
    pub fn is_on(&self) -> bool {
        self.held.lock().is_some()
    }
}

/// Windows forgets every request when the user puts the computer to sleep, and
/// tells nobody.
#[cfg(windows)]
fn renew_regularly(held: &Arc<Mutex<Option<Hold>>>) {
    // Less than the shortest time after which Windows goes to sleep.
    const EVERY: std::time::Duration = std::time::Duration::from_secs(30);
    let held = Arc::downgrade(held);
    std::thread::spawn(move || loop {
        std::thread::sleep(EVERY);
        let Some(held) = held.upgrade() else { return };
        renew(&held);
    });
}

#[cfg(any(windows, test))]
fn renew(held: &Mutex<Option<Hold>>) {
    let mut held = held.lock();
    if held.is_some() {
        // The old one stays until there is a new one.
        if let Ok(hold) = Hold::because(REASON) {
            *held = Some(hold);
        }
    }
}

#[cfg(target_os = "macos")]
use macos::Hold;
#[cfg(windows)]
use windows::Hold;

#[cfg(target_os = "macos")]
mod macos {
    use objc2::rc::Retained;
    use objc2::runtime::{NSObjectProtocol, ProtocolObject};
    use objc2_foundation::{NSActivityOptions, NSProcessInfo, NSString};

    use crate::AppError;

    pub struct Hold(Retained<ProtocolObject<dyn NSObjectProtocol>>);

    // SAFETY: nothing is done with the token but to give it back, once, to
    // `NSProcessInfo`, which every thread may use.
    unsafe impl Send for Hold {}

    impl Hold {
        /// The reason is shown by `pmset -g assertions`.
        pub fn because(reason: &str) -> Result<Self, AppError> {
            let token = NSProcessInfo::processInfo().beginActivityWithOptions_reason(
                NSActivityOptions::IdleSystemSleepDisabled,
                &NSString::from_str(reason),
            );
            Ok(Self(token))
        }
    }

    impl Drop for Hold {
        fn drop(&mut self) {
            // SAFETY: the token comes from `beginActivityWithOptions:reason:`.
            unsafe { NSProcessInfo::processInfo().endActivity(&self.0) };
        }
    }
}

#[cfg(windows)]
mod windows {
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};

    use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;
    use windows_sys::Win32::System::Power::{
        PowerClearRequest, PowerCreateRequest, PowerRequestSystemRequired, PowerSetRequest,
    };
    use windows_sys::Win32::System::Threading::{
        POWER_REQUEST_CONTEXT_SIMPLE_STRING, REASON_CONTEXT, REASON_CONTEXT_0,
    };

    use crate::AppError;

    pub struct Hold(OwnedHandle);

    impl Hold {
        /// The reason is shown by `powercfg /requests`.
        pub fn because(reason: &str) -> Result<Self, AppError> {
            let mut reason: Vec<u16> = reason.encode_utf16().chain([0]).collect();
            let context = REASON_CONTEXT {
                // POWER_REQUEST_CONTEXT_VERSION
                Version: 0,
                Flags: POWER_REQUEST_CONTEXT_SIMPLE_STRING,
                Reason: REASON_CONTEXT_0 {
                    SimpleReasonString: reason.as_mut_ptr(),
                },
            };
            // SAFETY: the flag says which field of the union is set. The text
            // ends with a zero and lives longer than the call.
            let handle = unsafe { PowerCreateRequest(&context) };
            if handle == INVALID_HANDLE_VALUE || handle.is_null() {
                return Err(refused());
            }
            // SAFETY: a new handle that belongs to nobody else.
            let request = unsafe { OwnedHandle::from_raw_handle(handle) };
            // SAFETY: the handle is open.
            if unsafe { PowerSetRequest(request.as_raw_handle(), PowerRequestSystemRequired) } == 0
            {
                return Err(refused());
            }
            Ok(Self(request))
        }
    }

    impl Drop for Hold {
        fn drop(&mut self) {
            // SAFETY: the handle is open until this returns.
            unsafe { PowerClearRequest(self.0.as_raw_handle(), PowerRequestSystemRequired) };
        }
    }

    fn refused() -> AppError {
        let error = std::io::Error::last_os_error();
        AppError::Message(format!("Windows does not keep the computer awake: {error}"))
    }
}

/// Nothing is held on other systems; the settings do not offer it there.
#[cfg(not(any(windows, target_os = "macos")))]
struct Hold;

#[cfg(not(any(windows, target_os = "macos")))]
impl Hold {
    fn because(_reason: &str) -> Result<Self, AppError> {
        Ok(Self)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn is_on_until_the_user_turns_it_off() {
        let awake = KeepAwake::default();
        assert!(!awake.is_on());
        awake.follow(None).expect("never saved");
        assert!(awake.is_on());
        awake.follow(Some(&json!(false))).expect("off");
        assert!(!awake.is_on());
        awake.follow(Some(&json!(false))).expect("off again");
        assert!(!awake.is_on());
        awake.follow(Some(&json!(true))).expect("on");
        awake.follow(Some(&json!(true))).expect("on again");
        assert!(awake.is_on());
        awake.follow(Some(&json!(false))).expect("off once");
        assert!(!awake.is_on());
    }

    #[test]
    fn stays_as_it_was_when_the_setting_cannot_be_saved() {
        let awake = KeepAwake::default();
        let full = || Err(AppError::Message("disk full".into()));
        awake.change(Some(&json!(true)), full).expect_err("on");
        assert!(!awake.is_on());
        awake.follow(None).expect("on");
        awake.change(Some(&json!(false)), full).expect_err("off");
        assert!(awake.is_on());
    }

    #[test]
    fn is_renewed_only_while_it_is_on() {
        let awake = KeepAwake::default();
        renew(&awake.held);
        assert!(!awake.is_on());
        awake.follow(None).expect("on");
        renew(&awake.held);
        assert!(awake.is_on());
    }

    /// What the system itself says about this process.
    #[cfg(target_os = "macos")]
    #[test]
    fn macos_does_not_sleep_by_itself_meanwhile() {
        // Other tests of this process hold it for a moment, too.
        const REASON: &str = "Terminus test of the system";
        let held = || {
            let list = std::process::Command::new("/usr/bin/pmset")
                .args(["-g", "assertions"])
                .output()
                .expect("pmset");
            assert!(list.status.success(), "{list:?}");
            let owner = format!("pid {}(", std::process::id());
            String::from_utf8_lossy(&list.stdout)
                .lines()
                .filter(|line| line.contains(&owner) && line.contains(REASON))
                .map(str::to_owned)
                .collect::<Vec<_>>()
        };
        assert_eq!(held(), Vec::<String>::new());
        let hold = Hold::because(REASON).expect("hold");
        let lines = held();
        assert_eq!(lines.len(), 1, "{lines:?}");
        // Not the kind that also keeps the screen on.
        assert!(
            lines[0].contains("SystemSleep") || lines[0].contains("NoIdleSleep"),
            "{lines:?}"
        );
        drop(hold);
        assert_eq!(held(), Vec::<String>::new());
    }
}
