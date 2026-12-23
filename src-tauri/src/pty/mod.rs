mod events;
mod manager;
mod output;
mod process_cwd;
mod process_title;
mod profile;
mod prompt;
mod session;

pub use events::PtyEvent;
pub use manager::{OpenSessionRequest, SessionManager};
pub use output::MAX_UNACKED_BYTES;
pub use process_title::recognized_process_title;
pub(crate) use process_title::{began_at, descends_from, process_name, process_started_at};
pub use profile::{
    capture_login_environment, resolve_env, resolve_profile, LoginEnvironment, ResolveProfileInput,
    ResolvedProfile,
};
pub use prompt::TypedInput;
pub use session::{CommandRun, EventSink, PromptState, PtySession, SessionInfo, SessionLifecycle};
