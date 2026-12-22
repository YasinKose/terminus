//! macOS: the UserNotifications framework.

use block2::{DynBlock, RcBlock};
use objc2::rc::Retained;
use objc2::runtime::{Bool, ProtocolObject};
use objc2::{define_class, msg_send, AnyThread, DefinedClass};
use objc2_foundation::{NSBundle, NSError, NSObject, NSObjectProtocol, NSString};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNMutableNotificationContent, UNNotification,
    UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationResponse,
    UNUserNotificationCenter, UNUserNotificationCenterDelegate,
};
use tauri::AppHandle;

use super::Notification;

struct Ivars {
    on_click: Box<dyn Fn(&str) + Send + Sync>,
}

define_class!(
    // SAFETY: NSObject has no subclassing requirements and the class does not
    // implement `Drop`.
    #[unsafe(super(NSObject))]
    #[name = "TerminusNotificationDelegate"]
    #[ivars = Ivars]
    struct Delegate;

    // SAFETY: NSObjectProtocol has no safety requirements.
    unsafe impl NSObjectProtocol for Delegate {}

    // SAFETY: the signatures match the protocol and each completion handler is
    // called exactly once.
    unsafe impl UNUserNotificationCenterDelegate for Delegate {
        /// Without this macOS hides notifications while Terminus is in front.
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn will_present(
            &self,
            _center: &UNUserNotificationCenter,
            _notification: &UNNotification,
            completion: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
        ) {
            completion
                .call((UNNotificationPresentationOptions::Banner
                    | UNNotificationPresentationOptions::List,));
        }

        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn did_receive(
            &self,
            _center: &UNUserNotificationCenter,
            response: &UNNotificationResponse,
            completion: &DynBlock<dyn Fn()>,
        ) {
            // Dismissals are not reported without a category that asks for them.
            let session_id = response.notification().request().identifier();
            (self.ivars().on_click)(&session_id.to_string());
            completion.call(());
        }
    }
);

/// The framework aborts a process that is not an app bundle, as in `tauri dev`.
fn is_bundled() -> bool {
    let bundle = NSBundle::mainBundle();
    bundle.bundleIdentifier().is_some() && bundle.bundlePath().to_string().ends_with(".app")
}

pub fn listen(
    _app: &AppHandle,
    on_click: impl Fn(&str) + Send + Sync + 'static,
) -> Result<(), String> {
    if !is_bundled() {
        return Ok(());
    }
    let delegate = Delegate::alloc().set_ivars(Ivars {
        on_click: Box::new(on_click),
    });
    // SAFETY: NSObject's `init` takes no arguments and returns the object.
    let delegate: Retained<Delegate> = unsafe { msg_send![super(delegate), init] };
    let center = UNUserNotificationCenter::currentNotificationCenter();
    center.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
    // The center keeps only a weak reference and needs it until the app quits.
    std::mem::forget(delegate);
    // Their shells ended with the previous run.
    center.removeAllDeliveredNotifications();
    Ok(())
}

/// Asks for permission the first time; afterwards macOS answers at once. A
/// refusal is the user's choice, so it is not an error.
pub fn show(_app: &AppHandle, notification: Notification) -> Result<(), String> {
    if !is_bundled() {
        return Ok(());
    }
    // The answer is not checked: macOS drops the request itself without
    // permission, and it can report an error for a question answered late.
    let deliver = RcBlock::new(move |_granted: Bool, _error: *mut NSError| {
        let content = UNMutableNotificationContent::new();
        content.setTitle(&NSString::from_str(&notification.title));
        content.setBody(&NSString::from_str(&notification.body));
        // One identifier per terminal: newer news replaces what is on screen.
        let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
            &NSString::from_str(&notification.session_id),
            &content,
            None,
        );
        UNUserNotificationCenter::currentNotificationCenter()
            .addNotificationRequest_withCompletionHandler(&request, None);
    });
    UNUserNotificationCenter::currentNotificationCenter()
        .requestAuthorizationWithOptions_completionHandler(UNAuthorizationOptions::Alert, &deliver);
    Ok(())
}
