//! Pure building blocks of the PTY output pipeline.

use std::collections::VecDeque;

use parking_lot::{Condvar, Mutex};

/// Output the UI has been sent but has not parsed yet. Above this the emitter
/// pauses, which in turn blocks the child process on its next write.
pub const MAX_UNACKED_BYTES: usize = 1024 * 1024;

/// Decodes `pending` into text, leaving only an incomplete trailing character
/// behind. Invalid bytes become U+FFFD so they can never stall the stream.
pub fn decode_utf8(pending: &mut Vec<u8>) -> String {
    let mut text = String::with_capacity(pending.len());
    let mut offset = 0;
    while offset < pending.len() {
        match std::str::from_utf8(&pending[offset..]) {
            Ok(valid) => {
                text.push_str(valid);
                offset = pending.len();
            }
            Err(error) => {
                let valid_end = offset + error.valid_up_to();
                text.push_str(&String::from_utf8_lossy(&pending[offset..valid_end]));
                offset = valid_end;
                match error.error_len() {
                    Some(len) => {
                        text.push(char::REPLACEMENT_CHARACTER);
                        offset += len;
                    }
                    None => break,
                }
            }
        }
    }
    pending.drain(..offset);
    text
}

#[derive(Default)]
struct FlowState {
    in_flight: VecDeque<(u64, usize)>,
    bytes: usize,
    closed: bool,
}

/// Bounds the output that is in flight between the PTY and the terminal UI.
#[derive(Default)]
pub struct FlowGate {
    state: Mutex<FlowState>,
    changed: Condvar,
}

impl FlowGate {
    /// Blocks while the window is full. Returns immediately once closed.
    pub fn wait_for_capacity(&self) {
        let mut state = self.state.lock();
        while !state.closed && state.bytes >= MAX_UNACKED_BYTES {
            self.changed.wait(&mut state);
        }
    }

    pub fn sent(&self, seq: u64, bytes: usize) {
        let mut state = self.state.lock();
        state.in_flight.push_back((seq, bytes));
        state.bytes += bytes;
    }

    /// Acknowledges every chunk up to and including `seq`.
    pub fn ack(&self, seq: u64) {
        let mut state = self.state.lock();
        while let Some(&(sent, bytes)) = state.in_flight.front() {
            if sent > seq {
                break;
            }
            state.in_flight.pop_front();
            state.bytes -= bytes;
        }
        self.changed.notify_all();
    }

    /// Forgets in-flight output, e.g. when a reloaded UI attaches a new sink
    /// and the previous one can no longer acknowledge anything.
    pub fn reset(&self) {
        let mut state = self.state.lock();
        state.in_flight.clear();
        state.bytes = 0;
        self.changed.notify_all();
    }

    pub fn close(&self) {
        self.state.lock().closed = true;
        self.changed.notify_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_an_incomplete_character_for_the_next_read() {
        let bytes = "é🍣".as_bytes();
        let mut pending = bytes[..4].to_vec();
        assert_eq!(decode_utf8(&mut pending), "é");
        assert_eq!(pending, bytes[2..4]);
        pending.extend_from_slice(&bytes[4..]);
        assert_eq!(decode_utf8(&mut pending), "🍣");
        assert!(pending.is_empty());
    }

    #[test]
    fn replaces_invalid_bytes_and_continues() {
        let mut pending = b"a\xff\xfeb".to_vec();
        assert_eq!(decode_utf8(&mut pending), "a\u{fffd}\u{fffd}b");
        assert!(pending.is_empty());
    }

    #[test]
    fn acks_are_cumulative_and_idempotent() {
        let gate = FlowGate::default();
        gate.sent(1, 10);
        gate.sent(2, 20);
        gate.sent(3, 30);
        gate.ack(2);
        assert_eq!(gate.state.lock().bytes, 30);
        gate.ack(2);
        gate.ack(1);
        assert_eq!(gate.state.lock().bytes, 30);
        gate.ack(99);
        assert_eq!(gate.state.lock().bytes, 0);
    }
}
