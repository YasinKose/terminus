//! Programs that end together with everything that they started.

use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::process::Child;

use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
    SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};

/// Ends everything in it when it is dropped, also when Terminus crashes.
pub(crate) struct Job(OwnedHandle);

impl Job {
    /// With a program that was just started, and all that it starts from now on.
    pub fn of(child: &Child) -> Option<Self> {
        // SAFETY: without attributes and name; the handle is checked below and
        // is not passed on to programs.
        let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
        if handle.is_null() {
            return None;
        }
        // SAFETY: a new handle that belongs to nobody else.
        let job = Self(unsafe { OwnedHandle::from_raw_handle(handle) });
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        // SAFETY: `limits` is what this class of information reads, with its
        // size; both handles are open during the calls.
        let is_ready = unsafe {
            SetInformationJobObject(
                job.0.as_raw_handle(),
                JobObjectExtendedLimitInformation,
                std::ptr::addr_of!(limits).cast(),
                std::mem::size_of_val(&limits) as u32,
            ) != 0
                && AssignProcessToJobObject(job.0.as_raw_handle(), child.as_raw_handle()) != 0
        };
        is_ready.then_some(job)
    }

    pub fn end_all(&self) {
        // SAFETY: the handle is open as long as `self` is.
        unsafe { TerminateJobObject(self.0.as_raw_handle(), 1) };
    }
}
