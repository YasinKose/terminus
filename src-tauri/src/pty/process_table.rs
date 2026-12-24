//! What runs below a shell, for Windows: it does not tell which program has a
//! terminal, so that is found by who started whom.

use std::time::{Instant, SystemTime};

use super::process_title::recognized_process_title;

#[derive(Debug, Clone)]
pub(crate) struct Process {
    pub id: i32,
    pub parent: i32,
    pub name: String,
}

#[derive(Debug)]
pub(crate) struct ProcessTable {
    #[cfg_attr(not(windows), allow(dead_code))]
    pub taken: Instant,
    pub processes: Vec<Process>,
}

/// These can stand between a shell and an agent. An agent that anything else
/// started, such as a hook of git, does not have the terminal.
const LAUNCHERS: [&str; 5] = ["cmd", "powershell", "pwsh", "node", "bun"];
/// Every console has one; nobody runs them.
const CONSOLES: [&str; 2] = ["conhost", "openconsole"];

fn is_one_of(name: &str, known: &[&str]) -> bool {
    let name = name.to_ascii_lowercase();
    known.contains(&name.strip_suffix(".exe").unwrap_or(&name))
}

impl ProcessTable {
    /// `began` tells when a process did. A number is used again, so the parent
    /// of a process can be gone, and a later program can have its number.
    pub fn started_by<'a>(
        &'a self,
        parent: i32,
        began: &'a impl Fn(i32) -> Option<SystemTime>,
    ) -> impl Iterator<Item = &'a Process> {
        let since = began(parent);
        self.processes
            .iter()
            .filter(move |process| process.parent == parent && process.id != parent)
            .filter(move |process| is_later(since, began(process.id)))
            .filter(|process| !is_one_of(&process.name, &CONSOLES))
    }

    pub fn parent_of(&self, id: i32, began: impl Fn(i32) -> Option<SystemTime>) -> Option<i32> {
        let process = self.processes.iter().find(|process| process.id == id)?;
        is_later(began(process.parent), began(id)).then_some(process.parent)
    }

    /// The agent that has the terminal of a shell, with its title.
    pub fn agent_in(
        &self,
        shell: i32,
        began: impl Fn(i32) -> Option<SystemTime>,
    ) -> Option<(i32, &'static str)> {
        let mut parents = vec![shell];
        // Deeper than anybody nests shells, should the numbers form a circle.
        for _ in 0..16 {
            let below: Vec<_> = parents
                .iter()
                .flat_map(|parent| self.started_by(*parent, &began))
                .collect();
            let agent = below
                .iter()
                .find_map(|process| Some((process.id, recognized_process_title(&process.name)?)));
            if agent.is_some() {
                return agent;
            }
            parents = below
                .iter()
                .filter(|process| is_one_of(&process.name, &LAUNCHERS))
                .map(|process| process.id)
                .collect();
            if parents.is_empty() {
                break;
            }
        }
        None
    }

    pub fn runs_anything(&self, shell: i32, began: impl Fn(i32) -> Option<SystemTime>) -> bool {
        let found = self.started_by(shell, &began).next().is_some();
        found
    }
}

/// Not known counts as later.
fn is_later(parent: Option<SystemTime>, child: Option<SystemTime>) -> bool {
    !matches!((parent, child), (Some(parent), Some(child)) if parent > child)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, UNIX_EPOCH};

    fn table(processes: &[(i32, i32, &str)]) -> ProcessTable {
        ProcessTable {
            taken: Instant::now(),
            processes: processes
                .iter()
                .map(|(id, parent, name)| Process {
                    id: *id,
                    parent: *parent,
                    name: (*name).to_owned(),
                })
                .collect(),
        }
    }

    /// Later numbers are later processes, but for those from 900 on.
    fn began(id: i32) -> Option<SystemTime> {
        let seconds = if id >= 900 { 1 } else { id as u64 };
        Some(UNIX_EPOCH + Duration::from_secs(seconds))
    }

    #[test]
    fn finds_the_agent_that_has_the_terminal() {
        let direct = table(&[(10, 1, "powershell.exe"), (20, 10, "Claude.EXE")]);
        assert_eq!(direct.agent_in(10, began), Some((20, "Claude Code")));
        let through_npm = table(&[
            (10, 1, "powershell.exe"),
            (11, 10, "conhost.exe"),
            (20, 10, "cmd.exe"),
            (30, 20, "node.exe"),
            (40, 30, "codex.exe"),
        ]);
        assert_eq!(through_npm.agent_in(10, began), Some((40, "Codex")));
    }

    #[test]
    fn an_agent_that_a_program_started_does_not_have_the_terminal() {
        let hook = table(&[
            (10, 1, "cmd.exe"),
            (20, 10, "git.exe"),
            (30, 20, "claude.exe"),
        ]);
        assert_eq!(hook.agent_in(10, began), None);
        assert!(hook.runs_anything(10, began));
    }

    #[test]
    fn a_number_that_is_used_again_makes_no_family() {
        // 900 began before its "parent", which only has the number by now.
        let table = table(&[(10, 1, "cmd.exe"), (900, 10, "claude.exe")]);
        assert_eq!(table.agent_in(10, began), None);
        assert_eq!(table.parent_of(900, began), None);
        assert_eq!(table.parent_of(10, began), Some(1));
        assert!(!table.runs_anything(10, began));
    }

    #[test]
    fn a_console_is_nothing_that_the_user_runs() {
        let idle = table(&[(10, 1, "cmd.exe"), (11, 10, "conhost.exe")]);
        assert!(!idle.runs_anything(10, began));
        let circle = table(&[(10, 20, "cmd.exe"), (20, 10, "cmd.exe")]);
        assert_eq!(circle.agent_in(10, |_| None), None);
    }
}
