//! Which sessions were just started here. Claude takes a moment to say that it
//! runs, and until then another terminal could start the same one.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use parking_lot::Mutex;

/// How long Claude may take to say that it runs.
const START_TIME: Duration = Duration::from_secs(10);

struct Start {
    terminal: String,
    /// None while it is still being tried.
    done: Option<Instant>,
}

#[derive(Default)]
pub struct Starts(Mutex<HashMap<String, Start>>);

impl Starts {
    /// None while this session is being started, or when another terminal has
    /// just done so.
    pub fn claim(&self, claude_id: &str, terminal: &str) -> Option<Claim<'_>> {
        let mut starts = self.0.lock();
        starts.retain(|_, start| start.done.map_or(true, |at| at.elapsed() < START_TIME));
        let before = match starts.get(claude_id) {
            Some(start) if start.done.is_none() || start.terminal != terminal => return None,
            start => start.and_then(|start| start.done),
        };
        let start = Start {
            terminal: terminal.to_owned(),
            done: None,
        };
        starts.insert(claude_id.to_owned(), start);
        Some(Claim {
            starts: self,
            claude_id: claude_id.to_owned(),
            done: before,
        })
    }
}

/// The right to start a session, until it is dropped.
pub struct Claim<'a> {
    starts: &'a Starts,
    claude_id: String,
    /// When this terminal started it, now or before.
    done: Option<Instant>,
}

impl Claim<'_> {
    pub fn has_started(&mut self) {
        self.done = Some(Instant::now());
    }
}

impl Drop for Claim<'_> {
    fn drop(&mut self) {
        let mut starts = self.starts.0.lock();
        if self.done.is_none() {
            starts.remove(&self.claude_id);
        } else if let Some(start) = starts.get_mut(&self.claude_id) {
            start.done = self.done;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_one_terminal_starts_a_session() {
        let starts = Starts::default();
        let mut claim = starts.claim("a", "t1").unwrap();
        assert!(starts.claim("a", "t1").is_none(), "one at a time");
        assert!(starts.claim("a", "t2").is_none());
        assert!(starts.claim("b", "t2").is_some());
        claim.has_started();
        drop(claim);
        // The same terminal can try again, which changes nothing for others.
        assert!(starts.claim("a", "t1").is_some());
        assert!(starts.claim("a", "t2").is_none());
    }

    #[test]
    fn a_start_that_came_to_nothing_is_forgotten() {
        let starts = Starts::default();
        drop(starts.claim("a", "t1"));
        assert!(starts.claim("a", "t2").is_some());
    }

    #[test]
    fn a_start_counts_until_claude_had_time_to_say_that_it_runs() {
        let starts = Starts::default();
        starts.claim("a", "t1").unwrap().has_started();
        starts.0.lock().get_mut("a").unwrap().done = Instant::now().checked_sub(START_TIME);
        assert!(starts.claim("a", "t2").is_some());
    }
}
