//! Reads the user's Jira through Atlassian's own `acli`, which keeps the login.
//! Terminus sees no password or key.

mod adf;
mod answers;
mod dates;
mod run;
mod start;

use std::time::{Duration, SystemTime};

use parking_lot::{Mutex, MutexGuard};
use serde::{Deserialize, Deserializer, Serialize};

use crate::pty::LoginEnvironment;
use crate::ErrorPayload;
use answers::{Identity, Own, MAX_COMMENTS};
use run::{valid_key, JiraRuns, Lane, Run};
use start::Prompts;
pub use start::{can_start, clean_prompts, launch, project_is_gone};

/// More are not shown.
const MAX_ROWS: usize = 200;
/// Of the user's own issues, to know in which projects they work.
const MAX_OWN: usize = 100;
/// How long it is remembered in which projects that is, and whether Jira has
/// sprints.
const MEMORY: Duration = Duration::from_secs(10 * 60);
const ROW_FIELDS: &str = "key,summary,status,issuetype,priority,assignee";
const ISSUE_FIELDS: &str = "key,summary,status,issuetype,priority,assignee,parent,reporter,\
                            description,subtasks,attachment,updated,comment";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum JiraTab {
    Assigned,
    Team,
}

/// Which issues of the team a page has.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum JiraScope {
    /// All of the active sprints.
    Sprint,
    /// The unfinished ones: this Jira has no sprints.
    Open,
}

/// Whose Jira it is. Another account has another `generation`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct JiraContext {
    pub site: String,
    pub generation: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum JiraCategory {
    New,
    Indeterminate,
    Done,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct JiraStatus {
    pub name: String,
    pub category: JiraCategory,
}

#[derive(Debug, Serialize)]
pub struct JiraRef {
    pub key: String,
    pub title: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JiraRow {
    pub key: String,
    pub title: String,
    pub status: JiraStatus,
    pub priority: Option<String>,
    pub issue_type: Option<String>,
    pub assignee: Option<String>,
    pub mine: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JiraPage {
    pub rows: Vec<JiraRow>,
    /// There are more than were read.
    pub more: bool,
    /// Nothing was ever assigned to the user, so no project is known.
    pub no_projects: bool,
    /// Only of the team, and only when a project is known.
    pub scope: Option<JiraScope>,
}

#[derive(Debug, Serialize)]
pub struct JiraComment {
    pub author: String,
    /// As Jira writes it. Not known of one that `acli` only gives in a list.
    pub created: Option<String>,
    pub body: String,
}

#[derive(Debug, Serialize)]
pub struct JiraSubtask {
    pub key: String,
    pub title: String,
    pub status: JiraStatus,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JiraIssue {
    pub key: String,
    pub title: String,
    pub status: JiraStatus,
    pub priority: Option<String>,
    pub issue_type: Option<String>,
    pub assignee: Option<String>,
    pub parent: Option<JiraRef>,
    pub reporter: Option<String>,
    pub updated: Option<String>,
    /// This and the comments are Markdown, see [`adf`].
    pub description: String,
    pub subtasks: Vec<JiraSubtask>,
    pub attachments: Vec<String>,
    /// The newest ones, from old to new.
    pub comments: Vec<JiraComment>,
}

/// The Jira that `acli` is logged in to. It is only asked what the page asks for.
#[derive(Default)]
pub struct Jira {
    runs: JiraRuns,
    prompts: Prompts,
    known: Mutex<Known>,
}

/// Since the last check.
#[derive(Default)]
struct Known {
    who: Option<Identity>,
    generation: u64,
    // Both have to be known before the issues of the team can be asked for. They
    // are nearly always the same, and take as long as the issues.
    own: Option<(Own, SystemTime)>,
    /// When Jira has refused to look for sprints. Not every one has them.
    no_sprints: Option<SystemTime>,
}

/// By a clock that goes on while the computer sleeps.
fn is_remembered(at: SystemTime) -> bool {
    at.elapsed().is_ok_and(|age| age < MEMORY)
}

impl Jira {
    /// Asks `acli` whose Jira it is. Another account ends what the page knows of
    /// the one before.
    pub fn check(&self, env: &LoginEnvironment, number: u64) -> Result<JiraContext, ErrorPayload> {
        let run = self.runs.begin(Lane::Connection, number);
        self.connect(&run, env)
    }

    fn connect(&self, run: &Run, env: &LoginEnvironment) -> Result<JiraContext, ErrorPayload> {
        let who = answers::identity(&self.ask(run, env, &["jira", "auth", "status"])?)?;
        let mut known = self.known.lock();
        // A newer check can have found another one meanwhile.
        run.proceed()?;
        let site = who.site.clone();
        if known.who.as_ref() != Some(&who) {
            *known = Known {
                who: Some(who),
                generation: known.generation + 1,
                own: None,
                no_sprints: None,
            };
        }
        Ok(JiraContext {
            site,
            generation: known.generation,
        })
    }

    /// What is known of this account, unless it is another one by now.
    fn known_of(&self, context: &JiraContext) -> Result<MutexGuard<'_, Known>, ErrorPayload> {
        let known = self.known.lock();
        let is_site = |who: &Identity| who.site == context.site;
        if known.generation == context.generation && known.who.as_ref().is_some_and(is_site) {
            return Ok(known);
        }
        let message = "acli is logged in to another Jira account by now";
        Err(error("JIRA_CONTEXT", message))
    }

    /// Nothing is read for another account, and nothing of it is shown for this
    /// one.
    fn expect(&self, context: &JiraContext) -> Result<(), ErrorPayload> {
        self.known_of(context).map(drop)
    }

    /// `force` is for a user who asks for it: a project can be new to them. Sprints
    /// are seldom new to a Jira, and it takes long to ask for them in vain.
    pub fn list(
        &self,
        env: &LoginEnvironment,
        context: &JiraContext,
        tab: JiraTab,
        force: bool,
        number: u64,
    ) -> Result<JiraPage, ErrorPayload> {
        let run = self.runs.begin(Lane::List, number);
        let mut known = self.known_of(context)?;
        if force {
            known.own = None;
        }
        drop(known);
        let page = match tab {
            JiraTab::Assigned => self.assigned(&run, env),
            JiraTab::Team => self.team(&run, env, context),
        }?;
        self.expect(context)?;
        Ok(page)
    }

    fn assigned(&self, run: &Run, env: &LoginEnvironment) -> Result<JiraPage, ErrorPayload> {
        let query = "assignee = currentUser() AND statusCategory != Done";
        self.page(run, env, query, |_| true)
    }

    /// Everybody's issues, in the projects in which the user has some.
    fn team(
        &self,
        run: &Run,
        env: &LoginEnvironment,
        context: &JiraContext,
    ) -> Result<JiraPage, ErrorPayload> {
        let known = self.known_of(context)?;
        let remembered = known.own.clone().filter(|(_, at)| is_remembered(*at));
        let has_no_sprints = known.no_sprints.is_some_and(is_remembered);
        drop(known);
        let (own, own_at) = match remembered {
            Some(remembered) => remembered,
            None => {
                let at = SystemTime::now();
                let query = "assignee = currentUser()";
                let own = self.search(run, env, query, "key,assignee", MAX_OWN)?;
                let Some(own) = answers::own(&own)? else {
                    return Ok(JiraPage {
                        rows: Vec::new(),
                        more: false,
                        no_projects: true,
                        scope: None,
                    });
                };
                (own, at)
            }
        };
        // In quotes, as a project can be called like a word of the query. There
        // are none in it: each comes from a key that was looked at.
        let projects = own.projects.join("\",\"");
        let read = |scope: JiraScope| {
            let which = match scope {
                JiraScope::Sprint => "sprint in openSprints()",
                JiraScope::Open => "statusCategory != Done",
            };
            let query = format!("project in (\"{projects}\") AND {which}");
            let page = self.page(run, env, &query, |id| id == Some(&own.account_id))?;
            Ok(JiraPage {
                scope: Some(scope),
                ..page
            })
        };
        let at = SystemTime::now();
        let page = if has_no_sprints {
            read(JiraScope::Open)
        } else {
            match read(JiraScope::Sprint) {
                Err(error) if answers::has_no_sprints(&error) => read(JiraScope::Open),
                answer => answer,
            }
        };
        let mut known = self.known_of(context)?;
        // A newer request can have forgotten it meanwhile, for a new project.
        run.proceed()?;
        match &page {
            Ok(page) => {
                known.own = Some((own, own_at));
                if !has_no_sprints {
                    known.no_sprints = (page.scope == Some(JiraScope::Open)).then_some(at);
                }
            }
            // A project can be gone, or hidden from the user by now.
            Err(error) if error.code == "JIRA_RESPONSE" => known.own = None,
            Err(_) => {}
        }
        page
    }

    fn page(
        &self,
        run: &Run,
        env: &LoginEnvironment,
        query: &str,
        is_mine: impl Fn(Option<&str>) -> bool,
    ) -> Result<JiraPage, ErrorPayload> {
        // One more shows that there are more.
        let found = self.search(run, env, query, ROW_FIELDS, MAX_ROWS + 1)?;
        let mut rows = answers::rows(&found, is_mine)?;
        let more = rows.len() > MAX_ROWS;
        rows.truncate(MAX_ROWS);
        Ok(JiraPage {
            rows,
            more,
            no_projects: false,
            scope: None,
        })
    }

    /// The issues that fit `query`, the last changed one first.
    fn search(
        &self,
        run: &Run,
        env: &LoginEnvironment,
        query: &str,
        fields: &str,
        limit: usize,
    ) -> Result<Vec<u8>, ErrorPayload> {
        let query = format!("{query} ORDER BY updated DESC");
        let limit = limit.to_string();
        let args = [
            &["jira", "workitem", "search", "--jql", &query][..],
            &[
                "--fields",
                fields,
                "--limit",
                &limit,
                "--paginate",
                "--json",
            ],
        ];
        self.ask(run, env, &args.concat())
    }

    pub fn issue(
        &self,
        env: &LoginEnvironment,
        context: &JiraContext,
        key: &str,
        number: u64,
    ) -> Result<JiraIssue, ErrorPayload> {
        checked_key(key)?;
        let run = self.runs.begin(Lane::Detail, number);
        self.expect(context)?;
        let view = ["jira", "workitem", "view", key];
        let view = [&view[..], &["--fields", ISSUE_FIELDS, "--json"]].concat();
        let read = answers::issue(&self.ask(&run, env, &view)?, key)?;
        let mut issue = read.issue;
        if read.lacks_comments {
            match self.newest_comments(&run, env, key) {
                Ok(comments) if comments.len() >= issue.comments.len() => issue.comments = comments,
                // Those that came are better than no issue.
                _ => run.proceed()?,
            }
        }
        self.expect(context)?;
        Ok(issue)
    }

    fn newest_comments(
        &self,
        run: &Run,
        env: &LoginEnvironment,
        key: &str,
    ) -> Result<Vec<JiraComment>, ErrorPayload> {
        let limit = MAX_COMMENTS.to_string();
        let list = ["jira", "workitem", "comment", "list", "--key", key];
        let newest = ["--order=-created", "--limit", &limit, "--json"];
        answers::newest_comments(&self.ask(run, env, &[&list[..], &newest].concat())?)
    }

    fn ask(
        &self,
        run: &Run,
        env: &LoginEnvironment,
        args: &[&str],
    ) -> Result<Vec<u8>, ErrorPayload> {
        answers::said(self.runs.execute(run, env, args)?)
    }

    /// Ends the requests with a number up to `through`, also those that come
    /// later. Can take a moment, as long as the system needs to start a program.
    pub fn cancel(&self, through: u64) {
        self.runs.cancel(through);
    }

    /// Before the app quits.
    pub fn close(&self) {
        self.runs.close();
        self.prompts.close();
    }
}

fn checked_key(key: &str) -> Result<(), ErrorPayload> {
    if valid_key(key) {
        return Ok(());
    }
    Err(error("JIRA_KEY", "this is not the key of an issue"))
}

fn error(code: &'static str, message: impl Into<String>) -> ErrorPayload {
    ErrorPayload {
        code,
        message: message.into(),
        details: None,
        recoverable: true,
    }
}

/// Null says the same as nothing at all.
fn or_nothing<'de, D: Deserializer<'de>, T: Deserialize<'de> + Default>(
    value: D,
) -> Result<T, D::Error> {
    Ok(Option::deserialize(value)?.unwrap_or_default())
}

/// The program of `tests/fixtures/jira_cli.rs` in the place of `acli`, `claude`
/// and `fish`. What it does is chosen by the variables that are described there.
#[cfg(test)]
mod stand_in {
    use std::collections::HashMap;
    use std::path::Path;
    use std::process::Command;
    use std::sync::OnceLock;
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    use tempfile::TempDir;

    use crate::pty::{process_started_at, LoginEnvironment};

    /// Only against waiting forever: a loaded computer can be slow.
    const PATIENCE: Duration = Duration::from_secs(40);

    /// Where they are. Built once for all tests.
    pub fn folder() -> &'static Path {
        static FOLDER: OnceLock<TempDir> = OnceLock::new();
        let folder = FOLDER.get_or_init(|| {
            let folder = tempfile::tempdir().unwrap();
            let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/jira_cli.rs");
            let program = |name: &str| {
                let name = format!("{name}{}", std::env::consts::EXE_SUFFIX);
                folder.path().join(name)
            };
            let compiler = std::env::var_os("RUSTC").unwrap_or_else(|| "rustc".into());
            let built = Command::new(compiler)
                .args(["--edition", "2021", "-o"])
                .args([&program("acli"), &source])
                .status()
                .unwrap();
            assert!(built.success());
            // Not copies: Linux starts no program that somebody still writes, and
            // other tests start theirs meanwhile.
            for name in ["claude", "fish"] {
                std::fs::hard_link(program("acli"), program(name)).unwrap();
            }
            folder
        });
        folder.path()
    }

    /// Something that happened to a call, in the order in which it did.
    #[derive(Debug)]
    pub struct Note {
        pub has_started: bool,
        pub process: i32,
        at: SystemTime,
        /// As `{:?}` writes them.
        pub args: String,
    }

    /// Where the calls of one test note what they do, and wait. Those that still
    /// wait end when it is dropped.
    pub struct Stage {
        folder: TempDir,
    }

    impl Note {
        /// Another program can get the number of one that has ended.
        fn is_running(&self) -> bool {
            // Not every system knows it better than to the second.
            let latest = self.at + Duration::from_secs(1);
            process_started_at(self.process).is_some_and(|began| began <= latest)
        }
    }

    impl Stage {
        pub fn new() -> Self {
            Self {
                folder: tempfile::tempdir().unwrap(),
            }
        }

        /// Of a terminal that finds the stand-in, which does what `set` says.
        pub fn env(&self, set: &[(&str, &str)]) -> LoginEnvironment {
            let mut env = HashMap::from([
                ("PATH".to_owned(), folder().display().to_string()),
                (
                    "JIRA_CLI_NOTES".to_owned(),
                    self.folder.path().display().to_string(),
                ),
            ]);
            // Without it Windows finds not all of its own libraries.
            if let Ok(root) = std::env::var("SystemRoot") {
                env.insert("SystemRoot".into(), root);
            }
            env.extend(
                set.iter()
                    .map(|(name, value)| ((*name).into(), (*value).into())),
            );
            LoginEnvironment::from_map(env)
        }

        /// Lets those go on that are held by `name`.
        pub fn release(&self, name: &str) {
            std::fs::write(self.folder.path().join(name), "").unwrap();
        }

        pub fn notes(&self) -> Vec<Note> {
            let calls = std::fs::read_to_string(self.folder.path().join("calls"));
            calls
                .unwrap_or_default()
                .split_inclusive('\n')
                // The last one can be on its way.
                .filter_map(|line| line.strip_suffix('\n'))
                .map(|line| {
                    let mut parts = line.splitn(4, ' ');
                    let mut next = || parts.next().unwrap();
                    Note {
                        has_started: next() == "started",
                        process: next().parse().unwrap(),
                        at: UNIX_EPOCH + Duration::from_millis(next().parse().unwrap()),
                        args: next().to_owned(),
                    }
                })
                .collect()
        }

        /// How often it was started with `arg` alone.
        pub fn starts(&self, arg: &str) -> usize {
            let args = format!("{:?}", [arg]);
            let is_start = |note: &&Note| note.has_started && note.args == args;
            self.notes().iter().filter(is_start).count()
        }

        pub fn wait_for_start(&self, arg: &str) {
            self.wait_until(arg, || self.starts(arg) > 0);
        }

        /// Of all that were started here, and of what they started.
        pub fn wait_for_the_end(&self) {
            self.wait_until("the end", || !self.notes().iter().any(Note::is_running));
        }

        pub fn wait_until(&self, what: &str, is_so: impl Fn() -> bool) {
            let started = Instant::now();
            while !is_so() {
                let notes = self.notes();
                assert!(started.elapsed() < PATIENCE, "{what}: {notes:?}");
                std::thread::sleep(Duration::from_millis(10));
            }
        }

        /// The most that ran at the same time.
        pub fn peak(&self) -> usize {
            let mut running = 0;
            let count = |note: Note| {
                running = if note.has_started {
                    running + 1
                } else {
                    running - 1
                };
                running
            };
            self.notes().into_iter().map(count).max().unwrap_or(0)
        }
    }
}

#[cfg(test)]
mod tests {
    use std::time::Instant;

    use serde_json::{json, Value};

    use super::stand_in::Stage;
    use super::*;

    const JIRA: (&str, &str) = ("JIRA_CLI_ANSWER", "jira");
    const ROW_FIELDS: &str = "key,summary,status,issuetype,priority,assignee";

    fn jira_env(stage: &Stage, set: &[(&str, &str)]) -> LoginEnvironment {
        stage.env(&[&[JIRA], set].concat())
    }

    /// The arguments of all calls, in the order in which they began.
    fn calls(stage: &Stage) -> Vec<String> {
        let notes = stage.notes().into_iter().filter(|note| note.has_started);
        notes.map(|note| note.args).collect()
    }

    fn search(query: &str, fields: &str, limit: &str) -> String {
        let query = format!("{query} ORDER BY updated DESC");
        let args = [
            "jira",
            "workitem",
            "search",
            "--jql",
            &query,
            "--fields",
            fields,
            "--limit",
            limit,
            "--paginate",
            "--json",
        ];
        format!("{args:?}")
    }

    fn code<T>(outcome: Result<T, ErrorPayload>) -> &'static str {
        outcome.err().unwrap().code
    }

    #[test]
    fn reads_scope_and_overflow() {
        let stage = Stage::new();
        let jira = Jira::default();
        let env = |issues: &str| jira_env(&stage, &[("JIRA_CLI_ISSUES", issues)]);
        let context = jira.check(&env("0"), 1).unwrap();
        assert_eq!(context.site, "https://example.atlassian.net");
        assert_eq!(calls(&stage), [r#"["jira", "auth", "status"]"#]);

        let page = jira.list(&env("250"), &context, JiraTab::Assigned, false, 2);
        let page = page.unwrap();
        assert_eq!(page.rows.len(), 200);
        assert!(page.more && !page.no_projects);
        assert!(page.rows.iter().all(|row| row.mine));
        let keys: Vec<_> = page.rows.iter().take(4).map(|row| &row.key).collect();
        assert_eq!(keys, ["ABC-1", "ABC-2", "DEF-3", "ABC-5"]);
        let unfinished = "assignee = currentUser() AND statusCategory != Done";
        assert_eq!(calls(&stage)[1..], [search(unfinished, ROW_FIELDS, "201")]);

        let page = jira.list(&env("200"), &context, JiraTab::Assigned, false, 3);
        let page = page.unwrap();
        assert_eq!((page.rows.len(), page.more), (200, false));

        // Everybody's issues, in the projects of the user's own ones.
        let before = calls(&stage).len();
        let page = jira
            .list(&env("6"), &context, JiraTab::Team, false, 4)
            .unwrap();
        assert_eq!(page.scope, Some(JiraScope::Sprint));
        let sprint = r#"project in ("ABC","DEF") AND sprint in openSprints()"#;
        assert_eq!(
            calls(&stage)[before..],
            [
                search("assignee = currentUser()", "key,assignee", "100"),
                search(sprint, ROW_FIELDS, "201"),
            ]
        );
        assert_eq!((page.rows.len(), page.more), (6, false));
        // Another person has the same name.
        let row = |index: usize| (page.rows[index].assignee.as_deref(), page.rows[index].mine);
        assert_eq!(row(0), (Some("Ada Example"), true));
        assert_eq!(row(1), (Some("Ada Example"), false));
        assert_eq!(row(2), (None, false));

        let before = calls(&stage).len();
        let empty = jira
            .list(&env("0"), &context, JiraTab::Team, true, 5)
            .unwrap();
        let searches = calls(&stage).len() - before;
        assert!(empty.no_projects && searches == 1);
        assert!(empty.rows.is_empty() && !empty.more);
        let none = jira.list(&env("0"), &context, JiraTab::Assigned, false, 6);
        let none = none.unwrap();
        assert!(none.rows.is_empty() && !none.no_projects);
    }

    #[test]
    fn shows_the_open_work_where_jira_has_no_sprints() {
        let of = |rest: &str| {
            let query = format!(r#"project in ("ABC","DEF") AND {rest}"#);
            search(&query, ROW_FIELDS, "201")
        };
        let all = [
            search("assignee = currentUser()", "key,assignee", "100"),
            of("sprint in openSprints()"),
            of("statusCategory != Done"),
        ];
        for language in ["", ",turkish"] {
            let stage = Stage::new();
            let jira = Jira::default();
            let fails = format!("sprint{language}");
            let env = |more: &[(&str, &str)]| {
                let fails = [("JIRA_CLI_FAILS", fails.as_str())];
                jira_env(&stage, &[&fails, more].concat())
            };
            let context = jira.check(&env(&[]), 1).unwrap();
            let read = |env: &LoginEnvironment, context: &JiraContext, force, number: u64| {
                let before = calls(&stage).len();
                let page = jira.list(env, context, JiraTab::Team, force, number);
                (page.unwrap(), calls(&stage).split_off(before))
            };
            let asked = |env: &LoginEnvironment, context: &JiraContext, number: u64| {
                read(env, context, false, number)
            };
            let (page, first) = asked(&env(&[("JIRA_CLI_ISSUES", "250")]), &context, 2);
            assert_eq!(page.scope, Some(JiraScope::Open));
            assert_eq!((page.rows.len(), page.more), (200, true));
            assert!(page.rows[0].mine && !page.rows[1].mine);
            assert_eq!(first, all);

            // It is not asked again what was refused, but for another account.
            let (page, second) = asked(&env(&[]), &context, 3);
            assert_eq!(page.scope, Some(JiraScope::Open));
            assert_eq!(second, all[2..]);
            // To ask takes long, and sprints are not what a user refreshes for.
            let (_, forced) = read(&env(&[]), &context, true, 3);
            assert_eq!(forced, [&all[..1], &all[2..]].concat());
            // But not for longer because of that.
            let since = jira.known.lock().no_sprints.unwrap();
            let nearly = since - Duration::from_secs(9 * 60);
            jira.known.lock().no_sprints = Some(nearly);
            assert_eq!(asked(&env(&[]), &context, 3).1, all[2..]);
            assert_eq!(jira.known.lock().no_sprints, Some(nearly));
            jira.known.lock().no_sprints = Some(nearly - Duration::from_secs(61));
            assert_eq!(asked(&env(&[]), &context, 3).1, all[1..]);
            assert_eq!(asked(&env(&[]), &context, 3).1, all[2..]);
            let bob = env(&[("JIRA_CLI_EMAIL", "bob@example.com")]);
            let context = jira.check(&bob, 4).unwrap();
            let (_, third) = asked(&bob, &context, 5);
            assert_eq!(third, all);
        }
    }

    #[test]
    fn remembers_for_a_while_where_the_user_works() {
        let stage = Stage::new();
        let jira = Jira::default();
        let of = |email: &str| jira_env(&stage, &[("JIRA_CLI_EMAIL", email)]);
        let numbers = std::cell::Cell::new(0);
        let next = || {
            numbers.set(numbers.get() + 1);
            numbers.get()
        };
        let sprint = r#"project in ("ABC","DEF") AND sprint in openSprints()"#;
        let all = [
            search("assignee = currentUser()", "key,assignee", "100"),
            search(sprint, ROW_FIELDS, "201"),
        ];
        let issues = &all[1..];
        let read = |env: &LoginEnvironment, context: &JiraContext, force: bool| {
            let before = calls(&stage).len();
            let page = jira.list(env, context, JiraTab::Team, force, next());
            let rows = page.unwrap().rows;
            assert!(rows[0].mine && !rows[1].mine);
            calls(&stage).split_off(before)
        };
        let since = || jira.known.lock().own.as_ref().unwrap().1;
        let shift = |to: SystemTime| jira.known.lock().own.as_mut().unwrap().1 = to;

        let ada = of("ada@example.com");
        let context = jira.check(&ada, next()).unwrap();
        assert_eq!(read(&ada, &context, false), all);
        let nearly = since() - Duration::from_secs(9 * 60);
        shift(nearly);
        assert_eq!(read(&ada, &context, false), *issues);
        // Reading it does not make it any newer.
        assert_eq!(since(), nearly);
        shift(nearly - Duration::from_secs(61));
        assert_eq!(read(&ada, &context, false), all);
        // The clock was set back.
        shift(since() + Duration::from_secs(3600));
        assert_eq!(read(&ada, &context, false), all);

        // The user wants to see what is new, in whichever tab.
        assert_eq!(read(&ada, &context, true), all);
        assert_eq!(read(&ada, &context, false), *issues);
        let assigned = jira.list(&ada, &context, JiraTab::Assigned, true, next());
        assigned.unwrap();
        assert_eq!(read(&ada, &context, false), all);

        // The same account does not lose it by a check, another one does.
        assert_eq!(jira.check(&ada, next()).unwrap(), context);
        assert_eq!(read(&ada, &context, false), *issues);
        let bob = of("bob@example.com");
        let context = jira.check(&bob, next()).unwrap();
        assert_eq!(read(&bob, &context, false), all);
    }

    /// One can be deleted, or hidden from the user.
    #[test]
    fn forgets_projects_that_jira_refuses() {
        let stage = Stage::new();
        let jira = Jira::default();
        let env = |fails: &str| jira_env(&stage, &[("JIRA_CLI_FAILS", fails)]);
        let context = jira.check(&env(""), 1).unwrap();
        let read = |fails: &str, number: u64| {
            let before = calls(&stage).len();
            let page = jira.list(&env(fails), &context, JiraTab::Team, false, number);
            let searches = calls(&stage).len() - before;
            (page.err().map(|error| error.code), searches)
        };
        assert_eq!(read("", 2), (None, 2));
        // That says nothing about them.
        assert_eq!(read("network", 3), (Some("JIRA_NETWORK"), 1));
        assert_eq!(read("", 4), (None, 1));
        assert_eq!(read("projects", 5), (Some("JIRA_RESPONSE"), 1));
        assert_eq!(read("", 6), (None, 2));
    }

    #[test]
    fn takes_only_the_lack_of_sprints_for_that() {
        let stage = Stage::new();
        let jira = Jira::default();
        let context = jira.check(&jira_env(&stage, &[]), 1).unwrap();
        for fails in ["projects", "projects,turkish"] {
            let env = jira_env(&stage, &[("JIRA_CLI_FAILS", fails)]);
            let before = calls(&stage).len();
            assert_eq!(
                code(jira.list(&env, &context, JiraTab::Team, false, 2)),
                "JIRA_RESPONSE"
            );
            assert_eq!(calls(&stage).len() - before, 2);
        }
    }

    #[test]
    fn account_change_invalidates_context() {
        let stage = Stage::new();
        let jira = Jira::default();
        let of = |site: &str, email: &str| {
            jira_env(
                &stage,
                &[("JIRA_CLI_SITE", site), ("JIRA_CLI_EMAIL", email)],
            )
        };
        let ada = of("example.atlassian.net", "ada@example.com");
        let nobody = JiraContext {
            site: "https://example.atlassian.net".into(),
            generation: 0,
        };
        let early = jira.list(&ada, &nobody, JiraTab::Assigned, false, 1);
        assert_eq!(code(early), "JIRA_CONTEXT");

        let before = jira.check(&ada, 2).unwrap();
        assert_eq!(jira.check(&ada, 3).unwrap(), before);
        // Who it is stays known without a connection.
        let gone = jira_env(&stage, &[("JIRA_CLI_FAILS", "login")]);
        assert_eq!(code(jira.check(&gone, 4)), "JIRA_AUTH");
        assert_eq!(jira.check(&ada, 5).unwrap(), before);

        let bob = of("example.atlassian.net", "bob@example.com");
        let after = jira.check(&bob, 6).unwrap();
        assert_ne!(before.generation, after.generation);
        assert_eq!(before.site, after.site);
        let elsewhere = jira.check(&of("other.atlassian.net", "bob@example.com"), 7);
        let elsewhere = elsewhere.unwrap();
        assert_ne!(after.generation, elsewhere.generation);
        assert_eq!(elsewhere.site, "https://other.atlassian.net");
        assert_ne!(jira.check(&ada, 8).unwrap(), before);

        let asked = calls(&stage).len();
        for old in [before, after, elsewhere] {
            let list = jira.list(&ada, &old, JiraTab::Assigned, false, 9);
            assert_eq!(code(list), "JIRA_CONTEXT");
            assert_eq!(code(jira.issue(&ada, &old, "ABC-1", 9)), "JIRA_CONTEXT");
        }
        assert_eq!(calls(&stage).len(), asked);
    }

    #[test]
    fn does_not_show_what_was_read_while_the_account_changed() {
        let stage = Stage::new();
        let jira = &Jira::default();
        let env = &jira_env(&stage, &[]);
        let context = &jira.check(env, 1).unwrap();
        std::thread::scope(|scope| {
            let held = jira_env(&stage, &[("JIRA_CLI_HOLD", "list")]);
            let list = scope.spawn(move || jira.list(&held, context, JiraTab::Assigned, false, 2));
            stage.wait_until("the list", || calls(&stage).len() == 2);
            let bob = jira_env(&stage, &[("JIRA_CLI_EMAIL", "bob@example.com")]);
            jira.check(&bob, 3).unwrap();
            stage.release("list");
            assert_eq!(code(list.join().unwrap()), "JIRA_CONTEXT");
        });
    }

    #[test]
    fn asks_nothing_more_after_a_cancel() {
        let stage = Stage::new();
        let jira = &Jira::default();
        let env = &jira_env(&stage, &[]);
        let context = &jira.check(env, 1).unwrap();
        std::thread::scope(|scope| {
            let held = jira_env(&stage, &[("JIRA_CLI_HOLD", "own")]);
            let list = scope.spawn(move || jira.list(&held, context, JiraTab::Team, false, 2));
            stage.wait_until("the own issues", || calls(&stage).len() == 2);
            jira.cancel(4);
            assert_eq!(code(list.join().unwrap()), "JIRA_CANCELLED");
        });
        assert_eq!(code(jira.issue(env, context, "ABC-1", 3)), "JIRA_CANCELLED");
        assert_eq!(code(jira.check(env, 4)), "JIRA_CANCELLED");
        jira.check(env, 5).unwrap();
        jira.close();
        assert_eq!(code(jira.check(env, 6)), "JIRA_CANCELLED");
        assert_eq!(calls(&stage).len(), 3);
    }

    #[test]
    fn reads_an_issue_in_one_call() {
        let stage = Stage::new();
        let jira = Jira::default();
        let env = |more: &[(&str, &str)]| jira_env(&stage, more);
        let context = jira.check(&env(&[]), 1).unwrap();
        let read = |env: &LoginEnvironment, number: u64| {
            let issue = jira.issue(env, &context, "ABC-1", number);
            (issue, calls(&stage).last().cloned().unwrap())
        };

        let (issue, call) = read(&env(&[]), 2);
        let fields = "key,summary,status,issuetype,priority,assignee,parent,reporter,\
                      description,subtasks,attachment,updated,comment";
        let view = [
            "jira", "workitem", "view", "ABC-1", "--fields", fields, "--json",
        ];
        assert_eq!(call, format!("{view:?}"));
        assert_eq!(calls(&stage).len(), 2);
        let done = json!({ "name": "Done", "category": "done" });
        let doing = json!({ "name": "In Progress", "category": "indeterminate" });
        let comment = |number: u8| {
            let created = format!("2026-12-0{}T10:00:00.000+0300", number + 1);
            let body = format!("Comment {number}");
            json!({ "author": "Ada Example", "created": created, "body": body })
        };
        assert_eq!(
            serde_json::to_value(issue.unwrap()).unwrap(),
            json!({
                "key": "ABC-1",
                "title": "Title of ABC-1",
                "status": doing,
                "priority": "Medium",
                "issueType": "Task",
                "assignee": "Ada Example",
                "parent": { "key": "ABC-900", "title": "The parent" },
                "reporter": "Ada Example",
                "updated": "2026-12-28T10:00:00.000+0300",
                "description": "What to do.\n\n| Field | Kind |\n| --- | --- |\n\
                                | name | text |\n\n[[jira:unsupported]]",
                "subtasks": [{ "key": "ABC-901", "title": "A part", "status": done }],
                "attachments": ["plan.pdf"],
                "comments": [comment(1), comment(2)],
            })
        );

        let bodies = |issue: Result<JiraIssue, ErrorPayload>| {
            let comments = issue.unwrap().comments.into_iter();
            comments
                .map(|comment| (comment.body, comment.created.is_some()))
                .collect::<Vec<_>>()
        };
        let expected = |numbers: std::ops::RangeInclusive<u8>, has_date: bool| {
            let comments = numbers.map(|number| (format!("Comment {number}"), has_date));
            comments.collect::<Vec<_>>()
        };
        let (issue, _) = read(&env(&[("JIRA_CLI_COMMENTS", "25,25")]), 3);
        let comments = bodies(issue);
        let comment_count = comments.len();
        assert_eq!(comment_count, 20);
        assert_eq!(comments, expected(6..=25, true));
        assert_eq!(calls(&stage).len(), 3);

        // Only the oldest ones came. The others have no date.
        let many = ("JIRA_CLI_COMMENTS", "3,30");
        let (issue, call) = read(&env(&[many]), 4);
        let list = [
            "jira",
            "workitem",
            "comment",
            "list",
            "--key",
            "ABC-1",
            "--order=-created",
            "--limit",
            "20",
            "--json",
        ];
        assert_eq!(call, format!("{list:?}"));
        assert_eq!(bodies(issue), expected(11..=30, false));
        assert_eq!(calls(&stage).len(), 5);
        let (issue, _) = read(&env(&[many, ("JIRA_CLI_FAILS", "comments")]), 5);
        assert_eq!(bodies(issue), expected(1..=3, true));
    }

    #[test]
    fn tells_causes_apart() {
        let stage = Stage::new();
        let jira = Jira::default();
        let context = jira.check(&jira_env(&stage, &[]), 1).unwrap();
        let fails = |what: &str| jira_env(&stage, &[("JIRA_CLI_FAILS", what)]);
        for (what, code) in [("login", "JIRA_AUTH"), ("network", "JIRA_NETWORK")] {
            let env = fails(what);
            let issue = jira.issue(&env, &context, "ABC-1", 2).err();
            let check = jira.check(&env, 2).err();
            let list = |tab| jira.list(&env, &context, tab, false, 2).err();
            for error in [issue, check, list(JiraTab::Assigned), list(JiraTab::Team)] {
                assert_eq!(error.unwrap().code, code);
            }
        }
        // One issue that is not there says nothing about the login.
        for (what, sentence) in [
            (
                "issue",
                "Issue does not exist or you do not have permission to see it.",
            ),
            (
                "issue,turkish",
                "Böyle bir iş yok ya da bu işi görme izniniz yok.",
            ),
        ] {
            let error = jira
                .issue(&fails(what), &context, "ABC-1", 3)
                .err()
                .unwrap();
            assert_eq!(
                (error.code, error.message.as_str()),
                ("JIRA_RESPONSE", sentence)
            );
            assert_eq!(error.details, None);
        }
        let old = stage.env(&[("JIRA_CLI_ANSWER", "malformed")]);
        assert_eq!(code(jira.check(&old, 4)), "JIRA_RESPONSE");
        let malformed = jira.list(&old, &context, JiraTab::Assigned, false, 4);
        assert_eq!(malformed.unwrap_err().code, "JIRA_RESPONSE");
        assert_eq!(
            code(jira.issue(&old, &context, "ABC-1", 4)),
            "JIRA_RESPONSE"
        );
        // Nothing at all is not an empty list.
        let silent = jira.list(&stage.env(&[]), &context, JiraTab::Assigned, false, 5);
        assert_eq!(code(silent), "JIRA_RESPONSE");
    }

    #[test]
    fn asks_only_for_what_is_a_key() {
        let stage = Stage::new();
        let jira = Jira::default();
        let env = jira_env(&stage, &[]);
        let context = jira.check(&env, 1).unwrap();
        let before = calls(&stage).len();
        for key in ["", "abc-1", "--web", "ABC-1,ABC-2", "ABC-1 --json"] {
            assert_eq!(code(jira.issue(&env, &context, key, 2)), "JIRA_KEY");
        }
        let invalid_key_spawns = calls(&stage).len() - before;
        assert_eq!(invalid_key_spawns, 0);
    }

    /// As `src/lib/tauri/jira.ts` has them.
    #[test]
    fn speaks_as_the_page_does() {
        let page = JiraPage {
            rows: Vec::new(),
            more: false,
            no_projects: true,
            scope: None,
        };
        let page = serde_json::to_value(page).unwrap();
        assert_eq!(
            page,
            json!({ "rows": [], "more": false, "noProjects": true, "scope": null })
        );
        let tab = |name: &str| serde_json::from_value::<JiraTab>(json!(name)).unwrap();
        assert_eq!(
            [tab("assigned"), tab("team")],
            [JiraTab::Assigned, JiraTab::Team]
        );
        let context: Value = json!({ "site": "https://example.atlassian.net", "generation": 3 });
        let read: JiraContext = serde_json::from_value(context.clone()).unwrap();
        assert_eq!(serde_json::to_value(read).unwrap(), context);
    }

    /// Run it by name, with `--nocapture`, after a change of `acli`. It only
    /// reads, and tells numbers and codes: never what is in that Jira.
    #[test]
    #[ignore = "needs acli with a login"]
    fn reads_a_real_jira() {
        fn verdict<T>(outcome: Result<T, ErrorPayload>) -> Option<T> {
            match outcome {
                Ok(read) => Some(read),
                Err(error) => {
                    println!("  FAIL {}", error.code);
                    None
                }
            }
        }
        let env = &crate::pty::capture_login_environment();
        let jira = Jira::default();
        println!("check");
        let Some(context) = verdict(jira.check(env, 1)) else {
            return;
        };
        println!("  PASS");
        let mut keys = Vec::new();
        for (tab, number) in [
            (JiraTab::Assigned, 2),
            (JiraTab::Team, 3),
            // Faster, as the projects are known by now.
            (JiraTab::Team, 4),
        ] {
            println!("{tab:?}");
            let began = Instant::now();
            let page = verdict(jira.list(env, &context, tab, false, number));
            println!("  after {} ms", began.elapsed().as_millis());
            let Some(JiraPage {
                rows, more, scope, ..
            }) = page
            else {
                continue;
            };
            let mine = rows.iter().filter(|row| row.mine).count();
            let count = rows.len();
            println!("  PASS rows {count} mine {mine} more {more} scope {scope:?}");
            if number < 4 {
                keys.extend(rows.into_iter().map(|row| row.key).take(5));
            }
        }
        println!("issues");
        for (number, key) in (5..).zip(keys) {
            let Some(issue) = verdict(jira.issue(env, &context, &key, number)) else {
                continue;
            };
            let comments = &issue.comments;
            let dated = comments.iter().filter(|one| one.created.is_some());
            let bodies = comments.iter().map(|comment| comment.body.as_str());
            let texts: Vec<_> = bodies.chain([issue.description.as_str()]).collect();
            let count = |line: &str| {
                let lines = texts.iter().flat_map(|text| text.lines());
                lines.filter(|one| one.trim().starts_with(line)).count()
            };
            println!(
                "  PASS comments {} with a date {} markers {} tables {} characters {}",
                comments.len(),
                dated.count(),
                count("[[jira:unsupported]]"),
                count("| --- |"),
                texts.iter().map(|text| text.len()).sum::<usize>(),
            );
        }
    }
}
