//! Tells whether a shell waits for a command, and what the user typed so far.
//!
//! A command that is typed for the user must never answer a question, reach
//! another program, or join something the user left unfinished.

/// What the user has typed into a terminal since its shell started.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct TypedInput {
    pub(super) count: u64,
    /// Something was typed after the last Enter or Ctrl-C.
    pub(super) unfinished: bool,
    /// Mouse buttons that were pressed in a program that uses them.
    pub(super) clicks: u64,
}

impl TypedInput {
    /// How often the user has done something here. It only grows.
    pub fn acts(&self) -> u64 {
        self.count + self.clicks
    }

    pub(super) fn note(&mut self, data: &str) {
        if is_terminal_reply(data) {
            self.clicks += u64::from(is_click(data));
            return;
        }
        self.count += 1;
        // Ctrl-D leaves the line as it is, and Alt with Enter adds one to it.
        if data != "\x04" {
            self.unfinished = !data.ends_with(['\r', '\x03']) || data.ends_with("\x1b\r");
        }
    }
}

/// What xterm.js sends by itself or for the mouse: no key of the user.
fn is_terminal_reply(data: &str) -> bool {
    let Some(rest) = data.strip_prefix('\x1b') else {
        return data.is_empty();
    };
    // Alone, these are Alt with a key.
    if (rest.len() > 1 && rest.starts_with(['P', ']'])) || rest == "[I" || rest == "[O" {
        return true;
    }
    let Some(report) = rest.strip_prefix('[') else {
        return false;
    };
    if report.starts_with(['<', 'M']) {
        return report.len() > 1;
    }
    let is_number = |c: char| c.is_ascii_digit() || matches!(c, ';' | '?' | '>' | '$');
    let end = report.trim_start_matches(is_number);
    matches!(end, "R" | "c" | "n" | "y")
}

/// A button that goes down, not one that is let go, a move or the wheel.
fn is_click(data: &str) -> bool {
    const MOVES: u8 = 32;
    const WHEEL: u8 = 64;
    if let Some(report) = data.strip_prefix("\x1b[<") {
        let button = report.split(';').next().and_then(|code| code.parse().ok());
        let is_other = button.is_some_and(|button: u8| button & (MOVES | WHEEL) != 0);
        return report.ends_with('M') && !is_other;
    }
    let Some(report) = data.strip_prefix("\x1b[M") else {
        return false;
    };
    // The old form adds 32 to every number; a button that is let go is a 3.
    let button = report.bytes().next().map(|code| code.wrapping_sub(32));
    button.is_some_and(|button| button & (MOVES | WHEEL) == 0 && button & 3 != 3)
}

/// Shells whose command line looks as `edits_a_line` expects and that all
/// understand the same quoting.
#[cfg(unix)]
pub(super) fn is_known_shell(process_name: &str) -> bool {
    matches!(
        process_name.trim_start_matches('-'),
        "sh" | "bash" | "zsh" | "fish"
    )
}

/// Whether the line editor of a shell reads a command, going by how it sets the
/// terminal. A command that runs, the start-up files and `read` all leave other
/// settings, even `read -s`; full-screen programs also turn off signals or
/// output processing.
#[cfg(unix)]
pub(super) fn edits_a_line(modes: &libc::termios) -> bool {
    let on = |flags: libc::tcflag_t, flag: libc::tcflag_t| flags & flag != 0;
    let zsh = on(modes.c_iflag, libc::INLCR);
    let others = !on(modes.c_iflag, libc::ICRNL);
    !on(modes.c_lflag, libc::ICANON)
        && !on(modes.c_lflag, libc::ECHO)
        && on(modes.c_lflag, libc::ISIG)
        && on(modes.c_oflag, libc::OPOST)
        && (zsh || others)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_replies_of_the_terminal_from_input() {
        for reply in [
            "\x1b[I",
            "\x1b[12;40R",
            "\x1b[?1;2c",
            "\x1b]10;rgb:0/0/0\x07",
            "\x1b[<0;10;5M",
            "\x1b[<0;10;5m",
            "\x1b[M !!",
        ] {
            assert!(is_terminal_reply(reply), "{reply:?}");
        }
        for input in [
            "l",
            "\r",
            "\x1b[A",
            "\x1b[200~rm\x1b[201~",
            "\x1bb",
            "\x1bP",
            "\x1b[M",
        ] {
            assert!(!is_terminal_reply(input), "{input:?}");
        }
    }

    #[test]
    fn counts_what_the_user_does() {
        let acts = |data: &str| {
            let mut input = TypedInput::default();
            input.note(data);
            input.acts()
        };
        for act in [
            "l",
            "\r",
            "\x1b[A",
            "\x1b[<0;10;5M",
            "\x1b[<2;1;1M",
            "\x1b[M !!",
        ] {
            assert_eq!(acts(act), 1, "{act:?}");
        }
        for nothing in [
            "\x1b[I",
            "\x1b[12;40R",
            // Let go, moved, and the wheel.
            "\x1b[<0;10;5m",
            "\x1b[<35;10;5M",
            "\x1b[<32;10;5M",
            "\x1b[<64;10;5M",
            "\x1b[M#!!",
            "\x1b[MC!!",
            "\x1b[M`!!",
        ] {
            assert_eq!(acts(nothing), 0, "{nothing:?}");
        }
    }

    #[test]
    fn knows_whether_a_line_was_finished() {
        let typed = |keys: &[&str]| {
            let mut input = TypedInput::default();
            for key in keys {
                input.note(key);
            }
            input
        };
        assert_eq!(typed(&["\x1b[I", "\x1b[3;1R"]), TypedInput::default());
        for finished in [&["ls\r"][..], &["l", "\x03"], &["\r", "\x04"]] {
            assert!(!typed(finished).unfinished, "{finished:?}");
            assert!(typed(finished).count > 0, "{finished:?}");
        }
        for unfinished in [
            &["l"][..],
            &["ls\r", "\x1b[A"],
            &["\x1b[200~ls\r\x1b[201~"],
            &["ls", "\x1b\r"],
            &["ls", "\x04"],
            &["ls", "\n"],
            &["ls\rrm"],
        ] {
            assert!(typed(unfinished).unfinished, "{unfinished:?}");
        }
    }
}
