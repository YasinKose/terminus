#[cfg(windows)]
mod job;
mod names;
#[cfg(windows)]
mod registry;
mod shell;
mod window;

#[cfg(windows)]
pub(crate) use job::Job;
pub(crate) use names::{
    env_value, same_name, set_env_value, strip_root, without_verbatim_prefix, HOME,
};
#[cfg(windows)]
pub(crate) use registry::{registered_paths, text_of_user};
pub use shell::{
    capture_login_environment_raw, default_shell_executable, default_shell_login_args,
    shell_candidates,
};
pub use window::{window_chrome_policy, WindowChromePolicy};
