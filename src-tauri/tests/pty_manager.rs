use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use terminus_lib::pty::{
    FirstCommand, OpenSessionRequest, PtyEvent, ResolvedProfile, SessionInfo, SessionLifecycle,
    SessionManager, TypedInput,
};

fn cat_profile() -> ResolvedProfile {
    ResolvedProfile {
        executable: "/bin/cat".into(),
        args: vec![],
        env: HashMap::new(),
        cwd: std::env::temp_dir(),
    }
}

fn true_profile() -> ResolvedProfile {
    ResolvedProfile {
        executable: "/usr/bin/true".into(),
        args: vec![],
        env: HashMap::new(),
        cwd: std::env::temp_dir(),
    }
}

fn hup_resistant_child_tree_profile(marker: &std::path::Path) -> ResolvedProfile {
    let mut env = HashMap::new();
    env.insert(
        "TERMINUS_CLOSE_TEST_MARKER".into(),
        marker.to_string_lossy().to_string(),
    );
    ResolvedProfile {
        executable: "/bin/sh".into(),
        args: vec![
            "-c".into(),
            "trap '' HUP; (sleep 3; printf survived > \"$TERMINUS_CLOSE_TEST_MARKER\") & wait"
                .into(),
        ],
        env,
        cwd: std::env::temp_dir(),
    }
}

type EventSinkFn = Arc<dyn Fn(PtyEvent) + Send + Sync>;
type EventLog = Arc<Mutex<Vec<PtyEvent>>>;

fn collect_sink() -> (EventSinkFn, EventLog) {
    let events = Arc::new(Mutex::new(Vec::new()));
    let events_for_sink = events.clone();
    let sink: EventSinkFn = Arc::new(move |event| {
        events_for_sink.lock().expect("events").push(event);
    });
    (sink, events)
}

fn wait_for_event<F>(events: &EventLog, timeout: Duration, mut predicate: F) -> Option<PtyEvent>
where
    F: FnMut(&PtyEvent) -> bool,
{
    let deadline = Instant::now() + timeout;
    loop {
        {
            let mut guard = events.lock().expect("events");
            if let Some(idx) = guard.iter().position(&mut predicate) {
                return Some(guard.remove(idx));
            }
        }
        if Instant::now() >= deadline {
            return None;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn wait_for_output_containing(
    events: &Arc<Mutex<Vec<PtyEvent>>>,
    needle: &str,
    timeout: Duration,
) -> String {
    let deadline = Instant::now() + timeout;
    let mut acc = String::new();
    loop {
        {
            let mut guard = events.lock().expect("events");
            let mut i = 0;
            while i < guard.len() {
                match &guard[i] {
                    PtyEvent::Output { data, .. } => {
                        acc.push_str(data);
                        guard.remove(i);
                        if acc.contains(needle) {
                            return acc;
                        }
                    }
                    _ => i += 1,
                }
            }
        }
        if Instant::now() >= deadline {
            panic!("timeout waiting for output containing {needle:?}; got so far: {acc:?}");
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn open_cat(
    manager: &SessionManager,
    session_id: &str,
) -> (SessionInfo, Arc<Mutex<Vec<PtyEvent>>>) {
    let (sink, events) = collect_sink();
    let info = manager
        .open(
            OpenSessionRequest {
                session_id: session_id.into(),
                profile: cat_profile(),
                cols: 80,
                rows: 24,
            },
            sink,
        )
        .expect("open cat");
    let started = wait_for_event(
        &events,
        Duration::from_secs(3),
        |e| matches!(e, PtyEvent::Started { session_id: id, .. } if id == session_id),
    );
    assert!(started.is_some(), "expected Started event");
    (info, events)
}

#[test]
fn open_cat_write_and_receive_marker() {
    let manager = SessionManager::new();
    let (_info, events) = open_cat(&manager, "s-cat-1");

    manager.write("s-cat-1", "MARKER-42\n").expect("write");
    let out = wait_for_output_containing(&events, "MARKER-42", Duration::from_secs(3));
    assert!(out.contains("MARKER-42"));

    manager.close("s-cat-1").expect("close");
}

#[test]
fn open_same_id_is_idempotent() {
    let manager = SessionManager::new();
    let (sink, events) = collect_sink();

    let first = manager
        .open(
            OpenSessionRequest {
                session_id: "s-idem".into(),
                profile: cat_profile(),
                cols: 80,
                rows: 24,
            },
            sink.clone(),
        )
        .expect("first open");
    let second = manager
        .open(
            OpenSessionRequest {
                session_id: "s-idem".into(),
                profile: cat_profile(),
                cols: 80,
                rows: 24,
            },
            sink,
        )
        .expect("second open");

    assert_eq!(first.session_id, second.session_id);
    assert_eq!(first.session_id, "s-idem");

    std::thread::sleep(Duration::from_millis(100));
    manager.write("s-idem", "ONCE\n").expect("write");
    let out = wait_for_output_containing(&events, "ONCE", Duration::from_secs(3));
    assert!(out.contains("ONCE"));

    manager.close("s-idem").expect("close");
}

#[test]
fn resize_valid_session() {
    let manager = SessionManager::new();
    let (_info, _events) = open_cat(&manager, "s-resize");
    manager.resize("s-resize", 40, 120).expect("resize");
    manager.close("s-resize").expect("close");
}

#[test]
fn missing_session_returns_session_not_found() {
    let manager = SessionManager::new();

    let write_err = manager.write("missing", "x").expect_err("write missing");
    assert_eq!(write_err.into_payload().code, "SESSION_NOT_FOUND");

    let resize_err = manager
        .resize("missing", 24, 80)
        .expect_err("resize missing");
    assert_eq!(resize_err.into_payload().code, "SESSION_NOT_FOUND");

    let close_err = manager.close("missing").expect_err("close missing");
    assert_eq!(close_err.into_payload().code, "SESSION_NOT_FOUND");
}

#[test]
fn process_exit_reports_code_and_retains_metadata() {
    let manager = SessionManager::new();
    let (sink, events) = collect_sink();

    let info = manager
        .open(
            OpenSessionRequest {
                session_id: "s-exit".into(),
                profile: true_profile(),
                cols: 80,
                rows: 24,
            },
            sink,
        )
        .expect("open true");
    assert_eq!(info.session_id, "s-exit");

    let exited = wait_for_event(
        &events,
        Duration::from_secs(3),
        |e| matches!(e, PtyEvent::Exited { session_id, .. } if session_id == "s-exit"),
    )
    .expect("Exited event");

    match exited {
        PtyEvent::Exited { code, .. } => {
            assert_eq!(code, Some(0));
        }
        other => panic!("unexpected {other:?}"),
    }

    let retained = manager
        .session_info("s-exit")
        .expect("metadata retained after exit");
    assert_eq!(retained.session_id, "s-exit");
    assert!(matches!(
        retained.lifecycle,
        SessionLifecycle::Exited { code: Some(0) }
    ));

    manager.close("s-exit").expect("close exited session");
}

#[test]
fn close_is_graceful_and_bounded() {
    let manager = SessionManager::new();
    let (_info, _events) = open_cat(&manager, "s-close");

    let started = Instant::now();
    manager.close("s-close").expect("close");
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "close should finish within 5s"
    );

    let err = manager.write("s-close", "x").expect_err("gone");
    assert_eq!(err.into_payload().code, "SESSION_NOT_FOUND");
}

#[test]
fn close_terminates_hup_resistant_child_tree_within_bound() {
    let dir = tempfile::tempdir().expect("tempdir");
    let marker = dir.path().join("survived");
    let manager = SessionManager::new();
    let (sink, events) = collect_sink();
    manager
        .open(
            OpenSessionRequest {
                session_id: "s-stubborn".into(),
                profile: hup_resistant_child_tree_profile(&marker),
                cols: 80,
                rows: 24,
            },
            sink,
        )
        .expect("open stubborn child tree");
    wait_for_event(
        &events,
        Duration::from_secs(3),
        |event| matches!(event, PtyEvent::Started { session_id, .. } if session_id == "s-stubborn"),
    )
    .expect("Started event");

    let started = Instant::now();
    manager.close("s-stubborn").expect("close");

    assert!(
        started.elapsed() < Duration::from_secs(2),
        "close must not wait for a HUP-resistant child tree"
    );
    std::thread::sleep(Duration::from_millis(3200));
    assert!(
        !marker.exists(),
        "closing the terminal must terminate its child process tree"
    );
}

#[test]
fn utf8_multibyte_output_reconstructs() {
    let manager = SessionManager::new();
    let (_info, events) = open_cat(&manager, "s-utf8");

    let payload = "café 🍣\n";
    manager.write("s-utf8", payload).expect("write utf8");
    let out = wait_for_output_containing(&events, "café", Duration::from_secs(3));
    assert!(out.contains("café"));
    assert!(out.contains("🍣"));

    manager.close("s-utf8").expect("close");
}

#[test]
fn coalescing_preserves_order() {
    let manager = SessionManager::new();
    let (_info, events) = open_cat(&manager, "s-order");

    for i in 0..20 {
        manager
            .write("s-order", &format!("LINE{i:02}\n"))
            .expect("write line");
    }

    let deadline = Instant::now() + Duration::from_secs(5);
    let mut acc = String::new();
    let mut seqs = Vec::new();
    loop {
        {
            let mut guard = events.lock().expect("events");
            let mut i = 0;
            while i < guard.len() {
                match &guard[i] {
                    PtyEvent::Output { data, seq, .. } => {
                        acc.push_str(data);
                        seqs.push(*seq);
                        guard.remove(i);
                    }
                    _ => i += 1,
                }
            }
        }
        if (0..20).all(|i| acc.contains(&format!("LINE{i:02}"))) {
            break;
        }
        if Instant::now() >= deadline {
            panic!("timeout assembling ordered lines: {acc:?}");
        }
        std::thread::sleep(Duration::from_millis(10));
    }

    for i in 0..20 {
        let a = acc.find(&format!("LINE{i:02}")).expect("line present");
        if i + 1 < 20 {
            let b = acc.find(&format!("LINE{:02}", i + 1)).expect("next");
            assert!(a < b, "LINE{i:02} should appear before next");
        }
    }

    for window in seqs.windows(2) {
        assert!(window[0] < window[1], "seq must increase: {seqs:?}");
    }

    manager.close("s-order").expect("close");
}

#[test]
fn open_request_uses_profile_cwd() {
    let dir = tempfile::tempdir().expect("tempdir");
    let cwd: PathBuf = dir.path().to_path_buf();
    let manager = SessionManager::new();
    let (sink, events) = collect_sink();

    let mut profile = cat_profile();
    profile.cwd = cwd.clone();

    manager
        .open(
            OpenSessionRequest {
                session_id: "s-cwd".into(),
                profile,
                cols: 80,
                rows: 24,
            },
            sink,
        )
        .expect("open");

    let _ = wait_for_event(
        &events,
        Duration::from_secs(3),
        |e| matches!(e, PtyEvent::Started { session_id, .. } if session_id == "s-cwd"),
    )
    .expect("started");

    let info = manager.session_info("s-cwd").expect("info");
    assert_eq!(info.cwd, cwd);

    manager.close("s-cwd").expect("close");
}

fn started_with(script: &str, cwd: &std::path::Path) -> FirstCommand {
    FirstCommand {
        args: vec!["-c".into(), script.into()],
        env: vec![("TERMINUS_TEST_NAME".into(), "a & b".into())],
        cwd: cwd.to_path_buf(),
    }
}

fn open_shell(manager: &SessionManager, session_id: &str) -> EventLog {
    let (sink, events) = collect_sink();
    let profile = ResolvedProfile {
        executable: "/bin/sh".into(),
        ..cat_profile()
    };
    let request = OpenSessionRequest {
        session_id: session_id.into(),
        profile,
        cols: 80,
        rows: 24,
    };
    manager.open(request, sink).expect("open sh");
    events
}

#[test]
fn a_terminal_gets_another_shell_in_the_place_of_its_own() {
    let manager = SessionManager::new();
    let events = open_shell(&manager, "s-replace");
    manager.resize("s-replace", 30, 100).expect("resize");
    let old = manager.get_session("s-replace").expect("session");
    let dir = tempfile::tempdir().expect("tempdir");
    let folder = dir.path().canonicalize().expect("folder");
    let script = "echo \"$PWD|$TERMINUS_TEST_NAME|\"; read x; stty size; exec cat";
    let first = started_with(script, &folder);
    let replace = |typed| manager.replace_shell(&old, typed, &first, || true);
    // The window gets another size while the new one starts.
    let is_done = manager.replace_shell(&old, old.typed(), &first, || {
        manager.resize("s-replace", 40, 90).expect("resize");
        true
    });
    assert!(is_done.expect("replace"));

    let told = format!("{}|a & b|", folder.display());
    let output = wait_for_output_containing(&events, &told, Duration::from_secs(5));
    assert!(output.contains("\x1b[2J"), "{output:?}");
    // Written to the new one.
    manager.write("s-replace", "\n").expect("write");
    wait_for_output_containing(&events, "40 90", Duration::from_secs(5));
    assert_eq!(old.info().lifecycle, SessionLifecycle::Closing);
    assert_eq!(manager.session_info("s-replace").expect("info").cwd, folder);
    let mut starts = Vec::new();
    for event in events.lock().expect("events").iter() {
        match event {
            PtyEvent::Started { cwd, .. } => starts.push(cwd.clone()),
            PtyEvent::Exited { .. } => panic!("the page would show an end"),
            _ => {}
        }
    }
    assert_eq!(starts, [std::env::temp_dir(), folder.clone()]);

    // Only the shell that is there now can be replaced.
    assert!(!replace(old.typed()).expect("too late"));
    manager.close("s-replace").expect("close");
}

#[test]
fn a_terminal_keeps_its_shell_when_something_came_between() {
    let manager = SessionManager::new();
    let (_, events) = open_cat(&manager, "s-keep");
    let old = manager.get_session("s-keep").expect("session");
    let first = started_with("exec cat", &std::env::temp_dir());
    let untouched = TypedInput::default();

    let is_done = manager.replace_shell(&old, untouched, &first, || false);
    assert!(!is_done.expect("a program began"));
    let is_done = manager.replace_shell(&old, untouched, &first, || {
        manager.write("s-keep", "MARKER-8\n").expect("write");
        true
    });
    assert!(!is_done.expect("the user typed"));
    let nothing = FirstCommand {
        args: vec!["with a \0".into()],
        ..FirstCommand::default()
    };
    let failed = manager.replace_shell(&old, old.typed(), &nothing, || true);
    assert!(failed.is_err());

    wait_for_output_containing(&events, "MARKER-8", Duration::from_secs(5));
    assert!(Arc::ptr_eq(
        &old,
        &manager.get_session("s-keep").expect("session")
    ));
    manager.close("s-keep").expect("close");
}

#[test]
fn nothing_that_is_typed_during_the_change_is_lost() {
    let manager = SessionManager::new();
    let events = open_shell(&manager, "s-typed");
    let old = manager.get_session("s-typed").expect("session");
    let first = started_with("stty -echo; exec cat", &std::env::temp_dir());
    std::thread::scope(|scope| {
        let (sender, is_done) = std::sync::mpsc::channel();
        let manager = &manager;
        scope.spawn(move || {
            // Reports of the terminal, which do not call the change off.
            while is_done.try_recv().is_err() {
                manager.write("s-typed", "\x1b[1;1R").expect("write");
                manager.resize("s-typed", 40, 90).expect("resize");
                // A line that nobody reads holds only so much.
                std::thread::sleep(Duration::from_millis(2));
            }
            manager.write("s-typed", "\nMARKER-9\n").expect("write");
        });
        let is_replaced = manager.replace_shell(&old, old.typed(), &first, || true);
        sender.send(()).expect("told");
        assert!(is_replaced.expect("replace"));
    });
    wait_for_output_containing(&events, "MARKER-9", Duration::from_secs(5));
    let now = manager.session_info("s-typed").expect("info");
    assert_eq!((now.rows, now.cols), (40, 90));
    manager.close("s-typed").expect("close");
}

#[test]
fn a_shell_that_has_ended_is_not_replaced() {
    let manager = SessionManager::new();
    let (sink, events) = collect_sink();
    let request = OpenSessionRequest {
        session_id: "s-ended".into(),
        profile: true_profile(),
        cols: 80,
        rows: 24,
    };
    manager.open(request, sink).expect("open");
    let is_end = |event: &PtyEvent| matches!(event, PtyEvent::Exited { .. });
    assert!(wait_for_event(&events, Duration::from_secs(5), is_end).is_some());
    let old = manager.get_session("s-ended").expect("session");
    let first = started_with("exec cat", &std::env::temp_dir());
    let is_done = manager.replace_shell(&old, old.typed(), &first, || true);
    assert!(!is_done.expect("replace"));
    manager.close("s-ended").expect("close");
}

#[test]
fn writes_only_on_what_was_seen() {
    let manager = SessionManager::new();
    let (_info, events) = open_cat(&manager, "s-seen");
    let session = manager.get_session("s-seen").unwrap();

    let acts = session.typed().acts();
    let next = session.write_if("FIRST\n", acts, || true).unwrap();
    assert_eq!(next, Some(acts + 1));
    // The same Enter again.
    assert_eq!(session.write_if("TWICE\n", acts, || true).unwrap(), None);
    // The user has pressed a key since.
    manager.write("s-seen", "k").unwrap();
    assert_eq!(session.write_if("LATE\n", acts + 1, || true).unwrap(), None);
    // Something else is open there now.
    let acts = session.typed().acts();
    assert_eq!(session.write_if("OTHER\n", acts, || false).unwrap(), None);
    // What was seen before that no longer counts either.
    assert_eq!(session.write_if("AGAIN\n", acts, || true).unwrap(), None);

    manager.write("s-seen", "\nEND\n").unwrap();
    let out = wait_for_output_containing(&events, "END", Duration::from_secs(3));
    assert!(out.contains("FIRST"), "{out:?}");
    for text in ["TWICE", "LATE", "OTHER", "AGAIN"] {
        assert!(!out.contains(text), "{text}: {out:?}");
    }
    manager.close("s-seen").unwrap();
}

/// It would get it when it asks something else.
#[test]
fn gives_up_a_write_that_the_program_does_not_read() {
    let manager = SessionManager::new();
    let (sink, events) = collect_sink();
    let mut profile = cat_profile();
    profile.executable = "/bin/sh".into();
    profile.args = vec![
        "-c".into(),
        "stty raw -echo; printf READY; sleep 4; exec cat".into(),
    ];
    let request = OpenSessionRequest {
        session_id: "s-stuck".into(),
        profile,
        cols: 80,
        rows: 24,
    };
    manager.open(request, sink).unwrap();
    wait_for_output_containing(&events, "READY", Duration::from_secs(3));

    manager.write("s-stuck", &"x".repeat(256 * 1024)).unwrap();
    let session = manager.get_session("s-stuck").unwrap();
    let written = session.write_if("STUCK", session.typed().acts(), || true);
    assert_eq!(written.unwrap(), None);

    manager.write("s-stuck", "END").unwrap();
    let out = wait_for_output_containing(&events, "END", Duration::from_secs(10));
    assert!(!out.contains("STUCK"));
    manager.close("s-stuck").unwrap();
}

/// An interactive shell ends at once, and what ran in it would stay behind.
#[cfg(unix)]
#[test]
fn close_ends_a_program_that_outlives_its_shell() {
    let manager = SessionManager::new();
    let (sink, events) = collect_sink();
    let profile = ResolvedProfile {
        executable: "/bin/bash".into(),
        args: vec!["--norc".into(), "--noprofile".into(), "-i".into()],
        env: HashMap::new(),
        cwd: std::env::temp_dir(),
    };
    let request = OpenSessionRequest {
        session_id: "close-outlives".into(),
        profile,
        cols: 80,
        rows: 24,
    };
    manager.open(request, sink).expect("open");
    let program = "/bin/sh -c 'trap \"\" HUP; echo is-$$-up; while :; do sleep 1; done'\n";
    manager.write("close-outlives", program).expect("write");
    let id = |output: &str| -> Option<i32> {
        let (_, after) = output.rsplit_once("is-")?;
        after.split_once("-up")?.0.parse().ok()
    };
    let mut output = String::new();
    let deadline = Instant::now() + Duration::from_secs(10);
    while id(&output).is_none() {
        assert!(Instant::now() < deadline, "not started: {output:?}");
        output.push_str(&wait_for_output_containing(
            &events,
            "",
            Duration::from_secs(10),
        ));
    }
    let id = id(&output).expect("process id");
    let is_there = || unsafe { libc::kill(id, 0) } == 0;
    assert!(is_there());

    let began = Instant::now();
    manager.close("close-outlives").expect("close");
    // It gets time to save its work, for which nobody has to wait.
    assert!(began.elapsed() < Duration::from_secs(2));
    assert!(is_there());

    let deadline = Instant::now() + Duration::from_secs(10);
    while is_there() {
        assert!(Instant::now() < deadline, "the program still runs");
        std::thread::sleep(Duration::from_millis(50));
    }
}
