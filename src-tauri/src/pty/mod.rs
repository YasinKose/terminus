mod events;
mod manager;
mod output;
mod process_cwd;
mod process_title;
mod profile;
mod session;

pub use events::PtyEvent;
pub use manager::{OpenSessionRequest, SessionManager};
pub use output::MAX_UNACKED_BYTES;
pub(crate) use process_title::process_name;
pub use process_title::recognized_process_title;
pub use profile::{
    capture_login_environment, resolve_profile, LoginEnvironment, ResolveProfileInput,
    ResolvedProfile,
};
pub use session::{EventSink, SessionInfo, SessionLifecycle};
