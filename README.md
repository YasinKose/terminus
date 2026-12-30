<div align="center">
  <img src="src-tauri/icons/128x128@2x.png" width="112" alt="Terminus app icon">

  # Terminus

  **A local, multi-OS terminal workspace for projects, workspaces, and split panes.**

  Keep shells and lightweight project tools together without turning your
  terminal into an IDE.

  [![Latest release](https://img.shields.io/badge/release-v0.9.0-22c55e)](https://github.com/YasinKose/terminus/releases/latest)
  [![Verify v0.2](https://github.com/YasinKose/terminus/actions/workflows/verify-v02.yml/badge.svg)](https://github.com/YasinKose/terminus/actions/workflows/verify-v02.yml)
  [![Platforms](https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-6b7280)](#downloads)

  [Download](#downloads) · [Features](#features) · [Build from source](#build-from-source) · [Roadmap](#project-status-and-roadmap)
</div>

![Terminus v0.2.2 with project workspaces nested in the sidebar and terminal controls in the titlebar](.github/assets/readme/terminus-workspace.png)

## What is Terminus?

Terminus is a desktop workspace for local terminal sessions. Open a project
folder, create workspaces for different jobs, and arrange trusted local shells
in persistent split-pane layouts.

Terminus adds a focused Git workbench, project-local tasks and snippets,
and an opt-in tmux bridge. Terminus deliberately remains a terminal-first tool:
it does not include SSH, AI chat, a plugin marketplace, or a
general-purpose editor. Its small editor is for reading and changing a file
beside the terminals.

## Downloads

The latest release is **v0.9.0**. Choose the native package for your platform:

| Platform | Package | Download |
| --- | --- | --- |
| macOS — Apple Silicon | DMG | [Terminus_0.9.0_aarch64.dmg](https://github.com/YasinKose/terminus/releases/download/v0.9.0/Terminus_0.9.0_aarch64.dmg) |
| macOS — Intel | DMG | [Terminus_0.9.0_x64.dmg](https://github.com/YasinKose/terminus/releases/download/v0.9.0/Terminus_0.9.0_x64.dmg) |
| Windows — x64 | NSIS installer | [Terminus_0.9.0_x64-setup.exe](https://github.com/YasinKose/terminus/releases/download/v0.9.0/Terminus_0.9.0_x64-setup.exe) |
| Linux — x64 | AppImage | [Terminus_0.9.0_amd64.AppImage](https://github.com/YasinKose/terminus/releases/download/v0.9.0/Terminus_0.9.0_amd64.AppImage) |
| Ubuntu/Debian — x64 | DEB | [Terminus_0.9.0_amd64.deb](https://github.com/YasinKose/terminus/releases/download/v0.9.0/Terminus_0.9.0_amd64.deb) |

All packages are also available on the
[v0.9.0 release page](https://github.com/YasinKose/terminus/releases/tag/v0.9.0),
including compressed macOS `.app` bundles.

Windows releases use the NSIS `.exe` installer. MSI packaging is temporarily
disabled while its installation path is being hardened and independently
smoke-tested.

> [!IMPORTANT]
> Packages are not notarized or signed by a certificate authority. macOS
> Gatekeeper, Windows SmartScreen, or your Linux desktop may display a warning
> on first launch. On macOS, open **System Settings → Privacy & Security** and
> choose **Open Anyway**.
>
> The macOS packages of v0.2.4 carry an incomplete signature, so macOS calls
> the downloaded app "damaged". Install a newer version, or run
> `xattr -dr com.apple.quarantine /Applications/Terminus.app` once.

### Notifications

Programs that support the
[Program Status Protocol](https://www.superlogical.com/rex/docs/build/program-status),
such as Claude Code 2.1.295 or later, tell Terminus when they wait for you or
finish. Terminus then sends a desktop notification unless you are working in
that pane; click it to open the pane. Choose when and about what in
**Settings → Notifications**. `OSC 9` and `OSC 777` notifications work too; a
plain bell only marks the pane. Inside tmux, status reports do not get through.
On Windows a notification can be clicked only while it is on screen.

### Updates

From v0.2.5 on, Terminus asks GitHub at startup whether a newer release exists.
You decide when to download and install it; terminals keep running until the
new version is in place. Every package is checked against the public key built
into the app. The startup check can be turned off in **Settings → Updates**.
Linux `.deb` installations are told about new versions but are updated by hand.

## Features

- **Every terminal in the sidebar** — project icons on the left, the
  workspaces and terminals of the open project beside them. The eye next to a
  terminal takes it off the screen while it keeps running, so a workspace holds
  as many terminals as you need. Drag a row to another workspace, project, or
  pane edge, or use its menu.
- **All your agents in one list** — the bell above the projects shows who waits
  for you in any project, the longest wait first, with the question and since
  when. Those that work or are idle are only counted until you open their line.
  Put one off for 30 minutes, and go back to where you were with **⌘⇧J**
  (elsewhere Ctrl+Shift+K).
- **Stop a terminal, go on later** — the X of a terminal asks whether to stop it
  or to close it for good. Stopping ends what runs there and frees its memory,
  but the terminal keeps its place, also after a restart of Terminus. One button
  in it starts the shell in the same folder, and Claude Code goes on with its
  conversation. The X of a workspace asks the same for all its terminals at once.
- **What happens in a terminal** — point at the info mark above it to see what
  the work is for, how far it is, and what you and Claude wrote last. It comes
  from Claude Code's own records on your computer; nothing is sent. Click it to
  keep it open.
- **Claude Code sessions continue** — bring earlier sessions of a project into
  the list, also ones that are open in another terminal, and go on with the ones
  that ran before a restart. Find a session by name, or describe it and let your
  own Claude pick it. On Windows this works in Command Prompt, PowerShell and
  WSL. The default profile decides whether the Claude of Windows or of WSL is
  meant. A session that is open in another WSL terminal has to be closed there
  by you.
- **Say which terminal you want** — press **⌃⌥⌘↩** (elsewhere
  Ctrl+Shift+Enter), write for example “the one with the VPN work”, and your own
  Claude finds it and Terminus goes there. When several fit, look through them
  with the arrow keys or the mouse before you choose.
- **Ask how some work goes** — write “how is ABC-123 going?” in the same field.
  Terminus shows at once which terminals have to do with it, what they do, and
  what was said last; Enter lets your own Claude sum it up.
- **Tell an agent something** — write “tell the agent with the refunds to add
  tests” in the same field. Terminus shows which Claude Code session it is and
  the sentence that goes there; change it if you like, and Enter passes it on.
  Not on Windows yet.
- **Answer your agents in one place** — press **⌘⇧↩** (elsewhere Ctrl+Shift+A)
  and go through what the Claude Code sessions in all terminals ask, the longest
  wait first. Questions that you have put off or already seen in their terminal
  are left out. Choose with the number keys or write your own answer; *Explain*
  lets your own Claude say in simple words what is asked. Permissions are still
  given in the terminal. On Windows you answer in the terminal for now.
- **Search in all terminals** — find a text in the output of every terminal and
  in their Claude Code conversations, and go to the terminal. Jump from command
  to command with **⌘⇧↑** and **⌘⇧↓**.
- **Open files from the output** — ⌘-click a path such as `src/app.ts:12` to
  open it at that line in VS Code, Cursor, Zed, PhpStorm, or WebStorm, or at the
  top in the text editor of macOS. Pictures open in Preview on a Mac; any other file is never
  run, only shown in its folder.
- **Images of Claude Code** — pictures you attach are shown in the terminal,
  except inside tmux and on Windows.
- **Unified workspace chrome** — see the active `Project › Workspace` path and
  reach terminal, split, Git, Jira, Snippets, and tmux actions from one
  compact titlebar.
- **Switch with Control + Tab** — a short press goes to the terminal you used
  last, in any project. Keep Control down for the list, the last ones on top;
  the selected terminal shows behind it, and letting go opens it.
- **Split-pane terminal layouts** — split, resize, reorder, rename, and focus
  panes while keeping PTY output outside the application state store.
- **Automatic agent CLI titles** — recognize foreground Codex, Claude Code,
  and OpenCode sessions while preserving OSC titles and user-locked names.
- **Trusted shell profiles** — configure validated executables, ordered
  arguments, environment overrides, and working directories. The arrow beside
  **New terminal** opens one with the profile you choose.
- **Lightweight Git workbench** — inspect status and diffs; stage, unstage,
  commit, switch or create local branches, and manage basic stashes. It follows
  the terminal you work in, also into the worktree of its Claude session.
- **Everything with the mouse too** — the right mouse button on a terminal
  copies, pastes, opens links and files, shows its folder, and moves it. The
  middle button pastes (macOS and Windows).
- **A small editor beside the terminals** — open, change, and save text files of
  the project, with syntax highlighting, search and replace, and folding. Show it
  with the button in the title bar, **⌘E** (elsewhere Ctrl+Shift+E), or the
  command palette, and open files from its tree or from the Git panel. A file is
  written only when you save it: with **⌘S** (elsewhere Ctrl+S) in the text, or
  with *Save* when Terminus asks before it closes. Terminus asks before unsaved
  text is lost, but it cannot ask when the system ends it (logging out, shutting
  down, *Quit* in the menu of the Dock icon, a crash). Open files are not opened
  again after a restart.
- **Changes from outside** — while the editor is on screen, Terminus looks for
  them every few seconds and shows them. When you have changes of your own, it
  asks you and can show the difference. A save does not replace a newer version
  of the file without asking you; only what another program writes in the very
  moment of the save can be lost. When a file is deleted outside while it is
  open, saving asks before it creates the file again.
- **Limits of the editor** — text files in UTF-8 up to 2 MiB; other files are not
  shown. Files with mixed line endings, files that you may not change, and files
  that were deleted before you opened them (shown as in the last commit) are read
  only. A folder shows up to 2,000 entries, and nothing inside of `.git`. It makes
  no new files, and does not rename or delete any; only a file that was deleted
  while it was open can be created again. A save keeps the permissions of a file,
  but not its owner, group, access lists, Finder tags, or other hard links to it.
  A file that was deleted outside cannot be created again on a file system without
  hard links, such as exFAT.
- **An awake computer** — on macOS and Windows the computer does not go to sleep by
  itself while Terminus is open, so that what runs in the terminals goes on. The
  screen may still turn off, you can still put it to sleep, and closing the lid
  does what it always does. On battery, Windows may let some laptops sleep anyway
  after a while. Turn it off in **Settings → Terminal**.
- **Your Jira issues** — read them as a list or a board with **⌘J** (elsewhere
  Ctrl+Shift+O), give one to Claude Code in a new terminal, link a terminal that
  you already work in to its issue, and change a status after you have confirmed
  it. This needs Atlassian's own `acli` with your login; Terminus never sees your
  password or a key. Claude cannot be started from an issue on Windows yet.
- **Project-local tasks** — maintain a small board stored with the project. It
  opens from the command palette.
- **Reusable snippets** — manage snippets, discover optional Makefile targets,
  and run them in the focused or in a new terminal, or only write them there.
- **Optional tmux bridge** — detect, list, and attach to existing user tmux
  sessions without replacing the default local PTY workflow.
- **Keyboard-first control** — command palette, configurable shortcuts, focus
  mode, and workspace navigation.
- **Cohesive appearance** — seven app-and-terminal color presets, terminal
  typography controls, pane chrome settings, and English/Turkish UI.

<table>
  <tr>
    <td width="50%">
      <img src=".github/assets/readme/terminus-appearance-settings.png" alt="Terminus appearance settings in English">
    </td>
    <td width="50%">
      <img src=".github/assets/readme/terminus-command-palette.png" alt="Terminus command palette in English">
    </td>
  </tr>
  <tr>
    <td align="center"><sub>App and terminal appearance</sub></td>
    <td align="center"><sub>Searchable command palette</sub></td>
  </tr>
</table>

## Getting started

1. Install the package for your operating system.
2. Launch Terminus and select **Open project**.
3. Choose a local folder. Terminus creates the first workspace and trusted
   system-shell pane.
4. Add terminals or splits from the titlebar, then open Git, Jira, Snippets,
   or tmux from the same toolbar as needed. The task board opens from the command
   palette.

<p align="center">
  <img src=".github/assets/readme/terminus-empty-workspace.png" width="760" alt="Terminus first-launch screen in English">
</p>

Projects, layout metadata, profiles, shortcuts, and settings are persisted in
Terminus' local SQLite database. Task and snippet data is project-local.
Restarting Terminus recreates local shells from the saved layout; it does not
revive local processes or scrollback. A Claude Code session that ran in a
terminal is offered again there and continues with `claude --resume`. Use the
optional tmux path when process continuity is required.

## Build from source

### Prerequisites

- [Node.js 24](https://nodejs.org/) and
  [pnpm 11.9](https://pnpm.io/installation)
- The [Rust stable toolchain](https://rustup.rs/)
- The operating-system dependencies from the
  [Tauri v2 prerequisites guide](https://v2.tauri.app/start/prerequisites/)

### Run the desktop app

```bash
git clone https://github.com/YasinKose/terminus.git
cd terminus
pnpm install --frozen-lockfile
pnpm tauri:dev
```

Running `pnpm dev` starts only the Vite frontend. Use `pnpm tauri:dev` when
testing PTYs, persistence, native dialogs, or other Tauri integrations.

### Build a native package

```bash
pnpm tauri:build
```

Tauri produces the package formats supported by the host operating system.
Cross-platform release artifacts are built by the tag-triggered
[release workflow](.github/workflows/release.yml).

## Architecture

```text
React 19 + TypeScript + Zustand + xterm.js
                  │ typed Tauri commands/events
                  ▼
Tauri v2 + Rust
  ├─ portable-pty session manager
  ├─ SQLite persistence
  ├─ structured Git operations
  ├─ project-local tasks and snippets
  └─ optional tmux bridge
```

The React UI owns low-frequency interface state. Rust owns operating-system
side effects, PTY lifecycle, persistence, Git operations, and path validation.
High-frequency terminal output travels directly to the terminal runtime rather
than through Zustand.

Repository-level product boundaries and architecture invariants are maintained
in [AGENTS.md](AGENTS.md) and [CLAUDE.md](CLAUDE.md).

## Security model

- Shells are launched only through validated profiles; the frontend has no
  free-form shell executor.
- Git and tmux use structured Rust command paths.
- SQL is parameterized, and PTY/OSC content is treated as untrusted input.
- For Claude Code sessions Terminus reads, on this computer only, the ids,
  folders, dates, and titles of the open project's sessions. It types
  `claude --resume` with a checked id, and only at an idle shell prompt. On
  Windows it types nothing: it starts the shell of the terminal again with that
  command, and asks first when you have typed something there.
  `--dangerously-skip-permissions` is added only if you turn it on.
- Three things ask your own Claude Code, which then runs once without tools and
  keeps no record of it, and only when you press Enter or their button.
- **Ask Claude** in the import dialog sends the names of the project and its
  folder, the names, folders (inside the project), branches, dates and state of
  its sessions, pieces of what you wrote in them, and in how many messages words
  of your question occur.
- **Find a terminal with Claude** sends the names of your terminals (also those
  that a shell or program gives them), their projects, workspaces, folders
  (inside the project; of another one only its name), programs and state, what a
  program asks you and since when, when their Claude Code conversations were
  last used, pieces of what you wrote in them, the last thing Claude wrote in
  each and pieces that name the work you ask about, both with their age, in how
  many messages and lines of output words of your request occur, and, while the
  field stays open, your last two questions with their answers. The output
  itself is not sent.
- **Explain** in the window with the questions sends what the agent there asks:
  its questions with their options, or what it wants to be allowed to do, and
  what it wrote right before that.
- Terminus reads what a Claude Code session does and asks from the files that
  Claude Code keeps about it.
- It writes to a running session only what you pass on or answer there, after you
  press Enter or click that button, and never decides anything for you. Before
  every key it checks that it is still the same session with the same question
  and that nobody has typed there meanwhile; otherwise it stops and says so.
- Searching in all terminals also reads what was said in the Claude Code
  sessions of these terminals. It stays on this computer.
- A file in terminal output opens only when you click it, in an editor that
  Terminus knows. Terminus never runs it or asks its default program.
- A Claude Code session in another terminal is ended only after you confirm it.
- Images in terminal output are drawn from the output itself; a program cannot
  make Terminus open a file for them.
- The editor reads and writes only in the folder of a project or in a Git working
  tree that Terminus knows. The page names such a folder and a path inside of it.
  Rust checks every path after links are resolved: no file outside of that
  folder, or in a `.git` below it, is opened or written. The text of a deleted
  file comes from the last commit. The editor handles UTF-8 text files of up to
  2 MiB.
- Tauri capabilities remain least-privilege; Terminus does not request broad
  filesystem access.

Please report a potential vulnerability privately to the repository owner
instead of opening a public issue with exploit details.

## Development and verification

Common commands:

| Command | Purpose |
| --- | --- |
| `pnpm check` | Type-check the React/TypeScript application |
| `pnpm test:run` | Run the Vitest suite once |
| `cargo test --manifest-path src-tauri/Cargo.toml` | Run Rust unit and integration tests |
| `pnpm build` | Type-check and build the production frontend |
| `pnpm verify:v02` | Run the complete v0.2 verification gate |
| `pnpm audit:rust` | Audit Rust dependencies under the documented policy |
| `make ci` | Run verification, audits, Clippy, and a package-free Tauri build |

The
[Verify v0.2 workflow](.github/workflows/verify-v02.yml) runs frontend checks,
tests, Rust tests, and a package-free desktop build on macOS, Ubuntu, and
Windows. Native release packages should receive packaged
human smoke testing on each supported operating system.

## Project status and roadmap

Terminus is under active development. The current line focuses on multi-OS local terminal
workflows and light project tools. SSH/remote access, notarization, additional distribution channels, and any optional AI or
plugin surface belong to separately designed later work.

See [AGENTS.md](AGENTS.md), [CLAUDE.md](CLAUDE.md), and the
[changelog](CHANGELOG.md) for the current boundaries and release history.

## Contributing

Issues and focused pull requests are welcome. Before proposing a change:

1. Read [AGENTS.md](AGENTS.md) and [CLAUDE.md](CLAUDE.md).
2. Do not reintroduce tracked `docs/` or `legacy/` trees.
3. Preserve the PTY, security, persistence, and typed-command invariants.
4. Run `pnpm verify:v02` and `pnpm audit:rust`.
5. Use Conventional Commit prefixes such as `feat:`, `fix:`, `docs:`, or
   `test:`.

Open an [issue](https://github.com/YasinKose/terminus/issues) before beginning
large product or architecture changes.

## License

No open-source license is currently declared for this repository. Source
availability does not grant permission to copy, modify, or redistribute the
project beyond the rights provided by applicable law and GitHub's terms.
