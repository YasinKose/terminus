# CLAUDE.md — Terminus

Instructions for AI agents working in this repository.

## What Terminus is

**v0.1 (agent-closed core):** macOS-first **local** terminal workspace — project folders → workspaces → split terminal panes. Compact, keyboard-first. Not an IDE, remote orchestrator, or AI platform.

**v0.2 (active product direction):** multi-OS runtime + light Git UI + tasks + snippets + optional tmux bridge + a small editor beside the terminals.

Repository guidance lives in this file and `AGENTS.md`. Standalone `docs/` and
archived `legacy/` trees are intentionally excluded from version control.

## Explicit non-goals

### Still out of v0.2 (park → v0.3+)

- SSH / VDS / remote execution  
- AI agents that Terminus starts (except an issue that the user gives to Claude), coordinates, or decides for; chat; “agent IDE”  
- Custom Terminus background daemon (product)  
- Developer ID signing, notarization, Homebrew distribution  
- Plugin marketplace, IDE surfaces beyond the small editor  

### In v0.2 (allowed — design first)

- Multi-OS runtime  
- Git UI (light workbench)  
- **Small editor** beside the terminals: open, change, and save text files of the
  project (UTF-8, up to 2 MiB). No autocompletion, language server, debugger, or
  file management (new files, rename, delete; only a file that was deleted while
  it was open can be created again). Rules for later work: only a save that the
  user asks for writes, and it names the version that the user has seen, so
  another one is not replaced; only Rust touches the files, after it has checked
  the path; the text of files stays out of Zustand; CodeMirror is loaded when the
  editor is first shown, not at start.
- Tasks, snippets (+ optional Makefile import)  
- Optional tmux **bridge** (user’s tmux; not a Terminus daemon)
- In-app updates from signed GitHub releases: explicit download and install,
  Rust-owned, no updater permission for the web view
- Session list: hidden terminals that keep running, moves between workspaces
- **Stopping a terminal**: what runs there ends, as when Terminus quits, and a
  card with a button takes its place until the user goes on with it, also after
  a restart. Only the user stops and continues; never by itself after some time.
  The question of a workspace stops or closes all its terminals; those attached to
  tmux are not stopped.
- Continuing the user's own Claude Code sessions (`claude --resume` typed at an
  idle prompt). A session that is open in another terminal is ended there
  first, only after the user confirms it. Terminus does not coordinate agents.
  A shell inside WSL is asked there whether it waits for a command. Nothing tells
  that about cmd and PowerShell, so there the shell of the terminal is started
  anew with the session: without a question only when nothing was typed in it,
  and never while something runs there. To end a session elsewhere, a second
  short run of Terminus sends Ctrl+C to the console of that Claude, only when
  nothing else runs in it. Not inside WSL.
  Whether Claude is meant that runs inside WSL is decided by the profile: the
  default one for the list and for questions, that of the terminal otherwise.
- **Ask Claude** in that import dialog: one `claude -p` call without tools, only
  when the user presses the button or Enter.
- **Find a terminal with Claude**: the same kind of call for a request typed in
  its field. It gets facts about the terminals, what their programs ask, and
  pieces of what the user and Claude wrote in their Claude Code sessions, but no
  terminal output, and Terminus only shows what it picks. The same call answers
  questions about the work in the terminals ("how is ABC-123 going?").
- **My agents**: what every agent does and who waits for the user, from what
  programs report and from Claude Code's own session files.
- **Passing on what the user says**: Terminus passes on what the user wrote to
  the agent that they chose, and their answers to its questions, only after they
  press Enter (or click that button). It never answers or decides by itself, and
  starts no agents (except for an issue that the user gives to Claude, below).
  The same field finds the agent and proposes the sentence;
  the user sees and can change both first. Rust writes only while the session,
  its question, and what was typed there are still as the user saw them, and the
  page presses a key only on a screen of Claude Code that it knows. Permissions
  are given in the terminal. Not on Windows yet.
- **Explain** in the window with the questions: the same kind of `claude -p`
  call, only when the user presses the button. It gets what the agent asks (its
  questions with their options, or what it wants to be allowed to do) and what it
  wrote right before that.
- **Jira**: the user's issues in a view over the terminals, read and changed
  only through Atlassian's own `acli`, which keeps the login. Terminus sees no
  password or key and asks Jira nothing while the view and the dialog that links
  a terminal to an issue are closed; only a change of status that was confirmed
  before goes on. On disk it keeps only which issue a terminal works on (site,
  key, and title), which project belongs to which folder, the codes of the
  projects whose issues were read, and for a moment the text on its way to
  Claude; the names of terminals and Claude sessions are saved as always and can
  hold words of the issue. A status changes only after the user confirms. It is
  sent once, and only what the issue itself says afterwards counts as changed.
  The commands that install `acli` and log in are shown, and run in a new
  terminal only when the user presses the button beside them.
- **Linking a terminal to an issue**: only when the user presses the button. The
  terminals on screen are looked through for the numbers of issues of the known
  projects: their names, their output once no more of it comes, and what was
  said in their Claude Code session. All of that stays on the computer. An issue
  has one terminal, and a terminal one issue; it is taken from another terminal
  only when the user has seen which one. Nothing is written in the terminal.
- **Giving an issue to Claude**: only when the user presses the button or its keys,
  a new terminal starts Claude Code with the text that they can see and change
  first. It never starts by itself, and Terminus decides nothing for it afterwards.
  Terminus adds no option that skips permissions; what the user has set up for
  `claude` themselves holds there as well. What comes from Jira is marked in the
  text as the words of others. While Claude runs, the text is an argument of its
  command, so another account on the same computer could read it in the list of
  processes. Not on Windows yet.
- Opening files that the output names in the user's own editor. Rust looks them
  up and only uses known editor links, or Preview for pictures; the default
  program of a file is never asked, and other files are only shown in their
  folder.
- Menu of the right mouse button on a terminal: copy and paste through Rust,
  which reads the clipboard only when the user pastes, also with the middle button
  (not on Linux, where the system does it); open the terminal's folder
  in the file manager or in a known editor. Terminus asks before it pastes
  several lines into a shell that would run each of them.
- Keeping the computer awake while Terminus is open (macOS and Windows), until the
  user turns it off in the settings. Not the screen, and never against the user,
  who can still put it to sleep.
- Search in all terminals: output and the user's local Claude Code records,
  nothing leaves the computer
- Images of terminal programs (kitty protocol, PNG inside the output only,
  never file paths)

## Stack (approved)

| Layer | Choice |
|-------|--------|
| Desktop | Tauri v2 |
| Backend | Rust, `portable-pty`, SQLite via `rusqlite` |
| Frontend | React 19 + TypeScript + Vite |
| Styling | Tailwind CSS 4 + selected shadcn/ui (restyled) |
| State | Zustand 5 (low-frequency UI only) |
| Terminal | xterm.js + FitAddon; optional WebGL with Canvas fallback |
| Editor | CodeMirror 6 |
| Package manager | **pnpm** |
| Tests | Vitest 4 + Testing Library; Cargo unit/integration |

## Architecture rules (non-negotiable)

1. **Rust owns all OS side effects** — paths, PTY spawn/write/resize/close, SQLite, dialogs. UI never shells out or opens files directly for product logic.
2. **Typed Tauri boundary** — `invoke` for commands; **ordered Channels** for high-frequency PTY output (not global events, not one-IPC-per-byte).
3. **PTY output bypasses Zustand** — stream → `TerminalRuntimeRegistry` → xterm. Stores hold metadata (title, cwd, activity, focus), not scrollback.
4. **Runtime identity ≠ React mount identity** — remount/move/hide must not dispose PTY or xterm. Dispose only on explicit user close.
5. **Domain:** `Project → Workspace → n-ary PaneNode` (`TerminalLeaf | SplitContainer`). Leaf `id` == PTY session id. Preserve leaf identity across layout ops (single-child splits allowed when needed).
6. **Restart semantics:** restore layout from SQLite; spawn **fresh** shells. No process or scrollback restore.
7. **Close semantics:** only explicit user action closes or stops a session; every close path confirms (the user can turn that off for X, not for stopping); exited panes stay visible and restartable.
8. **Security:** profile-validated spawn only (no free-form shell executor); parameterized SQL; restrictive CSP/capabilities; OSC/title/cwd treated as untrusted; no secrets store claim for env overrides.

## Target tree (post Phase 0)

```text
.
├── CLAUDE.md / AGENTS.md
├── .github/             # workflows + repository-facing media
├── src/                 # React app (features/*, stores, lib/tauri)
├── src-tauri/           # Rust: commands, pty, persistence
└── scripts/             # verification and audit entry points
```

## Working process

1. **Baseline first** — Start feature work from a clean Git baseline. Prefer an isolated git worktree for large implementation slices.
2. **One slice at a time** — Keep each implementation slice focused and do not continue while its verification gate is red.
3. **TDD for behavior** — Pure domain and unit-testable logic first (failing test → implement → pass). PTY/UI lifecycle needs real Tauri smoke, not jsdom alone.
4. **Commits** — Conventional Commits (`feat:`, `fix:`, `chore:`, `docs:`, `test:`). Atomic, reviewable. Suggested messages in the plan are hints; stage deliberately.
5. **Gates** — After each phase: automated checks listed in the plan + phase smoke. Before claiming done: `verification-before-completion` evidence.
6. **Code review** — After significant slices / Phase 6: code review + mandatory security pass.

### Versions and releases

1. Finished work is **not** released. It gathers under `## [Unreleased]` in
   `CHANGELOG.md`.
2. The user tries what has gathered in a local build (`make app-update`; the
   version number stays).
3. One release goes out when a few features have gathered **and** the user says
   so. Never suggest a release after each piece of work.
4. In between only an urgent fix is released.
5. Numbers follow [SemVer](https://semver.org/): new features raise the middle
   number (`0.4.0`), releases with fixes only the last one (`0.4.1`). Published
   versions are never changed. `1.0.0` comes when the user has replaced iTerm2
   with Terminus.

### Phase map (summary)

| Phase | Name | Outcome |
|-------|------|---------|
| 0 | Clean foundation | Archival baseline, React/Vite/Tailwind/Vitest/shadcn scaffold, Tauri v2 Rust shell |
| 1 | Domain & persistence | Pure pane-tree ops, rusqlite models/migrations, typed project/workspace commands |
| 2 | Rust PTY core | Profiles + login env, SessionManager, Channel commands |
| 3 | xterm runtime | TerminalRuntimeRegistry, TerminalHost ↔ PTY wiring |
| 4 | Projects / workspaces / panes | App shell, n-ary splits, DnD, confirms, exit retention |
| 5 | Activity / settings / recovery | Lifecycle, OSC, profiles, shortcuts, 6 presets, DB recovery UI |
| 6 | Hardening | Regression suite, smoke matrix, perf gates, local `.app`/`.dmg`, security |

### Final DoD (all must be true)

Highlights: usable local shell; SQLite layouts; stable pane identity under
move/split; no accidental PTY kill; confirms on close; activity/OSC; recovery
never silent-delete; performance gates; **no scope leak**.

### Performance gates (M2 workstation)

- Cold interactive app ≤ 2s  
- Active-workspace prompt ≤ 1s after UI ready  
- Idle one-terminal RSS < 150 MB  
- 8 visible terminals: typing stays responsive  

## Commands (target after scaffold)

Prefer **pnpm** as in the implementation plan:

```bash
pnpm install
pnpm dev                 # Vite only
pnpm tauri:dev           # full desktop app
pnpm check               # TS / frontend checks
pnpm test:run
pnpm build
pnpm tauri:build         # local .app / .dmg
pnpm verify:v01          # full FE + Rust + static release gate
pnpm audit:rust          # cargo-audit policy gate

cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo test --manifest-path src-tauri/Cargo.toml
cargo check --manifest-path src-tauri/Cargo.toml
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
```

## Coding conventions

### TypeScript / React

- 2-space indent, semicolons, `strict` TypeScript  
- Components: `PascalCase`  
- Stores: `camelCase` + clear store naming (e.g. `useProjectStore`)  
- Feature folders under `src/features/*`  
- No `as any`, `@ts-ignore`, or empty `catch`  
- Do not put high-frequency terminal bytes in React state  

### Rust

- rustfmt (4 spaces)  
- Commands return structured errors: `{ code, message, details?, recoverable }`  
- Missing sessions are never silent success  
- Parameterized SQL only  
- Least-privilege capabilities in `src-tauri/capabilities/`  

### Git

- Never commit secrets, machine paths, or `.firecrawl/` research dumps  
- Do not commit unless the user asks  

## Historical lessons (carry / skip)

**Carry (behavior):** ID-idempotent spawn; explicit close; mounted workspace stability; stable leaf identity; empty-workspace recovery; Fit/WebGL fallback lessons.

**Skip:** Svelte stack; localStorage as app DB; event-per-chunk transport; backend scrollback snapshots; silent missing-session ops; Git/tasks/snippets/Electron/remote-agent product scope.

## Peer product posture

Closest peer stack: **Dispatcher** (Tauri + React + xterm, project sidebar,
splits, activity dots). Absorb UX patterns (activity dots, project-first);
**do not** copy tmux `-CC`, notes-as-product, or multi-remote scope into v0.1.
Tabby → profiles/tabs/shortcuts inspiration only. Wave → skip AI-native pivot.

## Agent anti-patterns

- Reintroducing tracked `docs/` or `legacy/` trees
- Treating an old Svelte layout as the current target
- Closing PTYs on React unmount / workspace hide  
- Using Zustand or global events for PTY byte stream  
- Pulling v0.3 park-lot items (SSH/AI/notarization) into v0.2  
- Claiming cross-platform readiness without automated and packaged smoke evidence
- Declaring a phase complete without gate evidence  

## When stuck

1. Re-read the product boundaries and architecture rules in this file.
2. Prefer pure domain tests before UI.
3. For PTY races/lifecycle: real `tauri:dev` smoke, not speculation.
4. Hard architecture tradeoffs: stop and ask the human; do not expand scope.
