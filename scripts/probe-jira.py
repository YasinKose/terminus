"""Checks what Atlassian's `acli` answers, without ever showing what it says.

Terminus reads Jira through `acli`. Its documentation does not describe the JSON, so the owner of
the project runs this once on a computer with a real login and passes the report on:

    python3 -I scripts/probe-jira.py

Nothing in the report comes from Jira. Every line is put together from the names in this file and
from counts, and `line_matches_report_grammar` refuses all others. Only reads and help texts are
run (`is_read_or_help`), and nothing is written to the disk.

How to read the report:

    PASS, FAIL       the answer is, or is not, what the Rust side is planned for
    MISSING          a sample without which the check says nothing
    UNVERIFIED       nothing in this Jira showed it
    INFO             how a command answered
    SHAPE            a field: how often it had which JSON type. `empty`: "", [] or {}. `absent`:
                     objects that do not have it. `unused`: public names that Terminus does not
                     need. `other`: names that are not in this file
    ADF              parts of the rich text in descriptions and comments
    comments-way     a way to ask for comments, and how many of the newest ones it gave (`newest`).
                     `known` counts the comments of all answers together, `kept` the newest ones

Exit code: 0 compatible, 1 failed checks, 2 missing samples.
"""

import collections
import contextlib
import datetime
import io
import json
import os
import random
import re
import selectors
import shutil
import signal
import subprocess
import sys
import time
import unittest

COMPATIBLE, FAILED, MISSING = 0, 1, 2

# The limits that Terminus itself has for one call.
SECONDS = 45
MOST_BYTES = 8 * 1024 * 1024

SAMPLES = 5
SCANNED_FOR_COMMENTS = 20
SHOWN_COMMENTS = 20
# More than any answer can hold. A larger "total" is no count and is not repeated.
MOST_ITEMS = 99999

SEARCH_FIELDS = "key,summary,status,issuetype,priority,assignee"
DETAIL_FIELDS = (
    "key,summary,status,issuetype,priority,assignee,parent,reporter,description,subtasks,attachment,updated"
)
STATUS_FIELDS = "key,status"
COMMENT_FIELDS = "key,comment"
OPTIONAL_FIELDS = ("parent", "subtasks", "attachment", "description", "priority", "assignee", "reporter")

NEWEST = " ORDER BY updated DESC"
MINE = "assignee = currentUser()"
UNFINISHED = f"{MINE} AND statusCategory != Done"
NOTHING = f"{MINE} AND statusCategory = Done AND statusCategory != Done"
RECENT = "updated >= -30d"


def in_sprint(projects):
    return f"project in ({','.join(in_quotes(project) for project in projects)}) AND sprint in openSprints()"


def in_project(project):
    return f"project = {in_quotes(project)}"


def in_quotes(project):
    return f'"{project}"'


# --- What the report may say -----------------------------------------------

# For the owner, who reads Turkish. All other lines are for the engineer.
AGAIN = "ardından `python3 -I scripts/probe-jira.py` komutunu yeniden çalıştır."
OWNER = {
    "started": "Deneme başladı: Son satırda ne yapacağın yazana kadar bu pencereyi açık bırak.",
    "done": "Deneme bitti: Yukarıdaki bütün satırları kopyalayıp sohbete yapıştır.",
    "crashed": (
        "Betikte bir hata çıktı: Yeniden çalıştırma, yukarıdaki bütün satırları kopyalayıp sohbete yapıştır."
    ),
    "interrupted": "Deneme yarıda kesildi: Hazır olduğunda aynı komutu yeniden çalıştır.",
    "acli-missing": (
        "acli bulunamadı ya da açılmadı: Önce `brew tap atlassian/homebrew-acli`, sonra `brew install acli` "
        f"komutunu çalıştır, {AGAIN}"
    ),
    "login-missing": (
        "Jira'ya giriş yapılmamış: `acli jira auth login --web` komutunu çalıştırıp tarayıcıda girişi tamamla "
        f"(olmazsa `acli jira auth login` ile API anahtarını seç), {AGAIN} "
        "İkisi de olmadıysa dur ve bunu sohbete yaz."
    ),
    "login-dropped": (
        "Jira girişi deneme sırasında düştü: `acli jira auth login` komutunu çalıştırıp API anahtarıyla girişi seç, "
        f"{AGAIN} API anahtarıyla da düştüyse dur ve bunu sohbete yaz."
    ),
    "admin-approval": (
        "Jira yöneticin acli'ye henüz izin vermemiş: `acli jira auth login` komutunu çalıştırıp API anahtarıyla "
        f"girişi seç, {AGAIN}"
    ),
    "network": f"Jira'ya ulaşılamadı: İnternet bağlantını (kullanıyorsan VPN'i de) denetle, {AGAIN}",
    "usage": "Bu betik seçenek almaz: Komutu `python3 -I scripts/probe-jira.py` olarak yeniden çalıştır.",
}

WITHHELD = "FAIL line-withheld"
VERDICTS = ("PASS", "FAIL", "MISSING", "UNVERIFIED")

SEARCHES = (
    "search-empty",
    "search-assigned",
    "search-unfinished",
    "search-recent",
    "search-sprint",
    "search-project",
    "search-many",
)
SHAPED = ("search", "view", "view-status", "view-comments", "comments")

# Command, flags that Terminus needs, and flags that are good to know about.
HELPS = {
    "help-login": ("auth login", "web token", "site email"),
    "help-search": ("workitem search", "jql fields limit paginate json", "count csv filter web"),
    "help-view": ("workitem view", "fields json", "web"),
    "help-comments": ("workitem comment list", "key limit json", "order paginate"),
    "help-transition": ("workitem transition", "key status yes json", "jql filter ignore-errors"),
}
FLAGS = sorted({f"--{flag}" for _, needed, known in HELPS.values() for flag in f"{needed} {known}".split()})

CHECKS = {
    *(f"{search}-{part}" for search in SEARCHES for part in ("answer", "items", "complete")),
    *HELPS,
    *"""
    line-withheld probe-finished acli-on-path auth-site auth-account auth-stable
    assigned-one-account search-unfinished-scope search-sprint-scope search-project-scope
    search-limits search-past-100 search-order issue-sample
    view-answer view-sample view-key view-fields view-optional-fields view-status view-like-list
    comments-answer comments-sample comments-fields comments-newest-20 comments-over-20
    """.split(),
}
SUBJECTS = {
    *SEARCHES,
    *(f"{search}-content" for search in SEARCHES),
    *SHAPED,
    *"""
    version auth-before auth-after search-plain-limit view-field comments-scanned comments-way calls
    """.split(),
}

LABELS = """
    site email account account-id user user-id username name url cloud-id organization instance profile
    authentication-type auth-type token scopes status expires
""".split()
# Labels that can tell one account from another, the best one first.
ACCOUNT_LABELS = ("account-id", "email", "user-id", "account", "username", "user", "name")

CATEGORIES = ("new", "indeterminate", "done", "undefined")

LIST_NAMES = """
    issues workItems workitems work_items comments values results items data nodes records elements
""".split()
TOTAL_NAMES = ("total", "totalCount", "totalResults", "count")
ERROR_NAMES = ("error", "errors", "errorMessages", "message")

# What went wrong, by the first pattern that fits. The text itself is never shown.
REASONS = {
    "admin-approval": r"admin must authori[sz]e|must authori[sz]e this app",
    "network": (
        r"dial tcp|no such host|connection (?:refused|reset)|(?:network|host) is unreachable|no route to host"
        r"|i/o timeout|tls handshake|x509|deadline exceeded|client\.timeout|proxyconnect"
    ),
    "unknown-flag": r"unknown (?:shorthand )?(?:flag|command)",
    "login": (
        r"unauthori[sz]ed|unauthenticated|not (?:logged|signed) in|not authenticated|auth login"
        r"|(?<![\w-])401(?![\w-])|token (?:has |is |was )?(?:expired|invalid|revoked)"
    ),
    "rate-limit": r"(?<![\w-])429(?![\w-])|rate.?limit|too many requests",
    "server-error": (
        r"(?<![\w-])50[0234](?![\w-])|internal server error|bad gateway|service unavailable|gateway time-?out"
    ),
    "field-refused": r"\bfields?\b.{0,80}(?:not allowed|not supported|not valid|invalid|unknown)",
    "query-refused": r"\bjql\b|unbounded|\bquery\b|for the field",
    "permission": r"forbidden|permission|(?<![\w-])403(?![\w-])",
    "not-found": r"not found|does not exist|(?<![\w-])404(?![\w-])",
}
# These can be over when the same command is asked again.
PASSING = ("timed-out", "network", "rate-limit", "server-error")

# Common words of diagnostics, to understand an answer that no reason fits.
SAID = {
    word: re.compile(rf"\b{word.replace('-', '.?')}", re.IGNORECASE)
    for word in """
        error fail invalid unexpected unknown unsupported not-allowed not-found does-not-exist no-work-item
        no-issue no-result no-comment required missing field jql query flag argument project sprint value function
        limit page permission forbidden unauthorized expired token scope login account site admin authorize network
        timeout connection server rate prompt terminal tty keychain deprecated update trace
    """.split()
}

# The first ones are the moment of creation.
CREATED_NAMES = "created createdAt createdDate creationDate createdOn date timestamp time".split()
TIME_NAMES = [*CREATED_NAMES, *"updated updatedAt updatedDate updatedOn lastUpdated".split()]
TIME_FORMATS = """
    iso-fraction-offset iso-fraction-colon-offset iso-fraction-z iso-offset iso-colon-offset iso-z epoch other-time
""".split()
TEXT_NAMES = "description body renderedBody".split()
TEXT_KINDS = ("adf", "adf-in-string", "plain-string", "other-text")

# Public names of Jira's own data. Everything else is only counted.
KNOWN_NAMES = {
    *LIST_NAMES,
    *TOTAL_NAMES,
    *ERROR_NAMES,
    *TIME_NAMES,
    *TEXT_NAMES,
    *"""
    id key self fields type name summary status statusCategory issuetype issueType priority assignee reporter
    creator author updateAuthor accountId displayName emailAddress parent subtask subtasks hierarchyLevel
    attachment attachments filename fileName mimeType size content comment visibility value jsdPublic
    maxResults startAt isLast isLastPage nextPageToken nextPage hasMore pageSize limit success code
    issueKey workItemKey projectKey project text title html raw transitions to number
    category categoryKey categoryName statusCategoryKey user createdBy authorName userName authorAccountId
    """.split(),
}
UNUSED_NAMES = {
    *"""
    expand iconUrl avatarUrls avatarId active timeZone accountType colorName entityId scope thumbnail
    names schema renderedFields properties changelog operations editmeta versionedRepresentations
    untranslatedName jsdAuthorCanSeeRequest locale groups applicationRoles
    """.split(),
}

ADF_NODES = """
    doc paragraph text heading bulletList orderedList listItem codeBlock blockquote rule hardBreak mention emoji
    inlineCard blockCard embedCard media mediaSingle mediaGroup mediaInline caption table tableRow tableCell
    tableHeader panel expand nestedExpand taskList taskItem blockTaskItem decisionList decisionItem date status
    extension inlineExtension bodiedExtension layoutSection layoutColumn placeholder syncBlock bodiedSyncBlock
""".split()
ADF_MARKS = """
    strong em code link strike underline subsup textColor backgroundColor border annotation alignment indentation
    breakout dataConsumer fragment
""".split()
ADF_ATTRIBUTES = """
    heading.level codeBlock.language orderedList.order mention.text mention.id emoji.text emoji.shortName
    inlineCard.url inlineCard.data blockCard.url embedCard.url media.type media.id media.alt media.url
    date.timestamp status.text panel.panelType expand.title taskItem.state decisionItem.state link.href
""".split()
ADF_PARTS = {"nodes": ADF_NODES, "marks": ADF_MARKS, "attributes": ADF_ATTRIBUTES}

JSON_TYPES = ("object", "array", "string", "number", "boolean", "null")
SHAPE_COUNTS = (*JSON_TYPES, "empty", "absent", *TIME_FORMATS, *TEXT_KINDS, "too-deep", "unused", "other")

SEARCH_PROBLEMS = """
    bad-key no-fields no-summary no-status-name no-category no-type-name no-priority-name no-assignee-id
    no-assignee-name duplicates
""".split()
DETAIL_PROBLEMS = """
    no-reporter-name no-parent-key no-subtask-list no-subtask-key no-attachment-list no-attachment-name
    no-description no-updated
""".split()
COMMENT_PROBLEMS = ("no-author", "no-created", "no-body")
# Ways to get the newest comments: a small --limit in descending or default order, --limit with the total or above
# all that is known, all pages, and the field `comment` of a view.
COMMENT_WAYS = ("descending-order", "default-order", "limit-total", "limit-above", "paginate", "view")

CRASHES = """
    ArithmeticError AssertionError AttributeError Exception IndexError KeyError MemoryError NameError NotARead
    OSError OverflowError RecursionError TypeError UnicodeError ValueError
""".split()

COUNTS = {
    *FLAGS,
    *SEARCH_PROBLEMS,
    *DETAIL_PROBLEMS,
    *COMMENT_PROBLEMS,
    *(f"label-{label}" for label in LABELS),
    *(f"category-{category}" for category in CATEGORIES),
    *(f"unseen-{field}" for field in OPTIONAL_FIELDS),
    *"""
    major minor patch exit signal lines stderr-lines bytes documents text-before text-after cut-off not-objects
    null-list items limit times label-other category-other site-scheme other-flags token-from-stdin limit-default
    status-names issue-types projects unassigned accounts done differing outside one two same-order limit-reached
    counted most samples unreadable refused other-key skipped issues with-comments total-known total kept line
    known newest asked retried slowest-seconds pass fail missing unverified
    """.split(),
}
VALUES = {
    "outcome": ("ok", "refused", "timed-out", "too-large", "not-started"),
    "reason": (*REASONS, "unknown-reason"),
    "said": tuple(SAID),
    "envelope": (
        *("none", "null", "bare-list", "object", "single-object", "error-object"),
        *("object-with-unknown-list", "object-without-list", "scalar", "mixed"),
    ),
    "list-name": tuple(LIST_NAMES),
    "missing-flag": tuple(FLAGS),
    "order-default": ("created-ascending", "created-descending", "other-order"),
    "site": ("atlassian-net", "jira-com", "other-host", "not-a-host"),
    "account": ("address", "masked", "other-text"),
    "account-label": ACCOUNT_LABELS,
    "field": tuple(DETAIL_FIELDS.split(",")),
    "by": COMMENT_WAYS,
    "measured-by": ("created", "id"),
    "order": ("oldest-first", "newest-first", "mixed", "unknown"),
    "ending": tuple(OWNER),
    "kind": tuple(CRASHES),
}

NUMBER = re.compile(r"[0-9]{1,7}")
PATH = re.compile(r"(?:item|envelope)(?:\[\])*(?:\.(?:{0})(?:\[\])*)*".replace("{0}", "|".join(sorted(KNOWN_NAMES))))


def line_matches_report_grammar(line):
    """Whether a line consists of nothing but the names above and counts."""
    if line in OWNER.values():
        return True
    kind, *words = line.split(" ")
    if kind in VERDICTS:
        return bool(words) and words[0] in CHECKS and all(map(is_fact, words[1:]))
    if kind == "INFO":
        return len(words) > 1 and words[0] in SUBJECTS and all(map(is_fact, words[1:]))
    if kind == "SHAPE":
        return (
            len(words) > 2
            and words[0] in SHAPED
            and PATH.fullmatch(words[1]) is not None
            and all(is_count(word, SHAPE_COUNTS) for word in words[2:])
        )
    if kind == "ADF":
        return (
            len(words) > 2
            and words[0] in SHAPED
            and words[1] in ADF_PARTS
            and all(is_count(word, (*ADF_PARTS[words[1]], "other")) for word in words[2:])
        )
    return kind == "RESULT" and bool(words) and all(map(is_fact, words))


def is_count(word, names):
    name, _, number = word.partition("=")
    return name in names and NUMBER.fullmatch(number) is not None


def is_fact(word):
    name, _, value = word.partition("=")
    return is_count(word, COUNTS) or value in VALUES.get(name, ())


class Report:
    """The only way to the screen."""

    def __init__(self, write):
        self.write = write
        self.verdicts = collections.Counter()

    def line(self, *words):
        line = " ".join(words)
        if not line_matches_report_grammar(line):
            self.verdicts["FAIL"] += 1
            line = WITHHELD
        self.write(line)

    def info(self, subject, **facts):
        self.line("INFO", subject, *spelled(facts))

    def verdict(self, verdict, check, **facts):
        self.verdicts[verdict] += 1
        self.line(verdict, check, *spelled(facts))

    def check(self, check, passed, **facts):
        """`passed` is None when nothing showed whether it holds."""
        self.verdict("UNVERIFIED" if passed is None else "PASS" if passed else "FAIL", check, **facts)

    def result(self):
        counts = {verdict.lower(): self.verdicts[verdict] for verdict in VERDICTS}
        code = FAILED if counts["fail"] else MISSING if counts["missing"] else COMPATIBLE
        self.line("RESULT", *spelled({**counts, "exit": code}))
        return code


def spelled(facts):
    """`name=value` for every fact, several times for a list, and never for None."""
    return [
        f"{name.replace('_', '-')}={int(value) if isinstance(value, bool) else value}"
        for name, values in facts.items()
        for value in (values if isinstance(values, (list, tuple)) else [values])
        if value is not None
    ]


def print_line(line):
    # Not print(): the terminal's encoding may have no Turkish letters.
    sys.stdout.buffer.write(f"{line}\n".encode())
    sys.stdout.buffer.flush()


# --- What the probe may run ------------------------------------------------

KEY = re.compile(r"[A-Z][A-Z0-9_]*-[0-9]+")
LIMIT = re.compile(r"[1-9][0-9]{0,4}")
PROJECT_PATTERN = '"[A-Z][A-Z0-9_]*"'
QUERY = re.compile(
    "(?:{}|{}|{}){}".format(
        "|".join(map(re.escape, (MINE, UNFINISHED, NOTHING, RECENT))),
        f"project = {PROJECT_PATTERN}",
        rf"project in \({PROJECT_PATTERN}(?:,{PROJECT_PATTERN})*\) AND sprint in openSprints\(\)",
        re.escape(NEWEST),
    )
)
FIXED_COMMANDS = {
    ("--version",),
    ("jira", "auth", "status"),
    *(("jira", *command.split(), "--help") for command, _, _ in HELPS.values()),
}
VIEW_FIELDS = {
    DETAIL_FIELDS,
    STATUS_FIELDS,
    COMMENT_FIELDS,
    *(f"key,{field}" for field in DETAIL_FIELDS.split(",")[1:]),
}


def is_read_or_help(argv):
    """Whether a command is one of those that the probe is there to run. Knows no other way to say yes."""
    program, words = argv[:1], tuple(argv[1:])
    if program != ["acli"]:
        return False
    if words in FIXED_COMMANDS:
        return True
    if words[:4] == ("jira", "workitem", "search", "--jql") and len(words) > 5:
        query, rest = words[4], words[5:]
        if not QUERY.fullmatch(query):
            return False
        return rest == ("--count",) or (
            len(rest) > 4
            and rest[:3] == ("--fields", SEARCH_FIELDS, "--limit")
            and LIMIT.fullmatch(rest[3]) is not None
            and rest[4:] in (("--paginate", "--json"), ("--json",))
        )
    if words[:3] == ("jira", "workitem", "view") and len(words) == 7:
        key, flag, fields, output = words[3:]
        return (
            KEY.fullmatch(key) is not None and flag == "--fields" and fields in VIEW_FIELDS and output == "--json"
        )
    if words[:5] == ("jira", "workitem", "comment", "list", "--key") and len(words) > 6:
        key, rest = words[5], words[6:]
        if not KEY.fullmatch(key):
            return False
        return rest == ("--paginate", "--json") or (
            len(rest) > 2
            and rest[0] == "--limit"
            and LIMIT.fullmatch(rest[1]) is not None
            and rest[2:] in (("--json",), ("--order=-created", "--json"))
        )
    return False


class NotARead(Exception):
    """The probe was about to run something that it must not."""


Answer = collections.namedtuple("Answer", "outcome exit stdout stderr")


def find_acli():
    folders = [folder for folder in os.environ.get("PATH", "").split(os.pathsep) if os.path.isabs(folder)]
    return shutil.which("acli", path=os.pathsep.join(folders)) if folders else None


def run_program(command, seconds=SECONDS, most_bytes=MOST_BYTES):
    """Runs a program without a shell, a terminal or input, and keeps what it prints in memory only."""
    try:
        child = subprocess.Popen(
            command,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            cwd=os.sep,
            env={**os.environ, "NO_COLOR": "1"},
            start_new_session=True,
        )
    except OSError:
        return Answer("not-started", None, b"", b"")
    heard = {child.stdout: bytearray(), child.stderr: bytearray()}
    outcome = None
    try:
        outcome = listen(child, heard, time.monotonic() + seconds, most_bytes)
    finally:
        if outcome != "ended" or child.returncode is None:
            with contextlib.suppress(OSError):
                os.killpg(child.pid, signal.SIGKILL)
        child.wait()
        child.stdout.close()
        child.stderr.close()
    return Answer(
        outcome,
        child.returncode if outcome == "ended" else None,
        bytes(heard[child.stdout]),
        bytes(heard[child.stderr]),
    )


def listen(child, heard, deadline, most_bytes):
    with selectors.DefaultSelector() as streams:
        for stream in heard:
            streams.register(stream, selectors.EVENT_READ)
        while streams.get_map():
            left = deadline - time.monotonic()
            if left <= 0:
                return "timed-out" if child.poll() is None else "ended"
            for ready, _ in streams.select(min(left, 0.1)):
                piece = os.read(ready.fd, 65536)
                if piece:
                    heard[ready.fileobj] += piece
                else:
                    streams.unregister(ready.fileobj)
            if sum(map(len, heard.values())) > most_bytes:
                return "too-large"
            if child.poll() is not None:
                # What the program left running can hold the streams open for as long as it likes.
                deadline = min(deadline, time.monotonic() + 1)
    try:
        child.wait(max(0, deadline - time.monotonic()))
    except subprocess.TimeoutExpired:
        return "timed-out"
    return "ended"


# --- Reading an answer -----------------------------------------------------

# The whole line: numbers in any other text can be a part of something private, such as an address.
VERSION = re.compile(r"(?i)acli version:? v?([0-9]{1,4})\.([0-9]{1,4})\.([0-9]{1,4})(?:-[\w.-]+)?(?: \(.*\))?")
ANSI = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")
Reading = collections.namedtuple("Reading", "documents before after cut_off")


def plain(raw):
    return ANSI.sub("", raw.decode("utf-8", "replace")).lstrip("\ufeff")


def written_lines(text):
    return sum(1 for line in text.splitlines() if line.strip())


def read_json(raw):
    """All JSON documents of an answer, and how many lines of other text are around them."""
    text = plain(raw)
    if text.strip() == "null":
        return Reading([None], 0, 0, 0)
    # Not every bracket opens JSON: a line can also start with "[error]".
    opening = re.search(r'^[ \t]*([\[{])\s*(?:["\[{\]}0-9-]|null|true|false|\Z)', text, re.MULTILINE)
    opening = opening or re.search(r'([\[{])\s*(?:\{\s*)?"', text)
    if not opening:
        return Reading([], written_lines(text), 0, 0)
    start = position = opening.start(1)
    documents = []
    decoder = json.JSONDecoder()
    while position < len(text) and text[position] in "[{":
        try:
            document, position = decoder.raw_decode(text, position)
        except (ValueError, RecursionError):
            return Reading(documents, written_lines(text[:start]), 0, 1)
        documents.append(document)
        while position < len(text) and text[position].isspace():
            position += 1
    return Reading(documents, written_lines(text[:start]), written_lines(text[position:]), 0)


def reason_of(answer):
    """Which known reason a failed answer names."""
    text = diagnostics(answer)
    fitting = (name for name, pattern in REASONS.items() if re.search(pattern, text, re.IGNORECASE | re.DOTALL))
    return next(fitting, "unknown-reason")


def diagnostics(answer):
    """What a program says about its failure. The data of an answer is no diagnostic, also when it was cut off."""
    reading = read_json(answer.stdout)
    data = reading.cut_off or Items(reading.documents).items
    return plain(answer.stderr[:4096]) + "\n" + ("" if data else plain(answer.stdout[:4096]))


def trouble(argv, answer):
    """Why an answer cannot be used, or None."""
    if answer.outcome != "ended":
        return answer.outcome
    if answer.exit == 0 and ("--json" not in argv or read_json(answer.stdout).documents):
        return None
    return reason_of(answer)


def outcome_facts(answer):
    ok = answer.outcome == "ended" and answer.exit == 0
    facts = {"outcome": "ok" if ok else "refused" if answer.outcome == "ended" else answer.outcome}
    if answer.exit is not None:
        facts["exit" if answer.exit >= 0 else "signal"] = abs(answer.exit)
    return facts


def failure_facts(answer):
    if answer.outcome != "ended":
        return {}
    text = diagnostics(answer)
    return {"reason": reason_of(answer), "said": [word for word, pattern in SAID.items() if pattern.search(text)]}


class Items:
    """The items of a list answer, whatever they are wrapped in."""

    def __init__(self, documents):
        self.wrappers = []
        self.list_name = None
        self.null_list = 0
        found = []
        kinds = {self.open(document, found) for document in documents} or {"none"}
        self.kind = kinds.pop() if len(kinds) == 1 else "mixed"
        self.items = [item for item in found if isinstance(item, dict)]
        self.not_objects = len(found) - len(self.items)

    def open(self, document, found):
        if document is None:
            return "null"
        if isinstance(document, list):
            found += document
            return "bare-list"
        if not isinstance(document, dict):
            return "scalar"
        if "fields" in document:
            found.append(document)
            return "single-object"
        name = next((name for name in LIST_NAMES if isinstance(document.get(name), list)), None)
        empty = next((name for name in LIST_NAMES if name in document and document[name] is None), None)
        if name or empty or "key" not in document:
            self.wrappers.append({key: value for key, value in document.items() if key != (name or empty)})
        if name or empty:
            self.list_name = name or empty
            self.null_list += not name
            found += document[name] if name else []
            return "object"
        if "key" in document:
            found.append(document)
            return "single-object"
        if any(name in document for name in ERROR_NAMES):
            return "error-object"
        lists = [value for value in document.values() if isinstance(value, list)]
        if len(lists) == 1:
            found += lists[0]
            return "object-with-unknown-list"
        return "object-without-list"

    @property
    def total(self):
        """How many items there are in all, if the answer says so."""
        for wrapper in self.wrappers:
            for name in TOTAL_NAMES:
                value = wrapper.get(name)
                if isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= MOST_ITEMS:
                    return value
        return None


class Page(Items):
    """One JSON answer. `one` when it is for a single issue and not for a list."""

    def __init__(self, answer, one=False):
        self.answer = answer
        self.reading = read_json(answer.stdout)
        super().__init__(self.reading.documents)
        self.accepted = self.kind in (("single-object",) if one else ("bare-list", "object", "null"))

    @property
    def readable(self):
        """Whether it is one JSON document in a known form and nothing else."""
        reading = self.reading
        return (
            self.answer.outcome == "ended"
            and self.answer.exit == 0
            and self.accepted
            and len(reading.documents) == 1
            and not (reading.before or reading.after or reading.cut_off or self.not_objects)
        )

    @property
    def keys(self):
        return [key_of(item) for item in self.items]

    def facts(self):
        reading = self.reading
        facts = outcome_facts(self.answer)
        if facts["outcome"] == "ok":
            facts.update(envelope=self.kind, list_name=self.list_name, documents=len(reading.documents))
        unusable = self.kind == "error-object" or self.kind == "none" and not reading.cut_off
        if facts["outcome"] == "refused" or unusable:
            facts.update(failure_facts(self.answer))
        rare = {
            "null_list": self.null_list,
            "not_objects": self.not_objects,
            "text_before": reading.before,
            "text_after": reading.after,
            "cut_off": reading.cut_off,
            "stderr_lines": written_lines(plain(self.answer.stderr)),
        }
        return {**facts, **some(rare)}


def some(counts):
    """Without those that are zero."""
    return {name: count for name, count in counts.items() if count}


def part(value, *names):
    for name in names:
        value = value.get(name) if isinstance(value, dict) else None
    return value


def is_text(value):
    return isinstance(value, str) and value != ""


def key_of(item):
    key = part(item, "key")
    return key if isinstance(key, str) and KEY.fullmatch(key) else None


def project_of(key):
    return key.rsplit("-", 1)[0]


def fields_of(item):
    """Also those of an item that has them beside its key."""
    fields = part(item, "fields")
    return fields if isinstance(fields, dict) else item


def status_of(item):
    status = fields_of(item).get("status")
    return part(status, "name"), part(status, "statusCategory", "key")


def search_problems(item):
    fields = fields_of(item)
    priority, assignee = fields.get("priority"), fields.get("assignee")
    name, category = status_of(item)
    found = {
        "bad-key": key_of(item) is None,
        "no-fields": fields is item,
        "no-summary": not isinstance(fields.get("summary"), str),
        "no-status-name": not is_text(name),
        "no-category": not isinstance(category, str) or category not in CATEGORIES,
        "no-type-name": not is_text(part(fields, "issuetype", "name")),
        "no-priority-name": priority is not None and not is_text(part(priority, "name")),
        "no-assignee-id": assignee is not None and not is_text(part(assignee, "accountId")),
        "no-assignee-name": assignee is not None and not is_text(part(assignee, "displayName")),
    }
    return [problem for problem, there in found.items() if there]


def detail_problems(item):
    fields = fields_of(item)
    subtasks, attachments = fields.get("subtasks"), fields.get("attachment")
    found = {
        "no-reporter-name": fields.get("reporter") is not None and not is_text(part(fields, "reporter", "displayName")),
        "no-parent-key": fields.get("parent") is not None and key_of(fields["parent"]) is None,
        "no-subtask-list": subtasks is not None and not isinstance(subtasks, list),
        "no-subtask-key": isinstance(subtasks, list) and None in map(key_of, subtasks),
        "no-attachment-list": attachments is not None and not isinstance(attachments, list),
        "no-attachment-name": isinstance(attachments, list)
        and not all(is_text(part(attachment, "filename")) for attachment in attachments),
        "no-description": fields.get("description") is not None and text_kind(fields["description"]) == "other-text",
        "no-updated": read_time(fields.get("updated"))[0] is None,
    }
    return search_problems(item) + [problem for problem, there in found.items() if there]


def comment_problems(comment):
    found = {
        "no-author": not (is_text(comment.get("author")) or is_text(part(comment, "author", "displayName"))),
        "no-created": read_time(comment.get("created"))[0] is None,
        "no-body": text_kind(comment.get("body")) == "other-text",
    }
    return [problem for problem, there in found.items() if there]


TIME = re.compile(r"([0-9-]{10}T[0-9:]{8})(\.[0-9]{1,9})?(?:(Z)|([+-][0-9]{2})(:?)([0-9]{2}))")


def read_time(value):
    """The instant, if it can be read, and the name of its format."""
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return None, "epoch"
    written = TIME.fullmatch(value) if isinstance(value, str) else None
    if not written:
        return None, "other-time"
    clock, fraction, utc, hours, colon, minutes = written.groups()
    try:
        instant = datetime.datetime.strptime(
            clock + ("+0000" if utc else hours + minutes), "%Y-%m-%dT%H:%M:%S%z"
        ) + datetime.timedelta(seconds=float(fraction or 0))
    except (ValueError, OverflowError):
        return None, "other-time"
    zone = "z" if utc else "colon-offset" if colon else "offset"
    return instant, f"iso-{'fraction-' if fraction else ''}{zone}"


def text_kind(value):
    if part(value, "type") == "doc":
        return "adf"
    if not isinstance(value, str):
        return "other-text"
    return "plain-string" if parsed_adf(value) is None else "adf-in-string"


def parsed_adf(text):
    """The document that a string holds, or None."""
    if not text.lstrip().startswith("{"):
        return None
    try:
        document = json.loads(text)
    except (ValueError, RecursionError):
        return None
    return document if part(document, "type") == "doc" else None


def json_type(value):
    if value is None:
        return "null"
    for name, types in (("boolean", bool), ("object", dict), ("array", list), ("string", str)):
        if isinstance(value, types):
            return name
    return "number"


class Shapes:
    """How often which field of a command's answers had which type."""

    DEEPEST = 8

    def __init__(self, command):
        self.command = command
        self.paths = {}
        self.adf = {name: collections.Counter() for name in ADF_PARTS}

    def add(self, root, value):
        waiting = [(root, "", value, 0)]
        while waiting:
            path, name, value, depth = waiting.pop()
            counts = self.paths.setdefault(path, collections.Counter())
            counts[json_type(value)] += 1
            if isinstance(value, (str, list, dict)) and not value:
                counts["empty"] += 1
            if value is None:
                continue
            if name in TIME_NAMES:
                counts[read_time(value)[1]] += 1
            if name in TEXT_NAMES:
                kind = text_kind(value)
                counts[kind] += 1
                if kind != "other-text":
                    self.add_adf(value if kind == "adf" else parsed_adf(value))
                    continue
            if isinstance(value, (dict, list)) and depth == self.DEEPEST:
                counts["too-deep"] += 1
            elif isinstance(value, list):
                waiting += [(f"{path}[]", "", child, depth + 1) for child in value]
            elif isinstance(value, dict):
                for key, child in value.items():
                    if key in KNOWN_NAMES:
                        waiting.append((f"{path}.{key}", key, child, depth + 1))
                    else:
                        counts["unused" if key in UNUSED_NAMES else "other"] += 1

    def add_adf(self, document):
        waiting = [document]
        while waiting:
            node = waiting.pop()
            if not isinstance(node, dict):
                continue
            self.count_adf("nodes", node)
            marks, content = node.get("marks"), node.get("content")
            for mark in marks if isinstance(marks, list) else []:
                self.count_adf("marks", mark)
            waiting += content if isinstance(content, list) else []

    def count_adf(self, kind, node):
        name = part(node, "type")
        known = isinstance(name, str) and name in ADF_PARTS[kind]
        self.adf[kind][name if known else "other"] += 1
        attributes = part(node, "attrs")
        for attribute in attributes if isinstance(attributes, dict) else []:
            pair = f"{name}.{attribute}" if known else ""
            self.adf["attributes"][pair if pair in ADF_ATTRIBUTES else "other"] += 1

    def tell(self, report):
        for path in sorted(self.paths):
            counts = self.paths[path]
            parent = self.paths.get(path.rpartition(".")[0])
            if parent and not path.endswith("[]"):
                counts["absent"] = parent["object"] - sum(counts[name] for name in JSON_TYPES)
            report.line("SHAPE", self.command, path, *spelled(some({name: counts[name] for name in SHAPE_COUNTS})))
        for kind, names in ADF_PARTS.items():
            counts = some({name: self.adf[kind][name] for name in (*names, "other")})
            if counts:
                report.line("ADF", self.command, kind, *spelled(counts))


# --- The checks ------------------------------------------------------------


class Stop(Exception):
    """The probe cannot go on. Carries the name of the sentence for the owner."""


class Probe:
    def __init__(self, run, report, pause):
        self.run = run
        self.report = report
        self.pause = pause
        self.started = datetime.datetime.now(datetime.timezone.utc)
        self.asked = self.retried = 0
        self.slowest = 0.0
        self.answers = collections.Counter()
        self.shapes = {command: Shapes(command) for command in SHAPED}
        self.pages = []

    def check_everything(self):
        self.version()
        before = self.login("auth-before", "login-missing")
        for name in HELPS:
            self.help(name)
        issues = self.check_lists()
        if issues:
            self.check_issues(issues)
        else:
            self.report.verdict("MISSING", "issue-sample")
        after = self.login("auth-after", "login-dropped")
        self.report.check("auth-stable", None if None in before else before == after)

    def tell_shapes(self):
        for (command, facts), times in self.answers.items():
            self.report.info(command, times=times, **dict(facts))
        for shapes in self.shapes.values():
            shapes.tell(self.report)
        self.report.info(
            "calls", asked=self.asked, retried=self.retried, slowest_seconds=round(self.slowest)
        )

    # Asking

    def ask(self, *words):
        """Runs one command, once more if the trouble can pass, and stops the probe when Jira is out of reach."""
        argv = ["acli", *words]
        answer = self.ask_patiently(argv)
        why = trouble(argv, answer)
        if why == "admin-approval":
            raise Stop("admin-approval")
        if why == "login" or why in PASSING:
            # It can also be this one command: a slow query, or an issue that the user may not see.
            status = self.ask_patiently(["acli", "jira", "auth", "status"])
            ending = login_trouble(status, "login-dropped")
            if ending:
                raise Stop(ending)
        return answer

    def ask_patiently(self, argv):
        answer = self.ask_once(argv)
        if trouble(argv, answer) in PASSING:
            self.retried += 1
            self.pause()
            answer = self.ask_once(argv)
        return answer

    def ask_once(self, argv):
        if not is_read_or_help(argv):
            raise NotARead
        self.asked += 1
        started = time.monotonic()
        answer = self.run(argv)
        self.slowest = max(self.slowest, time.monotonic() - started)
        return answer

    def settle(self, check, measure):
        """Judges twice before it fails something: colleagues work in Jira while the probe reads. Tells the verdict."""
        passed, facts = measure(False)
        if passed is False:
            passed, facts = measure(True)
        self.report.check(check, passed, **facts)
        return passed

    # The program and its login

    def version(self):
        answer = self.ask_once(["acli", "--version"])
        if answer.outcome == "not-started":
            raise Stop("acli-missing")
        succeeded = answer.outcome == "ended" and answer.exit == 0
        lines = plain(answer.stdout).splitlines() if succeeded else []
        found = next(filter(None, map(VERSION.fullmatch, map(str.strip, lines))), None)
        if found:
            self.report.info("version", **dict(zip(("major", "minor", "patch"), found.groups())))
        else:
            why = {"lines": written_lines(plain(answer.stdout))} if succeeded else failure_facts(answer)
            self.report.info("version", **outcome_facts(answer), **why)

    def login(self, subject, ending):
        """The site and the account of the login. Both stay in memory."""
        answer = self.ask_patiently(["acli", "jira", "auth", "status"])
        labels = status_labels(answer)
        counts = collections.Counter(label if label in LABELS else "other" for label, _ in labels)
        why = login_trouble(answer, ending)
        self.report.info(
            subject,
            **outcome_facts(answer),
            **(failure_facts(answer) if why else {}),
            lines=written_lines(plain(answer.stdout)),
            stderr_lines=written_lines(plain(answer.stderr)),
            **{f"label-{label}": counts[label] for label in (*LABELS, "other") if counts[label]},
        )
        if why:
            raise Stop(why)
        site = next((value for label, value in labels if label == "site"), None)
        named = {label: value for label, value in reversed(labels)}
        label = next((label for label in ACCOUNT_LABELS if label in named), None)
        account = named.get(label)
        if subject == "auth-before":
            kind = site_kind(site)
            self.report.check(
                "auth-site",
                counts["site"] == 1 and kind != "not-a-host",
                site=kind,
                site_scheme="://" in site if site else None,
            )
            self.report.check("auth-account", account is not None, account=account_kind(account), account_label=label)
        return site, account

    def help(self, name):
        command, needed, known = HELPS[name]
        answer = self.ask("jira", *command.split(), "--help")
        text = plain(answer.stdout) + "\n" + plain(answer.stderr)
        lines = {}
        for line in text.splitlines():
            flag = re.match(r"\s*(?:-\w,\s*)?(--[a-z][a-z-]*)", line)
            if flag:
                lines.setdefault(flag[1], line)
        flags = [f"--{flag}" for flag in f"{needed} {known}".split()]
        missing = [f"--{flag}" for flag in needed.split() if f"--{flag}" not in lines]
        facts = {flag: flag in lines for flag in flags}
        facts["other-flags"] = len(set(lines) - {*flags, "--help"})
        if name == "help-login":
            facts["token-from-stdin"] = bool(re.search(r"standard input|stdin", lines.get("--token", "")))
        if name == "help-comments":
            limit = re.search(r"\(default ([0-9]{1,4})\)", lines.get("--limit", ""))
            facts["limit-default"] = limit[1] if limit else None
            facts["order-default"] = default_order(lines.get("--order", ""))
        failure = {} if answer.outcome == "ended" and answer.exit == 0 else outcome_facts(answer)
        self.report.check(name, not missing and not failure, missing_flag=missing, **failure, **facts)

    # Lists

    def check_lists(self):
        """Checks the searches. Returns issues to look at closer, the user's own ones first."""
        nothing = self.search("search-empty", NOTHING, 100)
        passed = False if nothing.items else True if nothing.readable else None
        self.report.check("search-empty-items", passed, items=len(nothing.items))
        mine = self.search("search-assigned", MINE, 100)
        self.one_account(mine)
        unfinished = self.search("search-unfinished", UNFINISHED, 201)
        self.unfinished_scope(mine, unfinished)
        pages = [(MINE, 100, mine), (UNFINISHED, 201, unfinished)]
        projects = list(dict.fromkeys(project_of(key) for key in mine.keys if key))
        if projects:
            query = in_sprint(projects)
            sprint = self.search("search-sprint", query, 201)
            self.scope("search-sprint-scope", sprint, projects)
            pages.append((query, 201, sprint))
        else:
            self.report.check("search-sprint-answer", None, projects=0)
            recent = self.search("search-recent", RECENT, 5)
            projects = [project_of(key) for key in recent.keys if key]
            pages.append((RECENT, 5, recent))
        if projects:
            query = in_project(projects[0])
            project = self.search("search-project", query, 100)
            self.scope("search-project-scope", project, projects[:1])
            pages.append((query, 100, project))
        if not any(len(page.items) > 100 for _, _, page in pages):
            pages.append((RECENT, 201, self.search("search-many", RECENT, 201)))
        most = max(len(page.items) for _, _, page in pages)
        self.report.check("search-past-100", True if most > 100 else None, most=most)
        self.limits(pages)
        self.pages = [page for _, _, page in pages]
        issues = {}
        for item in (item for page in self.pages for item in page.items):
            issues.setdefault(key_of(item), item)
        issues.pop(None, None)
        return list(issues.values())

    def find(self, query, limit, paginate=True):
        paging = ["--paginate"] if paginate else []
        page = Page(
            self.ask(
                *("jira", "workitem", "search", "--jql", query + NEWEST),
                *("--fields", SEARCH_FIELDS, "--limit", str(limit), *paging, "--json"),
            )
        )
        self.keep_shapes("search", page)
        return page

    def keep_shapes(self, command, page):
        for item in page.items:
            self.shapes[command].add("item", item)
        for wrapper in page.wrappers:
            self.shapes[command].add("envelope", wrapper)

    def search(self, name, query, limit):
        page = self.find(query, limit)
        size = len(page.answer.stdout)
        self.report.info(name, limit=limit, **page.facts(), items=len(page.items), bytes=size)
        self.report.check(f"{name}-answer", page.readable)
        planned = page
        if not planned.readable:
            without_paging = self.find_plain(query, limit)
            page = page if page.items else without_paging
        if page.items and name != "search-empty":
            problems = collections.Counter(problem for item in page.items for problem in search_problems(item))
            keys = [key for key in page.keys if key]
            problems.update(some({"duplicates": len(keys) - len(set(keys))}))
            self.report.check(f"{name}-items", not problems, items=len(page.items), **problems)
            self.content(name, page.items)
        if planned.readable:
            self.complete(name, query, limit, planned)
        return page

    def find_plain(self, query, limit):
        """The same search without --paginate, for when the planned one disappoints."""
        page = self.find(query, limit, paginate=False)
        self.report.info("search-plain-limit", limit=limit, **page.facts(), items=len(page.items))
        return page

    def content(self, name, items):
        categories = collections.Counter()
        for item in items:
            _, category = status_of(item)
            known = isinstance(category, str) and category in CATEGORIES
            categories[f"category-{category if known else 'other'}"] += 1
        self.report.info(
            f"{name}-content",
            **categories,
            status_names=different(status_of(item)[0] for item in items),
            issue_types=different(part(fields_of(item), "issuetype", "name") for item in items),
            projects=different(project_of(key) for key in map(key_of, items) if key),
            unassigned=sum(fields_of(item).get("assignee") is None for item in items),
        )

    def complete(self, name, query, limit, page):
        """Whether a list that is shorter than its limit really has everything."""

        def measure(again):
            items = len((self.find(query, limit) if again else page).items)
            if items >= limit:
                return items == limit, {"items": items, "limit-reached": 1}
            counted = self.count(query)
            return None if counted is None else items == counted, {"items": items, "counted": counted}

        if self.settle(f"{name}-complete", measure) is False:
            self.find_plain(query, limit)

    def count(self, query):
        answer = self.ask("jira", "workitem", "search", "--jql", query + NEWEST, "--count")
        if answer.outcome != "ended" or answer.exit != 0:
            return None
        text = plain(answer.stdout)
        numbers = re.findall(r"(?<![\w.-])[0-9]{1,5}(?![\w-]|\.[0-9])", text)
        failed = re.search(r"error|fail|✗", text, re.IGNORECASE)
        return int(numbers[0]) if len(numbers) == 1 and not failed else None

    def one_account(self, mine):
        """Whether the user's own issues all name the same account: Terminus knows the user by it."""
        accounts = [part(fields_of(item), "assignee", "accountId") for item in mine.items]
        nameless = sum(not is_text(account) for account in accounts)
        passed = different(accounts) == 1 and not nameless if accounts else None
        facts = {"accounts": different(accounts), "no-assignee-id": nameless}
        self.report.check("assigned-one-account", passed, **facts)

    def unfinished_scope(self, mine, unfinished):
        def measure(again):
            whole = self.find(MINE, 100) if again else mine
            rest = self.find(UNFINISHED, 201) if again else unfinished
            done = sum(status_of(item)[1] == "done" for item in rest.items)
            facts = {"items": len(rest.items), "done": done}
            if len(whole.items) < 100:
                expected = {key_of(item) for item in whole.items if status_of(item)[1] != "done"}
                facts["differing"] = len(expected ^ set(rest.keys))
            return not done and not facts.get("differing"), facts

        if mine.items:
            self.settle("search-unfinished-scope", measure)
        else:
            self.report.check("search-unfinished-scope", None)

    def scope(self, check, page, projects):
        outside = sum(1 for key in page.keys if key and project_of(key) not in projects)
        self.report.check(check, not outside if page.items else None, items=len(page.items), outside=outside)

    def limits(self, pages):
        """Whether a small limit gives the start of the large list."""
        query, limit, page = next((entry for entry in pages if len(entry[2].items) > 2), (None, 0, None))
        if page is None:
            self.report.check("search-limits", None)
            return

        def measure(again):
            whole = (self.find(query, limit) if again else page).keys
            one, two = self.find(query, 1).keys, self.find(query, 2).keys
            same = bool(whole) and one[:1] == whole[:1] and two[:2] == whole[:2]
            return same and len(one) == 1 and len(two) == 2, {"one": len(one), "two": len(two), "same-order": same}

        if self.settle("search-limits", measure) is False:
            for size in (2, 201):
                self.find_plain(query, size)

    # Single issues

    def check_issues(self, issues):
        comments = self.scan_comments(issues)
        busiest = max(comments, key=comments.get)
        first = [item for item in issues if key_of(item) == busiest]
        details = self.details(first + varied([item for item in issues if key_of(item) != busiest]))
        if details:
            self.read_back(details)
            self.list_order(details)
        self.comment_selection(busiest, max(comments[busiest]))

    def view(self, key, fields):
        page = Page(self.ask("jira", "workitem", "view", key, "--fields", fields, "--json"), one=True)
        self.keep_shapes({STATUS_FIELDS: "view-status", COMMENT_FIELDS: "view-comments"}.get(fields, "view"), page)
        return page

    def details(self, issues):
        """Reads some issues in full. Returns pairs of the item in the list and the one in the view."""
        details, unreadable, refused = [], 0, 0
        for item in issues[: SAMPLES + 3]:
            if len(details) == SAMPLES:
                break
            page = self.view(key_of(item), DETAIL_FIELDS)
            self.answers["view", tuple(hashable(page.facts()))] += 1
            if page.items:
                details.append((item, page.items[0]))
            if not page.readable:
                hidden = page.answer.exit and reason_of(page.answer) in ("permission", "not-found")
                refused += bool(hidden)
                unreadable += not hidden
        facts = {"samples": len(details), "unreadable": unreadable, "refused": refused}
        if not details and not unreadable:
            self.report.verdict("MISSING", "view-sample", **facts)
            return details
        self.report.check("view-answer", not unreadable, **facts)
        if not details:
            self.fields_one_by_one(key_of(issues[0]))
            return details
        samples = len(details)
        other = sum(key_of(listed) != key_of(item) for listed, item in details)
        self.report.check("view-key", not other, samples=samples, **some({"other-key": other}))
        problems = collections.Counter(problem for _, item in details for problem in detail_problems(item))
        self.report.check("view-fields", not problems, samples=samples, **problems)
        unseen = {
            f"unseen-{field}": samples
            for field in OPTIONAL_FIELDS
            if not any(fields_of(item).get(field) for _, item in details)
        }
        self.report.check("view-optional-fields", None if unseen else True, samples=samples, **unseen)
        return details

    def fields_one_by_one(self, key):
        """Finds the field for which a view is refused."""
        for field in DETAIL_FIELDS.split(",")[1:]:
            page = self.view(key, f"key,{field}")
            self.report.info("view-field", field=field, **page.facts())

    def read_back(self, details):
        """Whether the short view, which confirms a new status, agrees with the long one and the list."""

        def measure(again):
            differing = 0
            for listed, item in details:
                key = key_of(listed)
                if again:
                    item = next(iter(self.view(key, DETAIL_FIELDS).items), {})
                page = self.view(key, STATUS_FIELDS)
                self.answers["view-status", tuple(hashable(page.facts()))] += 1
                short = page.items[0] if page.readable and page.items else {}
                same = key_of(short) == key and status_of(short) == status_of(item)
                differing += not (same and is_text(status_of(short)[0]))
            return not differing, {"samples": len(details), "differing": differing}

        self.settle("view-status", measure)
        differing = sum(status_of(listed) != status_of(item) for listed, item in details)
        self.report.check("view-like-list", not differing, samples=len(details), differing=differing)

    def list_order(self, details):
        """Lists have no dates. Only the views show whether a list is ordered by the last change."""
        sampled = {key_of(listed) for listed, _ in details}
        page = max(self.pages, key=lambda page: len(sampled.intersection(page.keys)))
        places = {key: place for place, key in enumerate(page.keys)}
        settled = self.started - datetime.timedelta(minutes=1)
        times = [(places.get(key_of(listed)), read_time(fields_of(item).get("updated"))[0]) for listed, item in details]
        known = sorted((place, moment) for place, moment in times if place is not None and moment)
        moments = [moment for _, moment in known if moment < settled]
        passed = moments == sorted(moments, reverse=True) if len(moments) > 1 else None
        self.report.check("search-order", passed, samples=len(moments), skipped=len(details) - len(moments))

    # Comments

    def comments(self, key, limit=None, newest_first=False):
        """One answer of the comment list. Without a limit it is asked to give all pages."""
        paging = ["--paginate"] if limit is None else ["--limit", str(limit)]
        order = ["--order=-created"] if newest_first else []
        page = Page(self.ask("jira", "workitem", "comment", "list", "--key", key, *paging, *order, "--json"))
        self.answers["comments", tuple(hashable(page.facts()))] += 1
        self.keep_shapes("comments", page)
        return page

    def scan_comments(self, issues):
        """The number of comments that some issues show, up to the first one that has more than Terminus shows."""
        found, pages = {}, []
        for item in issues[:SCANNED_FOR_COMMENTS]:
            page = self.comments(key_of(item), SHOWN_COMMENTS)
            pages.append(page)
            # The total only decides between equals: whether it can be trusted is what the probe has to find out.
            found[key_of(item)] = len(page.items), page.total or 0
            if len(page.items) >= SHOWN_COMMENTS and page.total != SHOWN_COMMENTS:
                break
        everyone = [comment for page in pages for comment in page.items]
        self.report.info(
            "comments-scanned",
            issues=len(pages),
            with_comments=sum(bool(page.items) for page in pages),
            most=max(len(page.items) for page in pages),
            total=max((page.total for page in pages if page.total is not None), default=None),
            total_known=sum(page.total is not None for page in pages),
        )
        unreadable = sum(not page.readable for page in pages)
        self.report.check("comments-answer", not unreadable, issues=len(pages), unreadable=unreadable)
        problems = collections.Counter(problem for comment in everyone for problem in comment_problems(comment))
        self.report.check("comments-fields", not problems if everyone else None, items=len(everyone), **problems)
        return found

    def comments_in_view(self, key):
        """The comments that the field `comment` of a view holds."""
        page = self.view(key, COMMENT_FIELDS)
        self.answers["view-comments", tuple(hashable(page.facts()))] += 1
        return Items([fields_of(item).get("comment") for item in page.items])

    def comment_selection(self, key, most):
        """Which way of asking gives the newest comments: --limit alone may well give the oldest.

        No answer is taken for the truth. Each is held against the comments of all answers together.
        """
        if most < 2:
            self.report.verdict("MISSING", "comments-sample", most=most)
            inside = self.comments_in_view(key)
            self.tell_way("view", inside, Placed({"view": inside}), SHOWN_COMMENTS)
            return
        measured = {}

        def measure(again):
            first, pages, inside = self.comments(key, SHOWN_COMMENTS), self.comments(key), self.comments_in_view(key)
            count = max(first.total or 0, *(len(answer.items) for answer in (first, pages, inside)))
            # At least one comment has to stay out, or a limit says nothing about the order.
            kept = min(SHOWN_COMMENTS, max(count - 1, 1))
            asked = {
                "descending-order": kept,
                "default-order": kept,
                "limit-total": max(count if first.total is None else first.total, 1),
                # An answer as long as its limit does not show where the comments end.
                "limit-above": count + 100,
            }
            answers = {
                "descending-order": self.comments(key, kept, newest_first=True),
                "default-order": self.comments(key, kept),
                "limit-total": self.comments(key, asked["limit-total"]),
                "limit-above": self.comments(key, asked["limit-above"]),
                "paginate": pages,
                "view": inside,
            }
            placed = Placed({**answers, "first": first})
            measured.update(answers=answers, asked=asked, placed=placed, kept=kept)
            by = [
                way
                for way, answer in answers.items()
                if placed.newest(way, kept) == kept and (asked.get(way) != kept or len(answer.items) == kept)
            ]
            items = len(answers["limit-total"].items)
            complete = items == placed.known and first.total in (None, placed.known)
            facts = {"measured-by": placed.measured_by, "by": by, "total": first.total, "known": placed.known}
            passed = complete and any(way != "view" for way in by)
            if passed and placed.known % 10 == 0 and "descending-order" not in by:
                # All answers can have ended at the size of a page, and nothing shows the other end of the list.
                passed = None
            return passed, {**facts, "items": items, "kept": kept}

        self.settle("comments-newest-20", measure)
        placed, kept = measured["placed"], measured["kept"]
        for way, answer in measured["answers"].items():
            self.tell_way(way, answer, placed, kept, measured["asked"].get(way))
        over = True if placed.known > SHOWN_COMMENTS else None
        self.report.check("comments-over-20", over, most=placed.known)

    def tell_way(self, way, answer, placed, kept, asked=None):
        self.report.info(
            "comments-way",
            by=way,
            asked=asked,
            items=len(answer.items),
            newest=placed.newest(way, kept),
            total=answer.total,
            order=placed.order(way),
        )


class Placed:
    """The comments of several answers in one order, the newest first.

    Ids tell them apart, or dates if fewer answers have ids. The date of a comment can come from another answer.
    Ids give the order if there are comments without any date.
    """

    def __init__(self, answers):
        lists = {way: answer.items for way, answer in answers.items()}

        def readable_answers(mark):
            return sum(None not in map(mark, items) for items in lists.values())

        mark_of = max((id_of, created_of), key=readable_answers)
        marks = {way: [mark_of(comment) for comment in items] for way, items in lists.items()}
        self.marks = {way: found for way, found in marks.items() if None not in found}
        created = {}
        for way, found in self.marks.items():
            for mark, comment in zip(found, lists[way]):
                if created_of(comment):
                    created.setdefault(mark, created_of(comment))
        seen = {mark for found in self.marks.values() for mark in found}
        without_marks = [len(items) for way, items in lists.items() if way not in self.marks]
        self.known = max(len(seen), *without_marks, 0)
        self.measured_by, self.newest_first = None, []
        if seen and seen <= set(created):
            self.measured_by = "created"
            self.newest_first = sorted(seen, key=lambda mark: (created[mark], number_of(mark) or 0), reverse=True)
        elif seen and None not in map(number_of, seen):
            self.measured_by = "id"
            self.newest_first = sorted(seen, key=number_of, reverse=True)

    def newest(self, way, kept):
        """How many of the newest comments an answer has."""
        return len(set(self.newest_first[:kept]).intersection(self.marks.get(way, ())))

    def order(self, way):
        places = {mark: place for place, mark in enumerate(self.newest_first)}
        found = [places.get(mark) for mark in self.marks.get(way, ())]
        if None in found or len(set(found)) < 2:
            return "unknown"
        if found == sorted(found):
            return "newest-first"
        return "oldest-first" if found == sorted(found, reverse=True) else "mixed"


def id_of(comment):
    value = comment.get("id")
    return str(value) if is_text(value) or type(value) is int else None


def created_of(comment):
    moments = (read_time(comment.get(name))[0] for name in CREATED_NAMES)
    return next((moment for moment in moments if moment), None)


def number_of(mark):
    return int(mark) if isinstance(mark, str) and re.fullmatch("[0-9]{1,18}", mark) else None


def status_labels(answer):
    """The `Label: value` lines of the login's status."""
    found = []
    for line in (plain(answer.stdout) + "\n" + plain(answer.stderr)).splitlines():
        labelled = re.match(r"[^\w]{0,8}([A-Za-z][\w -]{0,40}?)\s*:(?!//)\s*(\S.*?)\s*$", line)
        if labelled:
            found.append((labelled[1].lower().replace(" ", "-"), labelled[2]))
    return found


def login_trouble(answer, ending):
    """The sentence for the owner when there is no usable login, or None."""
    if answer.outcome == "timed-out":
        return "network"
    if answer.outcome != "ended":
        return None
    reason = reason_of(answer)
    if reason == "admin-approval":
        return reason
    if answer.exit != 0:
        return "network" if reason in PASSING else ending
    nameless = not any(label == "site" for label, _ in status_labels(answer))
    return ending if nameless and reason == "login" else None


def site_kind(site):
    host = re.sub(r"^https?://", "", site or "").rstrip("/").lower()
    if not re.fullmatch(r"[a-z0-9-]+(?:\.[a-z0-9-]+)+", host):
        return "not-a-host"
    known = {".atlassian.net": "atlassian-net", ".jira.com": "jira-com"}
    return next((kind for ending, kind in known.items() if host.endswith(ending)), "other-host")


def account_kind(account):
    if account is None:
        return None
    if "*" in account:
        return "masked"
    return "address" if re.fullmatch(r"\S+@\S+", account) else "other-text"


def default_order(line):
    default = re.search(r"\(default \"?([+-]?)(\w+)", line)
    if not default:
        return None
    if default[2] != "created":
        return "other-order"
    return "created-descending" if default[1] == "-" else "created-ascending"


def different(values):
    return len({value for value in values if isinstance(value, str)})


def hashable(facts):
    return ((name, tuple(value) if isinstance(value, list) else value) for name, value in facts.items())


def varied(items):
    """One issue of every type first: each type can have fields that the others leave empty."""
    seen, first, rest = set(), [], []
    for item in items:
        name = part(fields_of(item), "issuetype", "name")
        name = name if isinstance(name, str) else None
        (rest if name in seen else first).append(item)
        seen.add(name)
    return first + rest


def probe(run, write, pause=lambda: time.sleep(3)):
    """Runs all checks. `run` gets a command and returns an Answer; None when there is no `acli`."""
    report = Report(write)
    write(OWNER["started"])
    ending = "done"
    if run is None:
        ending = "acli-missing"
        report.verdict("MISSING", "acli-on-path")
    else:
        checks = Probe(run, report, pause)
        for step in (checks.check_everything, checks.tell_shapes):
            try:
                step()
            except Stop as stop:
                ending = stop.args[0]
                report.verdict("MISSING", "probe-finished", ending=ending)
            except KeyboardInterrupt:
                ending = "interrupted"
                report.verdict("MISSING", "probe-finished", ending=ending)
            except Exception as error:
                # Its message can quote an answer, so only its place is told.
                ending = "crashed"
                kind = type(error).__name__
                kind = kind if kind in CRASHES else "Exception"
                report.verdict("FAIL", "probe-finished", kind=kind, line=line_of(error))
    code = report.result()
    write(OWNER[ending])
    return code


def line_of(error):
    line, trace = 0, error.__traceback__
    while trace:
        if trace.tb_frame.f_code.co_filename == __file__:
            line = trace.tb_lineno
        trace = trace.tb_next
    return line


# --- Self-test -------------------------------------------------------------

SECRET = "PRIVATE_SENTINEL"
SECRET_NUMBER = 918273645


def secret_rich_text(kind="adf"):
    if kind == "plain":
        return SECRET
    document = {
        "type": "doc",
        "version": 1,
        "content": [
            {"type": "heading", "attrs": {"level": 2}, "content": [{"type": "text", "text": SECRET}]},
            {
                "type": "paragraph",
                "content": [
                    {
                        "type": "text",
                        "text": SECRET,
                        "marks": [{"type": "link", "attrs": {"href": f"https://{SECRET}.example"}}],
                    },
                    {"type": SECRET, "attrs": {SECRET: SECRET}},
                ],
            },
        ],
    }
    return json.dumps(document) if kind == "string" else document


def secret_person(number):
    return {
        "accountId": f"{SECRET}-{number}",
        "displayName": SECRET,
        "emailAddress": f"{SECRET}@example.com",
        "avatarUrls": {"48x48": f"https://{SECRET}.example"},
        SECRET: SECRET,
    }


def secret_time(minutes_ago):
    moment = datetime.datetime(2026, 12, 1, 12, 0) - datetime.timedelta(minutes=minutes_ago)
    return moment.strftime("%Y-%m-%dT%H:%M:%S.000+0300")


def secret_issue(number):
    """One invented issue. Even its project code is the secret, which is a valid code."""
    project = SECRET if number % 2 else f"{SECRET}_B"
    category = ("new", "indeterminate", "done", "undefined")[number % 4]
    return {
        "id": str(SECRET_NUMBER),
        "key": f"{project}-{number}",
        "self": f"https://{SECRET}.example/{number}",
        SECRET: {SECRET: SECRET},
        "fields": {
            "summary": f"{SECRET} {number}",
            "status": {
                "id": str(SECRET_NUMBER),
                "name": f"{SECRET} {category}",
                "statusCategory": {"id": 4, "key": category, "name": SECRET},
            },
            "issuetype": {"name": f"{SECRET} {number % 3}", "subtask": False, "hierarchyLevel": 0},
            "priority": {"name": SECRET, "iconUrl": SECRET} if number % 5 else None,
            "assignee": secret_person(1),
            "reporter": secret_person(2),
            **({"parent": {"key": f"{SECRET}-900", "fields": {"summary": SECRET}}} if number % 2 else {}),
            "description": secret_rich_text(),
            "subtasks": [{"key": f"{SECRET}-901", "fields": {"summary": SECRET}}] if number % 2 else [],
            "attachment": [{"filename": SECRET, "size": SECRET_NUMBER, "created": secret_time(number)}],
            "updated": secret_time(number),
            f"customfield_{SECRET}": SECRET,
        },
    }


def secret_comment(number):
    return {
        "id": str(SECRET_NUMBER + number),
        "author": secret_person(3),
        "body": secret_rich_text(),
        "created": secret_time(1000 - number),
        SECRET: SECRET,
    }


def said(value, exit_code=0, stderr=""):
    text = value if isinstance(value, str) else json.dumps(value)
    return Answer("ended", exit_code, text.encode(), stderr.encode())


class FakeJira:
    """Answers like `acli`, with the secret in everything that a person could have written.

    `changes` maps the name of a command to a function that gets the arguments and the good answer
    and returns another one.
    """

    def __init__(self, changes=None, assigned=40, comments=25):
        self.calls = []
        self.changes = changes or {}
        self.issues = [secret_issue(number) for number in range(1, 131)]
        self.assigned = self.issues[:assigned]
        self.most_comments = comments

    def __call__(self, argv):
        self.calls.append(list(argv))
        name, answer = self.answer(argv[1:])
        change = self.changes.get(name)
        return change(argv, answer) if change else answer

    def asked(self, *words):
        return [argv for argv in self.calls if argv[1 : 1 + len(words)] == list(words)]

    def answer(self, words):
        if words == ["--version"]:
            return "version", said(f"acli version 1.3.43-stable\n{SECRET} 10.20.30 is available")
        if words[-1] == "--help":
            return "help", said(self.help_text(words))
        if words[:3] == ["jira", "auth", "status"]:
            site = SECRET.lower().replace("_", "-")
            return "status", said(
                f"✓ Authenticated\n  Site: {site}.atlassian.net\n  Email: {SECRET}@example.com\n"
                f"  Authentication Type: oauth\n  {SECRET}: {SECRET}\n"
            )
        if words[:3] == ["jira", "workitem", "search"]:
            found = self.find(words[4])
            if words[-1] == "--count":
                return "count", said(f"✓ Number of work items in the search: {len(found)}")
            fields = words[6].split(",")
            return "search", said([self.pick(issue, fields) for issue in found[: int(words[8])]])
        if words[:3] == ["jira", "workitem", "view"]:
            issue = next(issue for issue in self.issues if issue["key"] == words[3])
            comments = self.comment_page(["", "", "", "", "", words[3]])
            issue = dict(issue, fields=dict(issue["fields"], comment=comments))
            return "view", said(self.pick(issue, words[5].split(",")))
        if words[:4] == ["jira", "workitem", "comment", "list"]:
            return "comments", said(self.comment_page(words))
        raise AssertionError("the probe asked for something unexpected")

    @staticmethod
    def pick(issue, fields):
        """The issue with the fields that were asked for, and one that nobody asked for."""
        kept = {name: value for name, value in issue["fields"].items() if name in fields or SECRET in name}
        return dict(issue, fields=kept)

    @staticmethod
    def help_text(words):
        """A help text as acli lays it out, with the flags and defaults of the command."""
        _, needed, known = next(entry for entry in HELPS.values() if entry[0].split() == words[1:-1])
        about = {
            "token": "Read token from standard input",
            "limit": "Maximum number of comments to return per page (default 50)",
            "order": 'Order comments by field (created, updated) (default "+created")',
        }
        flags = [f"  -x, --{flag} string   {about.get(flag, SECRET)}" for flag in f"{needed} {known}".split()]
        return "\n".join([SECRET, "Options:", *flags, f"      --{SECRET.lower()}   (default 7)", "  -h, --help"])

    def find(self, query):
        query = query[: -len(NEWEST)]
        if query == NOTHING:
            return []
        if query == MINE:
            return self.assigned
        if query == UNFINISHED:
            return [
                issue for issue in self.assigned if issue["fields"]["status"]["statusCategory"]["key"] != "done"
            ]
        projects = re.findall(r'"([^"]*)"', query)
        return [issue for issue in self.issues if not projects or issue["key"].rsplit("-", 1)[0] in projects]

    def comment_page(self, words):
        number = int(words[5].rsplit("-", 1)[1])
        count = self.most_comments if number == 3 else min(number % 3, self.most_comments)
        comments = [secret_comment(index) for index in range(count)]
        if "--order=-created" in words:
            comments.reverse()
        if "--limit" in words:
            comments = comments[: int(words[words.index("--limit") + 1])]
        return {"comments": comments, "total": count, "maxResults": 50, SECRET: SECRET}


def replace_with(value):
    return lambda argv, answer: value


def around(before=b"", after=b""):
    return lambda argv, answer: answer._replace(stdout=before + answer.stdout + after)


def reshape(change):
    """A change of the parsed answer. Answers that are not JSON stay as they are."""
    return lambda argv, answer: said(change(json.loads(answer.stdout)))


def without(name):
    """Takes a name out of every object of an answer."""

    def strip(value):
        if isinstance(value, dict):
            return {key: strip(child) for key, child in value.items() if key != name}
        return [strip(child) for child in value] if isinstance(value, list) else value

    return reshape(strip)


def scramble(luck):
    """Puts something unexpected in random places of an answer."""
    surprises = [SECRET, "", None, SECRET_NUMBER, 1.5, True, [], {}, [SECRET], {SECRET: SECRET}, [None], [[SECRET]]]

    def change(value):
        if luck.random() < 0.06:
            return luck.choice(surprises)
        if isinstance(value, dict):
            return {(SECRET if luck.random() < 0.04 else key): change(child) for key, child in value.items()}
        return [change(child) for child in value] if isinstance(value, list) else value

    return reshape(change)


COMMANDS = ("version", "help", "status", "search", "count", "view", "comments")


class SelfTest(unittest.TestCase):
    maxDiff = None

    def look(self, jira):
        """Runs the probe on a made-up Jira, and checks what has to hold for every answer there is."""
        out = io.TextIOWrapper(io.BytesIO(), encoding="utf-8")
        err = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = probe(jira, print_line, pause=lambda: None)
        out.flush()
        stdout, stderr = out.buffer.getvalue().decode(), err.getvalue()
        self.assertEqual(stderr, "")
        for secret in (SECRET, SECRET.replace("_", "-"), str(SECRET_NUMBER), "example.com"):
            self.assertNotIn(secret.lower(), (stdout + stderr).lower())
        lines = stdout.splitlines()
        self.assertEqual([line for line in lines if not line_matches_report_grammar(line)], [])
        self.assertNotIn(WITHHELD, lines)
        self.assertEqual([line for line in lines if "probe-finished" in line and "kind=" in line], [])
        calls = jira.calls if jira else []
        self.assertEqual([argv for argv in calls if not is_read_or_help(argv)], [])
        refused_transition_calls = [argv for argv in calls if "transition" in argv and argv[-1] != "--help"]
        self.assertEqual(refused_transition_calls, [])
        self.assertIn(code, (COMPATIBLE, FAILED, MISSING))
        self.assertIn(lines[-1], OWNER.values())
        return code, lines

    def assertLine(self, lines, start):
        self.assertTrue([line for line in lines if (line + " ").startswith(start + " ")], f"no line: {start}")

    # What the report may say

    def test_report_never_discloses_values(self):
        broken = {
            "cut off": lambda argv, answer: answer._replace(stdout=answer.stdout[: len(answer.stdout) // 2]),
            "not JSON": replace_with(said(f"✗ {SECRET} [{SECRET}] {{{SECRET}}}")),
            "nothing": replace_with(said("")),
            "null": replace_with(said("null")),
            "refused": replace_with(said("", 1, f"✗ Error: field '{SECRET}' is not allowed {SECRET_NUMBER}")),
            "refused on stdout": replace_with(said(f"Error: {SECRET}", 1)),
            "error object": replace_with(said({"errorMessages": [SECRET], "errors": {SECRET: SECRET}})),
            "not UTF-8": around(before=b"\xff\xfe"),
            "with a notice": lambda argv, answer: answer._replace(stderr=f"{SECRET} {SECRET_NUMBER}".encode()),
            "too deep": replace_with(said("[" * 200000)),
            "too large": replace_with(Answer("too-large", None, SECRET.encode(), b"")),
            "crashed": replace_with(Answer("ended", -11, SECRET.encode(), SECRET.encode())),
        }
        self.look(FakeJira())
        for command in COMMANDS:
            for name, change in broken.items():
                with self.subTest(command=command, answer=name):
                    self.look(FakeJira({command: change}))

    def test_scrambled_answers_neither_leak_nor_crash(self):
        for seed in range(150):
            with self.subTest(seed=seed):
                change = scramble(random.Random(seed))
                self.look(FakeJira({"search": change, "view": change, "comments": change}))

    def test_grammar_refuses_everything_else(self):
        for line in (
            "",
            SECRET,
            "PASS ABC-1",
            "PASS view-key ABC-1",
            "PASS view-key samples=5\n",
            "PASS view-key samples=٥",
            "PASS view-key samples=9182736450",
            "INFO search-assigned envelope=ABC",
            "INFO search-assigned list-name=summary",
            "SHAPE view item.fields.customfield_10016 string=1",
            "SHAPE view item.fields.summary",
            "SHAPE view item.fields.summary string=ABC-1",
            "ADF view nodes ABC=1",
            f"{OWNER['done']} ABC-1",
        ):
            with self.subTest(line=line):
                self.assertFalse(line_matches_report_grammar(line))
        out = []
        Report(out.append).info("search-assigned", envelope=SECRET)
        self.assertEqual(out, [WITHHELD])

    def test_a_crash_says_only_where(self):
        def crash(argv, answer):
            raise KeyError(SECRET)

        lines = []
        self.assertEqual(probe(FakeJira({"view": crash}), lines.append, pause=lambda: None), FAILED)
        self.assertIn(f"FAIL probe-finished kind=KeyError line={crash.__code__.co_firstlineno + 1}", lines)
        self.assertNotIn(SECRET, "\n".join(lines))
        self.assertEqual(lines[-1], OWNER["crashed"])

    # What the probe may run

    def test_probe_cannot_write(self):
        for words in (
            [],
            ["jira", "workitem", "transition", "--key", "ABC-1", "--status", "Done", "--yes", "--json"],
            ["jira", "workitem", "transition", "--key", "ABC-1", "--status", "Done", "--help"],
            ["jira", "workitem", "comment", "create", "--key", "ABC-1", "--body", "x"],
            ["jira", "workitem", "edit", "--key", "ABC-1", "--summary", "x"],
            ["jira", "auth", "login", "--web"],
            ["jira", "auth", "logout"],
            ["jira", "workitem", "view", "ABC-1", "--web"],
            ["jira", "workitem", "view", "--web", "--fields", STATUS_FIELDS, "--json"],
            ["jira", "workitem", "view", "abc-1", "--fields", STATUS_FIELDS, "--json"],
            ["jira", "workitem", "view", "ABC-1\n", "--fields", STATUS_FIELDS, "--json"],
            ["jira", "workitem", "view", "ABC-1", "--fields", "*all", "--json"],
            ["jira", "workitem", "search", "--jql", f"text ~ x{NEWEST}", "--count"],
            ["jira", "workitem", "search", "--jql", f"project in () AND sprint in openSprints(){NEWEST}", "--count"],
            ["jira", "workitem", "search", "--jql", f"{MINE}{NEWEST}", "--web"],
            ["jira", "workitem", "comment", "list", "--key", "ABC-1", "--limit", "0", "--json"],
        ):
            with self.subTest(words=words):
                self.assertFalse(is_read_or_help(["acli", *words]))
                jira, lines = FakeJira(), []
                with self.assertRaises(NotARead):
                    Probe(jira, Report(lines.append), pause=lambda: None).ask(*words)
                self.assertEqual((jira.calls, lines), ([], []))
        self.assertFalse(is_read_or_help(["sh", "jira", "auth", "status"]))
        self.assertTrue(is_read_or_help(["acli", "jira", "workitem", "transition", "--help"]))

    def test_asks_exactly_what_was_agreed(self):
        jira = FakeJira()
        self.look(jira)
        sprint = f'project in ("{SECRET}","{SECRET}_B") AND sprint in openSprints(){NEWEST}'
        for query, limit in (
            (MINE + NEWEST, 100),
            (UNFINISHED + NEWEST, 201),
            (sprint, 201),
            (f'project = "{SECRET}"{NEWEST}', 100),
            (MINE + NEWEST, 1),
            (MINE + NEWEST, 2),
        ):
            search = f"acli jira workitem search --jql Q --fields {SEARCH_FIELDS} --limit {limit} --paginate --json"
            self.assertIn([query if word == "Q" else word for word in search.split()], jira.calls)
        views = [argv for argv in jira.asked("jira", "workitem", "view") if argv[-1] == "--json"]
        self.assertEqual(len([argv for argv in views if argv[6] == DETAIL_FIELDS]), 5)
        self.assertEqual(len([argv for argv in views if argv[6] == STATUS_FIELDS]), 5)
        self.assertIn(f"{SECRET}-3", [argv[4] for argv in views])
        self.assertEqual(len(jira.asked("jira", "auth", "status")), 2)

    # What the report says

    def test_a_jira_as_expected_passes(self):
        code, lines = self.look(FakeJira())
        self.assertEqual([line for line in lines if line.startswith(("FAIL", "MISSING", "UNVERIFIED"))], [])
        self.assertEqual(code, COMPATIBLE)
        for start in (
            "INFO version major=1 minor=3 patch=43",
            "PASS auth-site site=atlassian-net",
            "PASS auth-stable",
            "PASS search-limits",
            "PASS search-past-100",
            "PASS search-order",
            "PASS view-key samples=5",
            "PASS help-comments --key=1 --limit=1 --json=1 --order=1 --paginate=1 other-flags=1"
            " limit-default=50 order-default=created-ascending",
            "PASS comments-newest-20 measured-by=created by=descending-order by=limit-total by=limit-above by=paginate"
            " by=view total=25 known=25 items=25 kept=20",
            "INFO comments-way by=descending-order asked=20 items=20 newest=20 total=25 order=newest-first",
            "INFO comments-way by=default-order asked=20 items=20 newest=15 total=25 order=oldest-first",
            "INFO comments-way by=limit-above asked=125 items=25 newest=20 total=25 order=oldest-first",
            "INFO comments-way by=view items=25 newest=20 total=25 order=oldest-first",
            "SHAPE search item.fields.status.statusCategory.key",
            "SHAPE view item.fields.description object=5 adf=5",
            "SHAPE comments envelope.total",
            "INFO view-comments times=1 outcome=ok exit=0 envelope=single-object documents=1",
            "SHAPE view-comments item.fields.comment.comments[].created string=25",
        ):
            self.assertLine(lines, start)
        self.assertEqual(lines[-1], OWNER["done"])

    def test_shapes_count_what_is_absent_empty_or_unknown(self):
        _, lines = self.look(FakeJira())
        self.assertLine(lines, "SHAPE view item.fields.parent object=2 absent=3")
        self.assertLine(lines, "SHAPE view item.fields.subtasks array=5 empty=3")
        self.assertLine(lines, "SHAPE view item object=5 other=5")
        self.assertLine(lines, "SHAPE view item.fields.assignee object=5 unused=5 other=5")

    def test_other_shapes_are_named(self):
        def flat(issues):
            return [dict(issue["fields"], key=issue["key"]) for issue in issues]

        text = {"adf-in-string": secret_rich_text("string"), "plain-string": secret_rich_text("plain")}
        for command, change, expected in (
            ("search", reshape(lambda found: {"issues": found, "total": 1}), "PASS search-assigned-answer"),
            ("search", reshape(lambda found: {SECRET: found}), "FAIL search-assigned-answer"),
            ("search", reshape(flat), "FAIL search-assigned-items items=40 no-fields=40"),
            ("search", without("statusCategory"), "FAIL search-assigned-items items=40 no-category=40"),
            ("search", without("accountId"), "FAIL assigned-one-account"),
            ("search", reshape(lambda found: [None for _ in found]), "FAIL search-assigned-answer"),
            ("search", around(before=b"Done\n"), "FAIL search-assigned-answer"),
            ("search", around(after=b"[]"), "FAIL search-assigned-answer"),
            ("view", reshape(lambda issue: [issue]), "FAIL view-answer"),
            ("view", reshape(lambda issue: dict(issue, key="ABC-1")), "FAIL view-key"),
            ("view", without("updated"), "FAIL view-fields"),
            ("view", without("subtasks"), "UNVERIFIED view-optional-fields samples=5 unseen-subtasks=5"),
            ("comments", reshape(lambda page: page["comments"]), "PASS comments-newest-20"),
            ("comments", without("created"), "PASS comments-newest-20 measured-by=created by=descending-order"),
            ("comments", without("created"), "FAIL comments-fields items=23 no-created=23"),
            ("comments", reshape(lambda page: dict(page, key="ABC-1")), "PASS comments-newest-20"),
            ("comments", reshape(lambda page: dict(page, comments=None)), "FAIL comments-newest-20"),
            ("search", reshape(lambda found: found + found[:1]), "FAIL search-assigned-items items=41 duplicates=1"),
            ("comments", without("author"), "FAIL comments-fields"),
        ):
            with self.subTest(command=command, expected=expected):
                _, lines = self.look(FakeJira({command: change}))
                self.assertLine(lines, expected)
        for kind, value in text.items():
            change = reshape(lambda issue, value=value: dict(issue, fields=dict(issue["fields"], description=value)))
            _, lines = self.look(FakeJira({"view": change}))
            self.assertLine(lines, f"SHAPE view item.fields.description string=5 {kind}=5")

    def test_a_limit_that_does_nothing_fails(self):
        jira = FakeJira()

        def everything(argv, answer):
            return said([jira.pick(issue, SEARCH_FIELDS.split(",")) for issue in jira.find(argv[5])])

        jira.changes["search"] = everything
        code, lines = self.look(jira)
        self.assertEqual(code, FAILED)
        self.assertLine(lines, "FAIL search-limits")
        self.assertIn("--json", jira.asked("jira", "workitem", "search")[-1])
        self.assertLine(lines, "INFO search-plain-limit")

    def test_a_page_that_ends_too_early_fails(self):
        def thirty(argv, answer):
            return said(json.loads(answer.stdout)[:30])

        code, lines = self.look(FakeJira({"search": thirty}))
        self.assertEqual(code, FAILED)
        self.assertLine(lines, "FAIL search-assigned-complete items=30 counted=40")

    def test_a_field_that_a_view_refuses_is_named(self):
        def refuse(argv, answer):
            refused = "attachment" in argv[6].split(",")
            return said("", 1, f"Error: field 'attachment' is not allowed {SECRET}") if refused else answer

        code, lines = self.look(FakeJira({"view": refuse}))
        self.assertEqual(code, FAILED)
        self.assertLine(lines, "INFO view-field field=attachment outcome=refused exit=1 reason=field-refused")
        self.assertLine(lines, "INFO view-field field=parent outcome=ok")

    # Which comments an answer holds

    def test_comments_without_dates_are_ordered_by_id(self):
        _, lines = self.look(FakeJira({"comments": without("created"), "view": without("created")}))
        self.assertLine(lines, "PASS comments-newest-20 measured-by=id by=descending-order by=limit-total")

    def test_comments_without_date_and_id_fail(self):
        def bare(page):
            return dict(page, comments=[{"author": SECRET, "body": SECRET} for _ in page["comments"]])

        code, lines = self.look(FakeJira({"comments": reshape(bare)}))
        self.assertEqual(code, FAILED)
        self.assertLine(lines, "FAIL comments-newest-20 measured-by=created by=view total=25 known=25")
        self.assertLine(lines, "INFO comments-way by=limit-total asked=25 items=25 newest=0")

    def test_a_total_that_counts_only_the_page_fails(self):
        change = reshape(lambda page: dict(page, total=len(page["comments"])))
        code, lines = self.look(FakeJira({"comments": change}, comments=57))
        self.assertEqual(code, FAILED)
        start = "FAIL comments-newest-20 measured-by=created by=descending-order by=limit-above by=paginate"
        self.assertLine(lines, start + " by=view total=20 known=57")
        self.assertLine(lines, "INFO comments-way by=limit-total asked=20 items=20 newest=0 total=20")
        self.assertLine(lines, "PASS comments-over-20 most=57")

    def test_comments_that_only_the_view_has_are_missed(self):
        def fifty(page):
            return {"comments": page["comments"][:50]}

        code, lines = self.look(FakeJira({"comments": reshape(fifty)}, comments=80))
        self.assertEqual(code, FAILED)
        start = "FAIL comments-newest-20 measured-by=created by=descending-order by=view known=80 items=50"
        self.assertLine(lines, start)
        self.assertLine(lines, "INFO comments-way by=paginate items=50 newest=0 order=oldest-first")
        self.assertLine(lines, "INFO comments-way by=view items=80 newest=20 total=80")

    def test_a_capped_limit_fails_and_names_the_ways_that_work(self):
        def capped(argv, answer):
            page = json.loads(answer.stdout)
            return said(dict(page, comments=page["comments"][:100])) if "--limit" in argv else answer

        code, lines = self.look(FakeJira({"comments": capped}, comments=150))
        self.assertEqual(code, FAILED)
        start = "FAIL comments-newest-20 measured-by=created by=descending-order by=paginate by=view total=150"
        self.assertLine(lines, start + " known=150 items=100")
        self.assertLine(lines, "INFO comments-way by=limit-total asked=150 items=100 newest=0 total=150")

    def test_newer_comments_in_the_descending_answer_alone_are_enough_to_object(self):
        def short(argv, answer):
            comments = json.loads(answer.stdout)["comments"][:20]
            return said({"comments": comments, "total": len(comments)})

        code, lines = self.look(FakeJira({"comments": short, "view": without("comment")}, comments=57))
        self.assertEqual(code, FAILED)
        self.assertLine(lines, "FAIL comments-newest-20 measured-by=created by=descending-order total=20 known=39")

    def test_a_comment_limit_that_does_nothing_is_not_recommended(self):
        def everything(argv, answer):
            comments = [secret_comment(index) for index in range(25 if argv[6].endswith("-3") else 0)]
            return said({"comments": comments, "total": len(comments)})

        _, lines = self.look(FakeJira({"comments": everything}))
        start = "PASS comments-newest-20 measured-by=created by=limit-total by=limit-above by=paginate by=view"
        self.assertLine(lines, start)
        self.assertLine(lines, "INFO comments-way by=default-order asked=20 items=25 newest=20")

    def test_an_answer_as_long_as_its_limit_is_no_proof_of_the_end(self):
        def fifty_without_a_limit(argv, answer):
            if not argv[6].endswith("-3"):
                return answer
            limit = int(argv[argv.index("--limit") + 1]) if "--limit" in argv else 50
            return said({"comments": [secret_comment(index) for index in range(57)][:limit]})

        jira = FakeJira({"comments": fifty_without_a_limit, "view": without("comment")}, comments=57)
        code, lines = self.look(jira)
        self.assertEqual(code, FAILED)
        self.assertLine(lines, "FAIL comments-newest-20 measured-by=created by=limit-above known=57 items=50 kept=20")
        self.assertLine(lines, "INFO comments-way by=limit-above asked=150 items=57 newest=20")

    def test_a_round_count_without_a_working_order_is_not_trusted(self):
        def first_fifty(argv, answer):
            count = 80 if argv[6].endswith("-3") else 0
            limit = int(argv[argv.index("--limit") + 1]) if "--limit" in argv else 50
            return said({"comments": [secret_comment(index) for index in range(count)][: min(limit, 50)]})

        _, lines = self.look(FakeJira({"comments": first_fifty, "view": without("comment")}))
        start = "UNVERIFIED comments-newest-20 measured-by=created by=limit-total by=limit-above by=paginate known=50"
        self.assertLine(lines, start)

    def test_a_wrong_total_does_not_choose_the_issue(self):
        code, lines = self.look(FakeJira({"comments": reshape(lambda page: dict(page, total=50))}))
        self.assertEqual(code, FAILED)
        self.assertLine(lines, "INFO comments-scanned issues=3 with-comments=3 most=20 total=50 total-known=3")
        start = "FAIL comments-newest-20 measured-by=created by=descending-order by=limit-total by=limit-above"
        self.assertLine(lines, start + " by=paginate by=view total=50 known=25")

    def test_newest_first_by_default(self):
        def turned(argv, answer):
            count = 25 if argv[6].endswith("-3") else 0
            comments = [secret_comment(index) for index in reversed(range(count))]
            if "--limit" in argv:
                comments = comments[: int(argv[argv.index("--limit") + 1])]
            return said({"comments": comments, "total": count})

        _, lines = self.look(FakeJira({"comments": turned}))
        self.assertLine(lines, "PASS comments-newest-20 measured-by=created by=descending-order by=default-order")
        self.assertLine(lines, "INFO comments-way by=default-order asked=20 items=20 newest=20 total=25")

    # What a failure is worth

    def test_a_list_that_ends_early_is_asked_without_paging(self):
        def one_page(argv, answer):
            return said(json.loads(answer.stdout)[:100]) if "--paginate" in argv else answer

        jira = FakeJira({"search": one_page})
        code, lines = self.look(jira)
        self.assertEqual(code, FAILED)
        place = lines.index("FAIL search-sprint-complete items=100 counted=130")
        self.assertTrue(lines[place + 1].startswith("INFO search-plain-limit limit=201 outcome=ok"))
        self.assertIn(" items=130", lines[place + 1])
        searches = [argv for argv in jira.asked("jira", "workitem", "search") if "openSprints" in " ".join(argv)]
        self.assertEqual(len([argv for argv in searches if not {"--paginate", "--count"}.intersection(argv)]), 1)

    def test_an_answer_in_two_documents_is_asked_without_paging(self):
        def halves(argv, answer):
            found = json.loads(answer.stdout)
            half = len(found) // 2
            return said(json.dumps(found[:half]) + json.dumps(found[half:])) if "--paginate" in argv else answer

        _, lines = self.look(FakeJira({"search": halves}))
        place = lines.index("FAIL search-assigned-answer")
        self.assertTrue(lines[place + 1].startswith("INFO search-plain-limit limit=100 outcome=ok"))
        self.assertLine(lines, "PASS search-assigned-items items=40")

    def test_version_comes_only_from_the_version_answer(self):
        proxy = "proxyconnect tcp: dial tcp 10.20.30.40:8080: connection refused"
        notice = "Version 1.9.77 is available, acli version 1.9.77 is available"
        for answer, expected in (
            (said("acli version 1.3.43-stable"), "INFO version major=1 minor=3 patch=43"),
            (said("acli version v1.3.43 (0123abc)"), "INFO version major=1 minor=3 patch=43"),
            (said("acli version 1.3.43-stable", 0, notice), "INFO version major=1 minor=3 patch=43"),
            (said(f"{notice}\nacli version 1.3.43-stable"), "INFO version major=1 minor=3 patch=43"),
            (said("", 1, proxy), "INFO version outcome=refused exit=1 reason=network"),
            (said(proxy, 1), "INFO version outcome=refused exit=1 reason=network"),
            (said("", 0, "acli version 1.3.43"), "INFO version outcome=ok exit=0 lines=0"),
            (said(proxy), "INFO version outcome=ok exit=0 lines=1"),
            (said("acli version 10.20.30.40"), "INFO version outcome=ok exit=0 lines=1"),
        ):
            with self.subTest(answer=answer):
                _, lines = self.look(FakeJira({"version": replace_with(answer)}))
                self.assertEqual([line for line in lines if (line + " ").startswith(expected + " ")], lines[1:2])
                self.assertFalse(re.search("=(?:10|20|30|77|8080)$", lines[1]))

    def test_a_number_in_a_failed_count_is_no_count(self):
        failed = said("✗ Error: could not reach port 8080")
        _, lines = self.look(FakeJira({"count": replace_with(failed)}))
        self.assertLine(lines, "UNVERIFIED search-assigned-complete items=40")
        self.assertNotIn("8080", "\n".join(lines))

    def test_no_words_are_taken_from_the_data_of_an_answer(self):
        def cut(outcome, exit_code, stderr=b""):
            start = b'[{"key": "ABC-1", "fields": {"summary": "unauthorized jql field'
            return replace_with(Answer(outcome, exit_code, start, stderr))

        sentence = replace_with(Answer("too-large", None, b"unauthorized jql field", b""))
        for change, expected in (
            (sentence, "INFO search-assigned limit=100 outcome=too-large text-before=1 items=0"),
            (cut("too-large", None), "INFO search-assigned limit=100 outcome=too-large cut-off=1 items=0"),
            (cut("timed-out", None), "INFO search-assigned limit=100 outcome=timed-out cut-off=1 items=0"),
            (cut("ended", 0), "INFO search-assigned limit=100 outcome=ok exit=0 envelope=none documents=0 cut-off=1"),
            (
                cut("ended", 1, b"Error: unknown flag"),
                "INFO search-assigned limit=100 outcome=refused exit=1 reason=unknown-flag said=error said=unknown"
                " said=flag cut-off=1",
            ),
        ):
            with self.subTest(expected=expected):
                self.assertLine(self.look(FakeJira({"search": change}))[1], expected)

    def test_an_empty_search_that_was_refused_shows_nothing(self):
        _, lines = self.look(FakeJira({"search": replace_with(said("", 1, "Error: something"))}))
        self.assertLine(lines, "UNVERIFIED search-empty-items items=0")
        self.assertFalse([line for line in lines if line.startswith("PASS search")])

    def test_help_says_how_comments_are_ordered(self):
        for default, expected in (
            ('(default "-created")', "order-default=created-descending"),
            ("(default created)", "order-default=created-ascending"),
            ('(default "+updated")', "order-default=other-order"),
        ):
            with self.subTest(default=default):
                change = lambda argv, answer, default=default: said(
                    answer.stdout.decode().replace('(default "+created")', default)
                )
                _, lines = self.look(FakeJira({"help": change}))
                self.assertTrue([line for line in lines if line.startswith("PASS help-comments") and expected in line])

    def test_a_flag_that_is_gone_is_named(self):
        def gone(argv, answer):
            return said(answer.stdout.decode().replace("--yes ", "--sure ").replace("(default 50)", ""))

        code, lines = self.look(FakeJira({"help": gone}))
        self.assertEqual(code, FAILED)
        self.assertLine(lines, "FAIL help-transition missing-flag=--yes --key=1 --status=1 --yes=0 --json=1")
        self.assertFalse([line for line in lines if "limit-default" in line])

    def test_a_refused_paging_flag_does_not_end_the_search(self):
        def refuse(argv, answer):
            return said("", 1, "Error: unknown flag: --paginate") if "--paginate" in argv else answer

        code, lines = self.look(FakeJira({"search": refuse}))
        self.assertEqual(code, FAILED)
        self.assertLine(lines, "INFO search-assigned limit=100 outcome=refused exit=1 reason=unknown-flag")
        self.assertLine(lines, "INFO search-plain-limit limit=100 outcome=ok")
        self.assertLine(lines, "PASS view-key samples=5")

    def test_an_issue_that_the_user_may_not_see_is_skipped(self):
        def hide(argv, answer):
            return said("", 1, "Error: 401 Unauthorized") if argv[4].endswith("-2") else answer

        code, lines = self.look(FakeJira({"view": hide}))
        self.assertEqual(lines[-1], OWNER["done"])
        self.assertLine(lines, "PASS view-key samples=5")

    def test_an_error_in_json_names_its_reason(self):
        change = replace_with(said({"errorMessages": [f"Error in the JQL Query: {SECRET}"], "errors": {}}))
        code, lines = self.look(FakeJira({"search": change}))
        self.assertEqual(code, FAILED)
        start = "INFO search-assigned limit=100 outcome=ok exit=0 envelope=error-object documents=1 reason=query-refused"
        self.assertLine(lines, start)

    def test_count_is_read_from_a_sentence(self):
        for sentence in ("Found 40.", f"✓ {SECRET}: 40", "40"):
            with self.subTest(sentence=sentence):
                jira = FakeJira({"count": replace_with(said(sentence, 0, "Version 1.3.50 is available"))})
                self.assertLine(self.look(jira)[1], "PASS search-assigned-complete items=40 counted=40")

    def test_nothing_assigned_is_fine(self):
        jira = FakeJira(assigned=0)
        code, lines = self.look(jira)
        self.assertEqual(code, COMPATIBLE)
        self.assertLine(lines, "PASS search-assigned-complete items=0 counted=0")
        self.assertLine(lines, "UNVERIFIED search-sprint-answer")
        self.assertFalse([argv for argv in jira.calls if any("openSprints" in word for word in argv)])
        recent = [argv for argv in jira.calls if RECENT + NEWEST in argv and "5" in argv]
        self.assertEqual(len(recent), 1)

    def test_no_issue_at_all_is_a_missing_sample(self):
        jira = FakeJira(assigned=0)
        jira.issues = []
        code, lines = self.look(jira)
        self.assertEqual(code, MISSING)
        self.assertLine(lines, "MISSING issue-sample")

    def test_few_comments_still_show_which_ones_a_limit_keeps(self):
        code, lines = self.look(FakeJira(comments=6))
        self.assertEqual(code, COMPATIBLE)
        self.assertLine(lines, "PASS comments-newest-20")
        self.assertLine(lines, "UNVERIFIED comments-over-20")
        code, lines = self.look(FakeJira(comments=0))
        self.assertEqual(code, MISSING)
        self.assertLine(lines, "MISSING comments-sample")
        self.assertLine(lines, "INFO comments-way by=view items=0")

    # Endings

    def test_the_owner_reads_what_to_do(self):
        gone = said("", 1, f"✗ Error: unauthorized: use 'acli jira auth login' to authenticate {SECRET}")
        offline = said("", 1, f'Error: Get "https://{SECRET}": dial tcp: lookup {SECRET}: no such host')
        late = Answer("timed-out", None, b"", b"")
        approval = said("", 1, f'Your site admin must authorize this app for the site "{SECRET}"')
        for ending, jira in (
            ("acli-missing", None),
            ("acli-missing", FakeJira({"version": replace_with(Answer("not-started", None, b"", b""))})),
            ("login-missing", FakeJira({"status": replace_with(gone)})),
            ("login-missing", FakeJira({"status": replace_with(said("✗ Not logged in"))})),
            ("network", FakeJira({"status": replace_with(offline)})),
            ("network", FakeJira({"status": replace_with(late)})),
            ("admin-approval", FakeJira({"search": replace_with(approval)})),
        ):
            with self.subTest(ending=ending):
                code, lines = self.look(jira)
                self.assertEqual((code, lines[-1]), (MISSING, OWNER[ending]))

    def test_a_login_that_drops_midway_ends_the_probe(self):
        jira = FakeJira({"view": replace_with(said("", 1, "Error: unauthorized"))})

        def once(argv, answer):
            return answer if len(jira.asked("jira", "auth", "status")) == 1 else said("", 1, "Error: unauthorized")

        jira.changes["status"] = once
        code, lines = self.look(jira)
        self.assertEqual((code, lines[-1]), (MISSING, OWNER["login-dropped"]))
        # The same sentence comes again when the other login drops too, so it has to end that circle.
        self.assertIn("API anahtarıyla da düştüyse", lines[-1])
        self.assertIn("sohbete yaz", lines[-1])
        self.assertLine(lines, "SHAPE search item")

    def test_one_failure_is_asked_again(self):
        failed = []

        def flaky(argv, answer):
            if argv in failed:
                return answer
            failed.append(argv)
            return said("", 1, "Error: 503 Service Unavailable")

        code, lines = self.look(FakeJira({"comments": flaky}))
        self.assertEqual(code, COMPATIBLE)
        self.assertTrue([line for line in lines if line.startswith("INFO calls") and "retried=0" not in line])

    def test_only_one_slow_command_is_no_broken_network(self):
        def slow(argv, answer):
            return Answer("timed-out", None, b"", b"") if any("openSprints" in word for word in argv) else answer

        code, lines = self.look(FakeJira({"search": slow}))
        self.assertEqual((code, lines[-1]), (FAILED, OWNER["done"]))
        self.assertLine(lines, "FAIL search-sprint-answer")
        self.assertLine(lines, "PASS view-key")

    def test_interruption(self):
        def stop(argv, answer):
            raise KeyboardInterrupt

        code, lines = self.look(FakeJira({"count": stop, "view": stop}))
        self.assertEqual((code, lines[-1]), (MISSING, OWNER["interrupted"]))

    # Real processes

    def run_python(self, source, **limits):
        return run_program([sys.executable, "-I", "-c", source], **limits)

    def test_both_streams_and_the_exit_code_are_kept(self):
        answer = self.run_python("import sys; print('a'); print('b', file=sys.stderr); sys.exit(3)")
        self.assertEqual(answer, Answer("ended", 3, b"a\n", b"b\n"))
        self.assertEqual(run_program(["/nonexistent/acli"]).outcome, "not-started")

    def test_a_program_cannot_wait_for_input(self):
        self.assertEqual(self.run_python("import sys; print(len(sys.stdin.read()))").stdout, b"0\n")

    def test_deadline(self):
        started = time.monotonic()
        self.assertEqual(self.run_python("import time; time.sleep(30)", seconds=0.5).outcome, "timed-out")
        self.assertLess(time.monotonic() - started, 10)

    def test_byte_limit_covers_both_streams(self):
        source = "import sys; sys.stdout.write('x' * 600); sys.stdout.flush(); sys.stderr.write('x' * 600)"
        self.assertEqual(self.run_python(source, most_bytes=1000).outcome, "too-large")
        self.assertEqual(self.run_python(source, most_bytes=1200).outcome, "ended")

    def test_a_child_that_stays_behind_does_not_hold_the_probe(self):
        source = (
            "import subprocess, sys; print('a', flush=True); "
            "subprocess.Popen([sys.executable, '-I', '-c', 'import time; time.sleep(30)'])"
        )
        started = time.monotonic()
        answer = self.run_python(source)
        self.assertEqual((answer.outcome, answer.stdout), ("ended", b"a\n"))
        self.assertLess(time.monotonic() - started, 10)


def self_test():
    tests = unittest.defaultTestLoader.loadTestsFromTestCase(SelfTest)
    return COMPATIBLE if unittest.TextTestRunner().run(tests).wasSuccessful() else FAILED


def main(words):
    if words == ["--self-test"]:
        return self_test()
    if words:
        print_line(OWNER["usage"])
        return FAILED
    program = find_acli()
    run = None if program is None else lambda argv: run_program([program, *argv[1:]])
    return probe(run, print_line)


if __name__ == "__main__":
    try:
        ended = main(sys.argv[1:])
    except BaseException:
        # The last net: a traceback could quote an answer.
        ended = FAILED
        with contextlib.suppress(BaseException):
            print_line(OWNER["crashed"])
    sys.exit(ended)
