//! Output pipeline behaviour: speed, latency and invalid UTF-8 handling.
#![cfg(unix)]

use std::collections::HashMap;
use std::sync::mpsc::{self, Receiver};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use terminus_lib::pty::{
    EventSink, OpenSessionRequest, PtyEvent, ResolvedProfile, SessionManager, MAX_UNACKED_BYTES,
};

fn open(manager: &SessionManager, id: &str, script: &str) -> Receiver<(u64, String)> {
    let (tx, rx) = mpsc::channel();
    let tx = Mutex::new(tx);
    let sink: EventSink = Arc::new(move |event| {
        if let PtyEvent::Output { seq, data, .. } = event {
            let _ = tx.lock().expect("tx").send((seq, data));
        }
    });
    manager
        .open(
            OpenSessionRequest {
                session_id: id.into(),
                profile: ResolvedProfile {
                    executable: "/bin/sh".into(),
                    args: vec!["-c".into(), script.into()],
                    env: HashMap::new(),
                    cwd: std::env::temp_dir(),
                },
                cols: 80,
                rows: 24,
            },
            sink,
        )
        .expect("open");
    rx
}

fn read_until(rx: &Receiver<(u64, String)>, needle: &str, timeout: Duration) -> String {
    let deadline = Instant::now() + timeout;
    let mut acc = String::new();
    while !acc.contains(needle) {
        let left = deadline.saturating_duration_since(Instant::now());
        match rx.recv_timeout(left) {
            Ok((_, data)) => acc.push_str(&data),
            Err(_) => panic!("timeout waiting for {needle:?} after {} bytes", acc.len()),
        }
    }
    acc
}

#[test]
fn bulk_output_is_not_throttled() {
    let manager = SessionManager::new();
    let started = Instant::now();
    // 512 KiB took close to ten seconds when every read slept for 16 ms.
    let rx = open(
        &manager,
        "bulk",
        "head -c 524288 /dev/zero | tr '\\0' x; printf DONE; sleep 5",
    );
    let out = read_until(&rx, "DONE", Duration::from_secs(15));
    let elapsed = started.elapsed();
    manager.close("bulk").expect("close");

    assert_eq!(out.len(), 524_288 + "DONE".len());
    assert!(elapsed < Duration::from_secs(2), "took {elapsed:?}");
}

#[test]
fn idle_echo_is_delivered_without_a_coalescing_delay() {
    let manager = SessionManager::new();
    let rx = open(&manager, "echo", "stty -echo; printf READY; exec cat");
    read_until(&rx, "READY", Duration::from_secs(5));

    let mut samples = Vec::new();
    for _ in 0..15 {
        std::thread::sleep(Duration::from_millis(40));
        let sent = Instant::now();
        manager.write("echo", "a\n").expect("write");
        read_until(&rx, "a", Duration::from_secs(2));
        samples.push(sent.elapsed());
    }
    manager.close("echo").expect("close");
    samples.sort();
    let median = samples[samples.len() / 2];
    assert!(median < Duration::from_millis(10), "median {median:?}");
}

#[test]
fn invalid_utf8_does_not_freeze_later_output() {
    let manager = SessionManager::new();
    let rx = open(
        &manager,
        "binary",
        "printf 'before\\377\\376after\\n'; sleep 0.2; printf LATER; sleep 5",
    );
    let out = read_until(&rx, "LATER", Duration::from_secs(3));
    manager.close("binary").expect("close");
    assert!(out.contains("before\u{fffd}\u{fffd}after"), "got {out:?}");
}

/// Collects output until nothing new arrives for `quiet`.
fn drain(rx: &Receiver<(u64, String)>, quiet: Duration) -> (u64, usize) {
    let (mut last_seq, mut bytes) = (0, 0);
    while let Ok((seq, data)) = rx.recv_timeout(quiet) {
        last_seq = seq;
        bytes += data.len();
    }
    (last_seq, bytes)
}

#[test]
fn unacknowledged_output_pauses_and_resumes_on_ack() {
    let total = 4 * 1024 * 1024;
    let manager = SessionManager::new();
    let rx = open(
        &manager,
        "flow",
        &format!("head -c {total} /dev/zero | tr '\\0' x; sleep 5"),
    );

    let quiet = Duration::from_millis(400);
    let (mut seq, mut received) = drain(&rx, quiet);
    assert!(received >= MAX_UNACKED_BYTES, "stopped early at {received}");
    assert!(received < 2 * MAX_UNACKED_BYTES, "not bounded: {received}");

    while received < total {
        manager.ack_output("flow", seq).expect("ack");
        let (next_seq, bytes) = drain(&rx, quiet);
        assert!(bytes > 0, "stalled after ack at {received}");
        seq = next_seq;
        received += bytes;
    }
    assert_eq!(received, total);
    manager.close("flow").expect("close");
}

#[test]
fn closing_a_paused_session_is_bounded() {
    let manager = SessionManager::new();
    let rx = open(&manager, "paused", "exec yes");
    drain(&rx, Duration::from_millis(300));

    let started = Instant::now();
    manager.close("paused").expect("close");
    assert!(started.elapsed() < Duration::from_secs(2));
}

#[test]
fn large_writes_never_block_the_caller() {
    let manager = SessionManager::new();
    let rx = open(&manager, "paste", "printf READY; exec sleep 5");
    read_until(&rx, "READY", Duration::from_secs(5));

    let started = Instant::now();
    manager
        .write("paste", &"paste line\n".repeat(100_000))
        .expect("write");
    assert!(started.elapsed() < Duration::from_millis(500));
    manager.close("paste").expect("close");
    assert!(started.elapsed() < Duration::from_secs(3));
}

#[test]
fn ack_for_a_missing_session_is_an_error() {
    let error = SessionManager::new()
        .ack_output("missing", 1)
        .expect_err("missing");
    assert_eq!(error.into_payload().code, "SESSION_NOT_FOUND");
}

#[test]
fn current_dir_follows_the_shell() {
    let dir = tempfile::tempdir().expect("tempdir");
    let target = dir.path().canonicalize().expect("canonicalize");
    let manager = SessionManager::new();
    let rx = open(
        &manager,
        "cwd",
        &format!("cd '{}' && printf READY; read _", target.display()),
    );
    read_until(&rx, "READY", Duration::from_secs(5));
    assert_eq!(manager.current_dir("cwd").expect("session"), Some(target));
    manager.close("cwd").expect("close");
    assert!(manager.current_dir("cwd").is_err());
}
