//! Reads the user's Jira through Atlassian's own `acli`, which keeps the login.
//! Terminus sees no password or key.

mod adf;
mod answers;
mod dates;
mod run;
mod start;

use std::collections::{HashMap, HashSet};
use std::time::{Duration, SystemTime};

use parking_lot::{Mutex, MutexGuard};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::json;

use crate::pty::LoginEnvironment;
use crate::ErrorPayload;
use answers::{Identity, Own, MAX_COMMENTS};
use run::{valid_key, JiraRuns, Lane, Run};
use start::Prompts;
pub use start::{can_start, clean_prompts, launch, project_is_gone, PROMPT_LIFE};

/// More are not shown.
const MAX_ROWS: usize = 200;
/// Of the user's own issues, to know in which projects they work.
const MAX_OWN: usize = 100;
/// Of a project, to know which statuses there are. `acli` cannot list them.
const MAX_WITH_STATUS: usize = 100;
/// The issues that a terminal can be about, whose titles are read together.
const MAX_TITLES: usize = 5;
/// How long it is remembered in which projects that is, and whether Jira has
/// sprints.
const MEMORY: Duration = Duration::from_secs(10 * 60);
const ROW_FIELDS: &str = "key,summary,status,issuetype,priority,assignee";
const TITLE_FIELDS: &str = "key,summary";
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

/// Whose Jira it is. Each time that another account is logged in there is another
/// `generation`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct JiraContext {
    pub site: String,
    pub generation: u64,
    /// The same one whenever this account is logged in, until the app quits.
    pub account: usize,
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
    /// Whether it is the user's own. Not known before a list was read.
    pub mine: Option<bool>,
    pub parent: Option<JiraRef>,
    pub reporter: Option<String>,
    pub updated: Option<String>,
    /// This and the comments are Markdown, see [`adf`].
    pub description: String,
    pub subtasks: Vec<JiraSubtask>,
    pub attachments: Vec<String>,
    /// The newest ones, from old to new.
    pub comments: Vec<JiraComment>,
    /// Newer ones than these could not be read.
    pub lacks_comments: bool,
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
    /// By the user's own issues. Not forgotten with `own`: that is about their
    /// projects.
    me: Option<String>,
    // Both have to be known before the issues of the team can be asked for. They
    // are nearly always the same, and take as long as the issues.
    own: Option<(Own, SystemTime)>,
    /// When Jira has refused to look for sprints. Not every one has them.
    no_sprints: Option<SystemTime>,
    /// Of each project, as far as its issues have them.
    statuses: HashMap<String, Vec<JiraStatus>>,
    /// All that were logged in so far.
    accounts: Vec<Identity>,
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
        let account = known.accounts.iter().position(|known| *known == who);
        let account = account.unwrap_or_else(|| {
            known.accounts.push(who.clone());
            known.accounts.len() - 1
        });
        if known.who.as_ref() != Some(&who) {
            *known = Known {
                who: Some(who),
                generation: known.generation + 1,
                accounts: std::mem::take(&mut known.accounts),
                ..Known::default()
            };
        }
        Ok(JiraContext {
            site,
            generation: known.generation,
            account,
        })
    }

    /// What is known of this account, unless it is another one by now.
    fn known_of(&self, context: &JiraContext) -> Result<MutexGuard<'_, Known>, ErrorPayload> {
        let known = self.known.lock();
        let is_site = |who: &Identity| who.site == context.site;
        if known.generation == context.generation && known.who.as_ref().is_some_and(is_site) {
            return Ok(known);
        }
        Err(another_account())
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
            JiraTab::Assigned => self.assigned(&run, env, context),
            JiraTab::Team => self.team(&run, env, context),
        }?;
        self.expect(context)?;
        Ok(page)
    }

    fn assigned(
        &self,
        run: &Run,
        env: &LoginEnvironment,
        context: &JiraContext,
    ) -> Result<JiraPage, ErrorPayload> {
        let query = "assignee = currentUser() AND statusCategory != Done";
        let mut accounts = HashSet::new();
        let page = self.page(run, env, query, |id| {
            accounts.insert(id.map(str::to_owned));
            true
        })?;
        // One that somebody else has got just now can still be found. Then it is
        // not known which of them is the user.
        let mut accounts = accounts.into_iter();
        if let (Some(Some(me)), None) = (accounts.next(), accounts.next()) {
            self.known_of(context)?.me = Some(me);
        }
        Ok(page)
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
        known.me = Some(own.account_id.clone());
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
        is_mine: impl FnMut(Option<&str>) -> bool,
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

    /// The titles of these issues, in the order of `keys`. Those that Jira does not
    /// have, or does not show to the user, are missing.
    pub fn titles(
        &self,
        env: &LoginEnvironment,
        context: &JiraContext,
        keys: &[String],
        number: u64,
    ) -> Result<Vec<JiraRef>, ErrorPayload> {
        keys.iter().try_for_each(|key| checked_key(key))?;
        if keys.len() > MAX_TITLES {
            return Err(error("JIRA_KEY", "these are too many issues"));
        }
        let run = self.runs.begin(Lane::Titles, number);
        self.expect(context)?;
        if keys.is_empty() {
            return Ok(Vec::new());
        }
        let query = format!("key in (\"{}\")", keys.join("\",\""));
        let mut found = match self.search(&run, env, &query, TITLE_FIELDS, MAX_TITLES) {
            Ok(said) => answers::titles(&said)?,
            // It has none of them. That can also be said when it lacks only one.
            Err(error) if answers::may_be_missing(&error) => {
                let mut found = Vec::new();
                for key in keys {
                    match self.view(&run, env, key, TITLE_FIELDS) {
                        Ok(said) => found.push(answers::title(&said)?),
                        Err(error) if answers::may_be_missing(&error) => {}
                        Err(error) => return Err(error),
                    }
                }
                found
            }
            Err(error) => return Err(error),
        };
        self.expect(context)?;
        let place = |of: &JiraRef| keys.iter().position(|key| *key == of.key);
        // One that was moved to another project has another key now.
        found.retain(|of| place(of).is_some());
        found.sort_by_key(place);
        Ok(found)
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
        let me = self.known_of(context)?.me.clone();
        let said = self.view(&run, env, key, ISSUE_FIELDS)?;
        let mut issue = answers::issue(&said, key, me.as_deref())?;
        if issue.lacks_comments {
            match self.newest_comments(&run, env, key) {
                Ok(comments) if comments.len() >= issue.comments.len() => {
                    issue.comments = comments;
                    issue.lacks_comments = false;
                }
                // Those that came are better than no issue.
                _ => run.proceed()?,
            }
        }
        self.expect(context)?;
        Ok(issue)
    }

    fn view(
        &self,
        run: &Run,
        env: &LoginEnvironment,
        key: &str,
        fields: &str,
    ) -> Result<Vec<u8>, ErrorPayload> {
        let args = ["jira", "workitem", "view", key, "--fields", fields];
        self.ask(run, env, &[&args[..], &["--json"]].concat())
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

    /// The statuses of the project of `key`, asked once for each account.
    pub fn statuses(
        &self,
        env: &LoginEnvironment,
        context: &JiraContext,
        key: &str,
        number: u64,
    ) -> Result<Vec<JiraStatus>, ErrorPayload> {
        checked_key(key)?;
        let project = project_of(key);
        let known = self.known_of(context)?.statuses.get(project).cloned();
        if let Some(statuses) = known {
            return Ok(statuses);
        }
        let run = self.runs.begin(Lane::Status, number);
        let query = format!("project = \"{project}\"");
        let found = self.search(&run, env, &query, "key,status", MAX_WITH_STATUS)?;
        let statuses = answers::statuses(&found)?;
        let mut known = self.known_of(context)?;
        if !statuses.is_empty() {
            known.statuses.insert(project.to_owned(), statuses.clone());
        }
        Ok(statuses)
    }

    /// Gives an issue another status, which the user has confirmed. It is sent at
    /// most once. After that the issue itself decides, and only three things come
    /// back: the status that it has now, `JIRA_REFUSED` when it has another one and
    /// Jira has said why, or else `JIRA_UNCONFIRMED`. That sentence of Jira is in the
    /// details, also when the issue could not be read; a refusal has the status there,
    /// too, as what the page shows can be older. Closing the view does not end it, but
    /// then the issue is not looked at any more.
    pub fn change(
        &self,
        env: &LoginEnvironment,
        context: &JiraContext,
        key: &str,
        status: &str,
        number: u64,
    ) -> Result<JiraStatus, ErrorPayload> {
        checked_key(key)?;
        self.expect_status(context, key, status)?;
        let change = self.runs.begin_change(number)?;
        // Any terminal can have logged `acli` in to another account meanwhile.
        self.expect_login(&change, env, context)?;
        let transition = ["jira", "workitem", "transition", "--key", key];
        let transition = [&transition[..], &["--status", status, "--yes", "--json"]].concat();
        let said = change.send(env, &transition);
        let refusal = said.ok().as_ref().and_then(answers::refusal);
        let read = || {
            // Time has passed, and another Jira can have an issue with this key, too.
            self.expect_login(&change, env, context)?;
            let found = answers::status(&self.view(&change, env, key, "key,status")?, key)?;
            self.expect(context)?;
            Ok::<_, ErrorPayload>(found)
        };
        let (code, message, present) = match (read(), &refusal) {
            (Ok(found), _) if found.name == status => return Ok(found),
            (Ok(found), Some(_)) => (
                "JIRA_REFUSED",
                "Jira has not changed the status",
                Some(found),
            ),
            _ => (
                "JIRA_UNCONFIRMED",
                "it is not known whether Jira has changed the status",
                None,
            ),
        };
        Err(ErrorPayload {
            details: refusal.map(|sentence| json!({ "sentence": sentence, "status": present })),
            ..error(code, message)
        })
    }

    /// Only one that the user could choose is sent, and nothing that `acli` could
    /// take for something else.
    fn expect_status(
        &self,
        context: &JiraContext,
        key: &str,
        status: &str,
    ) -> Result<(), ErrorPayload> {
        let known = self.known_of(context)?;
        let statuses = known.statuses.get(project_of(key));
        let is_known = statuses.is_some_and(|all| all.iter().any(|one| one.name == status));
        let is_plain = !status.trim().is_empty()
            && !status.starts_with('-')
            && !status.contains(answers::is_invisible);
        if is_known && is_plain {
            return Ok(());
        }
        Err(error("JIRA_STATUS", "this status cannot be sent"))
    }

    /// Asks `acli` again who is logged in.
    fn expect_login(
        &self,
        run: &Run,
        env: &LoginEnvironment,
        context: &JiraContext,
    ) -> Result<(), ErrorPayload> {
        if self.connect(run, env)? != *context {
            return Err(another_account());
        }
        Ok(())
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

    /// Before the app quits. Takes a few seconds at most, and only when a status is
    /// being changed just then.
    pub fn close(&self) {
        self.prompts.close();
        self.runs.close();
    }

    /// Before the app is ended in another way, with the same patience.
    pub fn let_change_be_sent(&self) {
        self.runs.let_change_be_sent();
    }
}

fn checked_key(key: &str) -> Result<(), ErrorPayload> {
    if valid_key(key) {
        return Ok(());
    }
    Err(error("JIRA_KEY", "this is not the key of an issue"))
}

/// Of an issue with this key.
fn project_of(key: &str) -> &str {
    key.split('-').next().unwrap_or_default()
}

fn another_account() -> ErrorPayload {
    let message = "acli is logged in to another Jira account by now";
    error("JIRA_CONTEXT", message)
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
            self.write(name, "");
        }

        pub fn write(&self, name: &str, text: &str) {
            // Under another name first, so that nobody reads a part of it.
            let folder = self.folder.path();
            std::fs::write(folder.join("new"), text).unwrap();
            std::fs::rename(folder.join("new"), folder.join(name)).unwrap();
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

    fn title_query(keys: &str) -> String {
        search(&format!("key in ({keys})"), "key,summary", "5")
    }

    fn titled(refs: Vec<JiraRef>) -> Vec<(String, String)> {
        refs.into_iter().map(|of| (of.key, of.title)).collect()
    }

    fn keys(of: &[&str]) -> Vec<String> {
        of.iter().map(|key| (*key).to_owned()).collect()
    }

    #[test]
    fn titles_come_in_the_order_of_the_keys() {
        let stage = Stage::new();
        let jira = Jira::default();
        let env = jira_env(&stage, &[("JIRA_CLI_GONE", "ABC-9")]);
        let context = jira.check(&env, 1).unwrap();
        let asked = keys(&["DEF-3", "ABC-9", "ABC-1"]);
        let found = jira.titles(&env, &context, &asked, 2).unwrap();
        let title = |key: &str| (key.to_owned(), format!("Title of {key}"));
        assert_eq!(titled(found), [title("DEF-3"), title("ABC-1")]);
        let query = title_query(r#""DEF-3","ABC-9","ABC-1""#);
        assert_eq!(calls(&stage)[1..], [query]);
        assert!(jira.titles(&env, &context, &[], 3).unwrap().is_empty());
        assert_eq!(calls(&stage).len(), 2);
    }

    /// Jira does so when it has none of them, and can do so for one alone.
    #[test]
    fn one_unknown_key_does_not_hide_the_others() {
        for language in ["", ",turkish"] {
            let stage = Stage::new();
            let jira = Jira::default();
            let fails = format!("keys{language}");
            let set = [("JIRA_CLI_GONE", "ABC-9"), ("JIRA_CLI_FAILS", &*fails)];
            let env = jira_env(&stage, &set);
            let context = jira.check(&env, 1).unwrap();
            let found = jira.titles(&env, &context, &keys(&["ABC-9", "ABC-1"]), 2);
            let found = titled(found.unwrap());
            assert_eq!(found, [("ABC-1".into(), "Title of ABC-1".into())]);
            assert_eq!(calls(&stage).len(), 4);
            let found = jira.titles(&env, &context, &keys(&["ABC-9"]), 3);
            assert!(found.unwrap().is_empty());
        }
    }

    #[test]
    fn titles_refuse_what_is_no_key_and_more_than_five() {
        let stage = Stage::new();
        let jira = Jira::default();
        let env = jira_env(&stage, &[]);
        let context = jira.check(&env, 1).unwrap();
        let read = |of: &[&str]| code(jira.titles(&env, &context, &keys(of), 2));
        assert_eq!(read(&["ABC-1", r#"ABC-1") OR key in ("X-1"#]), "JIRA_KEY");
        assert_eq!(
            read(&["A-1", "A-2", "A-3", "A-4", "A-5", "A-6"]),
            "JIRA_KEY"
        );
        assert_eq!(calls(&stage).len(), 1);
    }

    #[test]
    fn titles_fail_for_another_account() {
        let stage = Stage::new();
        let jira = Jira::default();
        let env = |email: &str| jira_env(&stage, &[("JIRA_CLI_EMAIL", email)]);
        let ada = jira.check(&env("ada@example.com"), 1).unwrap();
        jira.check(&env("bob@example.com"), 2).unwrap();
        let found = jira.titles(&env("bob@example.com"), &ada, &keys(&["ABC-1"]), 3);
        assert_eq!(code(found), "JIRA_CONTEXT");
    }

    #[test]
    fn titles_say_why_there_are_none() {
        let stage = Stage::new();
        let jira = Jira::default();
        let env = |fails: &str| jira_env(&stage, &[("JIRA_CLI_FAILS", fails)]);
        let context = jira.check(&env(""), 1).unwrap();
        for (fails, expected) in [
            ("login", "JIRA_AUTH"),
            ("network", "JIRA_NETWORK"),
            // Nobody has said that there is no such issue.
            ("server", "JIRA_RESPONSE"),
        ] {
            let found = jira.titles(&env(fails), &context, &keys(&["ABC-1"]), 2);
            assert_eq!(code(found), expected);
        }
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
            account: 0,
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
        let again = jira.check(&ada, 8).unwrap();
        assert_ne!(again.generation, before.generation);
        // It is known again, for what was left to do for it.
        assert_eq!(again.account, before.account);
        assert_ne!(after.account, before.account);
        assert_ne!(after.account, elsewhere.account);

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
                "mine": null,
                "parent": { "key": "ABC-900", "title": "The parent" },
                "reporter": "Ada Example",
                "updated": "2026-12-28T10:00:00.000+0300",
                "description": "What to do.\n\n| Field | Kind |\n| --- | --- |\n\
                                | name | text |\n\n[[jira:unsupported]]",
                "subtasks": [{ "key": "ABC-901", "title": "A part", "status": done }],
                "attachments": ["plan.pdf"],
                "comments": [comment(1), comment(2)],
                "lacksComments": false,
            })
        );

        let bodies = |issue: Result<JiraIssue, ErrorPayload>| {
            let issue = issue.unwrap();
            let comments = issue.comments.into_iter();
            let comments = comments.map(|comment| (comment.body, comment.created.is_some()));
            (comments.collect::<Vec<_>>(), issue.lacks_comments)
        };
        let expected = |numbers: std::ops::RangeInclusive<u8>, has_date: bool| {
            let comments = numbers.map(|number| (format!("Comment {number}"), has_date));
            comments.collect::<Vec<_>>()
        };
        let (issue, _) = read(&env(&[("JIRA_CLI_COMMENTS", "25,25")]), 3);
        let (comments, lacks_some) = bodies(issue);
        assert!(!lacks_some);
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
        assert_eq!(bodies(issue), (expected(11..=30, false), false));
        assert_eq!(calls(&stage).len(), 5);
        let (issue, _) = read(&env(&[many, ("JIRA_CLI_FAILS", "comments")]), 5);
        // The newest ones are not there, and that is said.
        assert_eq!(bodies(issue), (expected(1..=3, true), true));
    }

    /// The list can be older than the issue.
    #[test]
    fn says_whose_issue_it_is_as_soon_as_the_user_is_known() {
        let stage = Stage::new();
        let jira = Jira::default();
        let env = |more: &[(&str, &str)]| jira_env(&stage, more);
        let theirs = ("JIRA_CLI_ASSIGNEE", "other");
        let context = jira.check(&env(&[]), 1).unwrap();
        let mine = |of: &[(&str, &str)], context: &JiraContext, number: u64| {
            let issue = jira.issue(&env(of), context, "ABC-1", number);
            issue.unwrap().mine
        };
        assert_eq!(mine(&[], &context, 2), None);
        // An empty list tells nothing about them.
        let empty = env(&[("JIRA_CLI_ISSUES", "0")]);
        jira.list(&empty, &context, JiraTab::Assigned, false, 3)
            .unwrap();
        assert_eq!(mine(&[], &context, 4), None);
        for (tab, number) in [(JiraTab::Assigned, 5), (JiraTab::Team, 15)] {
            jira.known.lock().me = None;
            jira.list(&env(&[]), &context, tab, false, number).unwrap();
            // It stays known when the user asks for a new list.
            jira.known.lock().own = None;
            assert_eq!(mine(&[], &context, number + 1), Some(true));
            assert_eq!(mine(&[theirs], &context, number + 2), Some(false));
            let nobody = ("JIRA_CLI_ASSIGNEE", "nobody");
            assert_eq!(mine(&[nobody], &context, number + 3), Some(false));
        }
        // Another account is another user.
        let bob = ("JIRA_CLI_EMAIL", "bob@example.com");
        let context = jira.check(&env(&[bob]), 30).unwrap();
        assert_eq!(mine(&[bob], &context, 31), None);
    }

    /// One that was just given to somebody else can still be in the list.
    #[test]
    fn does_not_guess_who_the_user_is() {
        let stage = Stage::new();
        let jira = Jira::default();
        let env = jira_env(&stage, &[]);
        let context = jira.check(&env, 1).unwrap();
        let mixed = jira_env(&stage, &[("JIRA_CLI_ASSIGNEE", "mixed")]);
        jira.list(&mixed, &context, JiraTab::Assigned, false, 2)
            .unwrap();
        assert_eq!(jira.known.lock().me, None);
        jira.list(&env, &context, JiraTab::Assigned, false, 3)
            .unwrap();
        jira.list(&mixed, &context, JiraTab::Assigned, false, 4)
            .unwrap();
        assert_eq!(jira.known.lock().me.as_deref(), Some("account-ada"));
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

    fn transition(key: &str, status: &str) -> String {
        let args = ["jira", "workitem", "transition", "--key", key, "--status"];
        format!("{:?}", [&args[..], &[status, "--yes", "--json"]].concat())
    }

    /// How often something was sent that changes Jira.
    fn writes(stage: &Stage) -> usize {
        let calls = calls(stage).into_iter();
        calls.filter(|call| call.contains("transition")).count()
    }

    fn views(stage: &Stage) -> usize {
        let calls = calls(stage).into_iter();
        calls.filter(|call| call.contains("\"view\"")).count()
    }

    /// The menu with the statuses of `ABC` was open.
    fn ready(stage: &Stage) -> (Jira, JiraContext) {
        opened(stage, Jira::default())
    }

    /// With less time for each call.
    fn hasty(stage: &Stage) -> (Jira, JiraContext) {
        let runs = JiraRuns::with_patience(Duration::from_secs(4));
        let jira = Jira {
            runs,
            ..Jira::default()
        };
        opened(stage, jira)
    }

    fn opened(stage: &Stage, jira: Jira) -> (Jira, JiraContext) {
        let env = jira_env(stage, &[]);
        let context = jira.check(&env, 1).unwrap();
        jira.statuses(&env, &context, "ABC-1", 1).unwrap();
        (jira, context)
    }

    const STATUSES: [(&str, JiraCategory); 4] = [
        ("In Progress", JiraCategory::Indeterminate),
        ("To Do", JiraCategory::New),
        ("Someday", JiraCategory::New),
        ("Done", JiraCategory::Done),
    ];

    #[test]
    fn reads_the_statuses_of_a_project_once() {
        let stage = Stage::new();
        let jira = Jira::default();
        let env = |more: &[(&str, &str)]| jira_env(&stage, more);
        let context = jira.check(&env(&[]), 1).unwrap();
        let read = |env: &LoginEnvironment, context: &JiraContext, key: &str, number: u64| {
            let before = calls(&stage).len();
            let statuses = jira.statuses(env, context, key, number).map(|statuses| {
                let pairs = statuses.into_iter();
                pairs
                    .map(|one| (one.name, one.category))
                    .collect::<Vec<_>>()
            });
            (statuses, calls(&stage).split_off(before))
        };
        let all = STATUSES.map(|(name, category)| (name.to_owned(), category));
        let of = |project: &str| {
            [search(
                &format!(r#"project = "{project}""#),
                "key,status",
                "100",
            )]
        };

        // What was refused, or is empty, is asked again.
        let refused = env(&[("JIRA_CLI_FAILS", "statuses")]);
        let (statuses, asked) = read(&refused, &context, "ABC-1", 2);
        assert_eq!(statuses.unwrap_err().code, "JIRA_RESPONSE");
        assert_eq!(asked, of("ABC"));
        let none = env(&[("JIRA_CLI_ISSUES", "0")]);
        let (statuses, asked) = read(&none, &context, "ABC-1", 3);
        assert!(statuses.unwrap().is_empty() && asked.len() == 1);

        let before = calls(&stage).len();
        let (statuses, asked) = read(&env(&[]), &context, "ABC-1", 4);
        assert_eq!(statuses.unwrap(), all);
        assert_eq!(asked, of("ABC"));
        // Also when it is not asked in the order of the numbers.
        for (key, number) in [("ABC-2", 5), ("ABC-1", 4)] {
            assert_eq!(read(&env(&[]), &context, key, number).0.unwrap(), all);
        }
        let project_searches = calls(&stage).len() - before;
        assert_eq!(project_searches, 1);
        assert_eq!(read(&env(&[]), &context, "A_1-2", 6).1, of("A_1"));

        for key in ["", "abc-1", "ABC\" OR \"a-1", "--web"] {
            let (statuses, asked) = read(&env(&[]), &context, key, 7);
            assert_eq!(statuses.unwrap_err().code, "JIRA_KEY");
            assert!(asked.is_empty());
        }

        // Another account can see other ones.
        let bob = env(&[("JIRA_CLI_EMAIL", "bob@example.com")]);
        let other = jira.check(&bob, 8).unwrap();
        let (statuses, asked) = read(&bob, &context, "ABC-1", 9);
        assert_eq!(statuses.unwrap_err().code, "JIRA_CONTEXT");
        assert!(asked.is_empty());
        assert_eq!(read(&bob, &other, "ABC-1", 10).1, of("ABC"));
    }

    #[test]
    fn does_not_remember_statuses_of_an_account_that_has_gone() {
        let stage = Stage::new();
        let jira = &Jira::default();
        let env = &jira_env(&stage, &[]);
        let context = &jira.check(env, 1).unwrap();
        std::thread::scope(|scope| {
            let held = jira_env(&stage, &[("JIRA_CLI_HOLD", "statuses")]);
            let read = scope.spawn(move || jira.statuses(&held, context, "ABC-1", 2));
            stage.wait_until("the statuses", || calls(&stage).len() == 2);
            let bob = jira_env(&stage, &[("JIRA_CLI_EMAIL", "bob@example.com")]);
            jira.check(&bob, 3).unwrap();
            stage.release("statuses");
            assert_eq!(code(read.join().unwrap()), "JIRA_CONTEXT");
        });
        assert!(jira.known.lock().statuses.is_empty());
    }

    /// The issue itself says whether it has worked, not the report: nobody knows
    /// all shapes of that.
    #[test]
    fn a_change_is_what_the_issue_says() {
        // Also when it says that it has not.
        let refusals = [
            "refused,works",
            "unnamed,works",
            "failure,works",
            "counts,works",
            "offline,works",
            "crashes,works",
            "vague,works",
            "gateway,works",
        ];
        for how in [&["", "empty", "strange", "broken"][..], &refusals].concat() {
            let stage = Stage::new();
            let (jira, context) = ready(&stage);
            let env = jira_env(&stage, &[("JIRA_CLI_MOVE", how)]);
            let before = calls(&stage).len();
            let status = jira.change(&env, &context, "ABC-1", "Done", 2).unwrap();
            assert_eq!(
                (status.name.as_str(), status.category),
                ("Done", JiraCategory::Done),
                "{how}"
            );
            let view = ["jira", "workitem", "view", "ABC-1"];
            let view = [&view[..], &["--fields", "key,status", "--json"]].concat();
            let login = r#"["jira", "auth", "status"]"#.to_owned();
            assert_eq!(
                calls(&stage)[before..],
                [
                    login.clone(),
                    transition("ABC-1", "Done"),
                    login,
                    format!("{view:?}"),
                ],
                "{how}"
            );
            assert!(jira.runs.begin_change(3).is_ok());
        }
    }

    #[test]
    fn zero_exit_refusal() {
        const SENTENCE: Option<&str> = Some("Durum değiştirilemedi: {0} alanı zorunlu.");
        const REFUSED: &str = "JIRA_REFUSED";
        for (how, code, sentence) in [
            ("failure", REFUSED, SENTENCE),
            // Jira has said nothing, and could still do it.
            ("counts", "JIRA_UNCONFIRMED", None),
            ("offline", "JIRA_UNCONFIRMED", None),
            ("crashes", "JIRA_UNCONFIRMED", None),
            ("vague", "JIRA_UNCONFIRMED", None),
            ("gateway", "JIRA_UNCONFIRMED", None),
            ("refused", REFUSED, SENTENCE),
            ("unnamed", REFUSED, SENTENCE),
            // It says so, but the issue does not.
            ("failure,lost", "JIRA_UNCONFIRMED", SENTENCE),
            ("counts,lost", "JIRA_UNCONFIRMED", None),
            ("refused,lost", "JIRA_UNCONFIRMED", SENTENCE),
        ] {
            let stage = Stage::new();
            let (jira, context) = ready(&stage);
            let set = [("JIRA_CLI_MOVE", how), ("JIRA_CLI_FAILS", "turkish")];
            let env = jira_env(&stage, &set);
            let refusal = jira.change(&env, &context, "ABC-1", "Done", 2);
            let refusal = refusal.unwrap_err();
            assert_eq!(refusal.code, code, "{how}");
            // Only a refusal says what the issue has instead.
            let present = json!({ "name": "In Progress", "category": "indeterminate" });
            let status = (code == REFUSED).then_some(present);
            let details = json!({ "sentence": sentence, "status": status });
            assert_eq!(refusal.details, sentence.map(|_| details), "{how}");
            // The issue is read, and nothing sent again.
            assert_eq!((writes(&stage), views(&stage)), (1, 1), "{how}");
        }
    }

    #[test]
    fn positive_report_requires_readback() {
        for how in ["nothing", "nothing,empty", "nothing,strange", "lost"] {
            let stage = Stage::new();
            let (jira, context) = ready(&stage);
            let env = jira_env(&stage, &[("JIRA_CLI_MOVE", how)]);
            let mismatch = jira.change(&env, &context, "ABC-1", "Done", 2);
            assert_eq!(mismatch.unwrap_err().code, "JIRA_UNCONFIRMED", "{how}");
            assert_eq!((writes(&stage), views(&stage)), (1, 1), "{how}");
        }
    }

    /// It may have worked before that.
    #[test]
    fn reads_the_issue_after_a_change_that_took_too_long() {
        for (how, outcome) in [("hangs", None), ("hangs,nothing", Some("JIRA_UNCONFIRMED"))] {
            let stage = Stage::new();
            let (jira, context) = hasty(&stage);
            let env = jira_env(&stage, &[("JIRA_CLI_MOVE", how)]);
            let change = jira.change(&env, &context, "ABC-1", "Done", 2);
            assert_eq!(change.err().map(|error| error.code), outcome, "{how}");
            assert_eq!((writes(&stage), views(&stage)), (1, 1), "{how}");
            stage.wait_for_the_end();
        }
    }

    /// The same key can be that of an issue there, with that status.
    #[test]
    fn a_late_answer_of_another_site_confirms_nothing() {
        let stage = Stage::new();
        let (jira, context) = hasty(&stage);
        let env = &jira_env(&stage, &[("JIRA_CLI_MOVE", "hangs")]);
        std::thread::scope(|scope| {
            let change = scope.spawn(|| jira.change(env, &context, "ABC-1", "Done", 2));
            stage.wait_until("the change", || writes(&stage) == 1);
            stage.write("site", "other.atlassian.net");
            assert_eq!(code(change.join().unwrap()), "JIRA_UNCONFIRMED");
        });
        assert_eq!((writes(&stage), views(&stage)), (1, 0));
    }

    /// Nobody but Rust has asked who is logged in since.
    #[test]
    fn an_answer_in_time_of_another_site_confirms_nothing() {
        for how in ["waits", "waits,refused", "waits,refused,works"] {
            let stage = Stage::new();
            let (jira, context) = &ready(&stage);
            let env = &jira_env(&stage, &[("JIRA_CLI_MOVE", how)]);
            std::thread::scope(|scope| {
                let change = scope.spawn(move || jira.change(env, context, "ABC-1", "Done", 2));
                stage.wait_until("the change", || writes(&stage) == 1);
                stage.write("site", "other.atlassian.net");
                stage.release("move");
                assert_eq!(code(change.join().unwrap()), "JIRA_UNCONFIRMED", "{how}");
            });
            assert_eq!((writes(&stage), views(&stage)), (1, 0), "{how}");
        }
    }

    /// A window that comes back asks who is logged in, also just now.
    #[test]
    fn confirms_nothing_once_another_account_was_seen() {
        let stage = Stage::new();
        let (jira, context) = &ready(&stage);
        let env = &jira_env(&stage, &[("JIRA_CLI_MOVE", "waits")]);
        std::thread::scope(|scope| {
            let change = scope.spawn(move || jira.change(env, context, "ABC-1", "Done", 2));
            stage.wait_until("the change", || writes(&stage) == 1);
            stage.write("site", "other.atlassian.net");
            assert_ne!(jira.check(env, 3).unwrap(), *context);
            stage.release("move");
            assert_eq!(code(change.join().unwrap()), "JIRA_UNCONFIRMED");
        });
    }

    #[test]
    fn site_switch_prevents_write() {
        let elsewhere = ("JIRA_CLI_SITE", "other.atlassian.net");
        let somebody = ("JIRA_CLI_EMAIL", "bob@example.com");
        let stage = Stage::new();
        for (login, reason) in [
            (elsewhere, "JIRA_CONTEXT"),
            (somebody, "JIRA_CONTEXT"),
            (("JIRA_CLI_FAILS", "login"), "JIRA_AUTH"),
            (("JIRA_CLI_FAILS", "network"), "JIRA_NETWORK"),
        ] {
            let (jira, context) = ready(&stage);
            let changed = jira_env(&stage, &[login]);
            let asked = jira.change(&changed, &context, "ABC-1", "Done", 2);
            assert_eq!(code(asked), reason);
        }
        let wrong_site_writes = writes(&stage);
        assert_eq!(wrong_site_writes, 0);
    }

    #[test]
    fn changes_only_to_a_status_that_the_user_could_choose() {
        let stage = Stage::new();
        let (jira, context) = ready(&stage);
        let env = jira_env(&stage, &[]);
        // Jira itself could give them, and still they are not sent.
        let strange = ["", " ", "-", "--jql", "Do\nne", "Do\u{202e}ne", "\u{200b}"];
        let known = strange.map(|name| JiraStatus {
            name: name.into(),
            category: JiraCategory::New,
        });
        let before = calls(&stage).len();
        let statuses = |jira: &Jira| jira.known.lock().statuses["ABC"].clone();
        let all = [statuses(&jira), known.to_vec()].concat();
        jira.known.lock().statuses.insert("ABC".into(), all);
        for status in [&strange[..], &["done", "Done ", "Closed", "Done,To Do"]].concat() {
            let asked = jira.change(&env, &context, "ABC-1", status, 2);
            assert_eq!(code(asked), "JIRA_STATUS", "{status:?}");
        }
        // Those of another project are not its own.
        let asked = jira.change(&env, &context, "DEF-1", "Done", 2);
        assert_eq!(code(asked), "JIRA_STATUS");
        for key in ["", "abc-1", "ABC-1,ABC-2", "--jql"] {
            let asked = jira.change(&env, &context, key, "Done", 2);
            assert_eq!(code(asked), "JIRA_KEY");
        }
        assert_eq!(calls(&stage).len(), before);
    }

    #[test]
    fn sends_one_change_at_a_time() {
        let stage = Stage::new();
        let (jira, context) = &ready(&stage);
        let env = &jira_env(&stage, &[("JIRA_CLI_MOVE", "waits")]);
        std::thread::scope(|scope| {
            let first = scope.spawn(move || jira.change(env, context, "ABC-1", "Done", 2));
            stage.wait_until("the first", || writes(&stage) == 1);
            for key in ["ABC-1", "ABC-2"] {
                let second = jira.change(env, context, key, "To Do", 3);
                assert_eq!(code(second), "JIRA_BUSY");
            }
            stage.release("move");
            assert_eq!(first.join().unwrap().unwrap().name, "Done");
        });
        assert_eq!(writes(&stage), 1);
        jira.change(env, context, "ABC-2", "To Do", 4).unwrap();
    }

    /// The view was closed. Jira is asked nothing until it is there again.
    #[test]
    fn a_change_outlives_the_view_but_is_not_looked_at() {
        let stage = Stage::new();
        let (jira, context) = &ready(&stage);
        let env = &jira_env(&stage, &[("JIRA_CLI_MOVE", "waits")]);
        std::thread::scope(|scope| {
            let change = scope.spawn(move || jira.change(env, context, "ABC-1", "Done", 2));
            stage.wait_until("the change", || writes(&stage) == 1);
            jira.cancel(5);
            stage.release("move");
            assert_eq!(code(change.join().unwrap()), "JIRA_UNCONFIRMED");
        });
        assert_eq!((writes(&stage), views(&stage)), (1, 0));
        // It has worked.
        let issue = jira.issue(env, context, "ABC-1", 6).unwrap();
        assert_eq!(issue.status.name, "Done");
    }

    /// Jira can have it already, and then the user would never hear of it.
    #[test]
    fn the_app_quits_only_after_a_change_that_is_being_sent() {
        let stage = Stage::new();
        let (jira, context) = &ready(&stage);
        let env = &jira_env(&stage, &[("JIRA_CLI_MOVE", "waits")]);
        let before = calls(&stage).len();
        std::thread::scope(|scope| {
            let change = scope.spawn(move || jira.change(env, context, "ABC-1", "Done", 2));
            stage.wait_until("the change", || writes(&stage) == 1);
            let quit = scope.spawn(|| jira.close());
            // It could still be on its way there, which proves nothing wrong.
            std::thread::sleep(Duration::from_millis(100));
            let waits = !quit.is_finished();
            // Before it can fail: the change would wait without an end.
            stage.release("move");
            assert!(waits);
            quit.join().unwrap();
            assert_eq!(code(change.join().unwrap()), "JIRA_UNCONFIRMED");
        });
        let has_ended =
            |note: &stand_in::Note| !note.has_started && note.args == transition("ABC-1", "Done");
        assert!(stage.notes().iter().any(has_ended));
        // Whose Jira it is, and the change. Nobody is there for the rest.
        assert_eq!(calls(&stage).len() - before, 2);
        assert_eq!(
            code(jira.change(env, context, "ABC-1", "Done", 3)),
            "JIRA_CANCELLED"
        );
    }

    #[test]
    fn the_app_does_not_wait_long_for_a_change() {
        let stage = Stage::new();
        let (jira, context) = &ready(&stage);
        let env = &jira_env(&stage, &[("JIRA_CLI_MOVE", "waits")]);
        std::thread::scope(|scope| {
            let change = scope.spawn(move || jira.change(env, context, "ABC-1", "Done", 2));
            stage.wait_until("the change", || writes(&stage) == 1);
            let began = Instant::now();
            jira.close();
            let waited = began.elapsed();
            assert!((4..10).contains(&waited.as_secs()), "{waited:?}");
            assert_eq!(code(change.join().unwrap()), "JIRA_UNCONFIRMED");
        });
        stage.wait_for_the_end();
        assert_eq!((writes(&stage), views(&stage)), (1, 0));
    }

    /// Everything but the change itself can be asked again.
    #[test]
    fn the_app_waits_for_nothing_else() {
        let stage = Stage::new();
        let (jira, context) = &ready(&stage);
        let held = &jira_env(&stage, &[("JIRA_CLI_HOLD", "never")]);
        let before = calls(&stage).len();
        std::thread::scope(|scope| {
            // It looks first whose Jira it is.
            let change = scope.spawn(move || jira.change(held, context, "ABC-1", "Done", 2));
            let list = scope.spawn(move || jira.list(held, context, JiraTab::Assigned, false, 3));
            stage.wait_until("both", || calls(&stage).len() == before + 2);
            let began = Instant::now();
            jira.close();
            assert!(began.elapsed() < Duration::from_secs(3));
            assert_eq!(code(change.join().unwrap()), "JIRA_CANCELLED");
            assert_eq!(code(list.join().unwrap()), "JIRA_CANCELLED");
        });
        assert_eq!(writes(&stage), 0);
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
        let context: Value =
            json!({ "site": "https://example.atlassian.net", "generation": 3, "account": 1 });
        let read: JiraContext = serde_json::from_value(context.clone()).unwrap();
        assert_eq!(serde_json::to_value(read).unwrap(), context);
    }

    /// Fails with the code alone: what `acli` says can hold texts of that Jira.
    fn passed<T>(outcome: Result<T, ErrorPayload>) -> T {
        outcome.unwrap_or_else(|error| panic!("FAIL {}", error.code))
    }

    /// As the test below: two searches, and nothing else.
    #[test]
    #[ignore = "needs acli with a login"]
    fn reads_the_statuses_of_a_real_jira() {
        let env = &crate::pty::capture_login_environment();
        let jira = Jira::default();
        let fields = "key,status";
        let read = |query: &str, limit: usize| {
            let run = jira.runs.begin(Lane::Status, 1);
            let began = Instant::now();
            let said = jira.search(&run, env, query, fields, limit);
            println!("after {} ms", began.elapsed().as_millis());
            passed(said)
        };
        let own = read("assignee = currentUser()", 1);
        let own = serde_json::from_slice::<Vec<Value>>(&own).ok();
        let own = own.expect("not a list of issues");
        let Some(issue) = own.first() else {
            return println!("no issue");
        };
        let key = issue["key"].as_str().filter(|key| valid_key(key));
        let key = key.expect("an issue without a key");
        let query = format!("project = \"{}\"", project_of(key));
        let statuses = passed(answers::statuses(&read(&query, MAX_WITH_STATUS)));
        println!("PASS {} statuses", statuses.len());
        // The issue above has one.
        assert!(!statuses.is_empty(), "no statuses");
    }

    /// Run it by name, with `--nocapture`, after a change of `acli`. It only
    /// reads, and tells numbers and codes: never what is in that Jira.
    #[test]
    #[ignore = "needs acli with a login"]
    fn reads_a_real_jira() {
        let env = &crate::pty::capture_login_environment();
        let jira = Jira::default();
        println!("check");
        let context = passed(jira.check(env, 1));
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
            let page = jira.list(env, &context, tab, false, number);
            println!("  after {} ms", began.elapsed().as_millis());
            let JiraPage {
                rows, more, scope, ..
            } = passed(page);
            let mine = rows.iter().filter(|row| row.mine).count();
            let count = rows.len();
            println!("  PASS rows {count} mine {mine} more {more} scope {scope:?}");
            if number < 4 {
                keys.extend(rows.into_iter().map(|row| row.key).take(5));
            }
        }
        println!("issues");
        for (number, key) in (5..).zip(keys) {
            let issue = passed(jira.issue(env, &context, &key, number));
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
