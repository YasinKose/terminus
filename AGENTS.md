# Repository Guidelines

## Product

**v0.1 (agent-closed core):** macOS-first local terminal workspace (projects → workspaces → split panes). Not an IDE.

**v0.2 (active):** multi-OS + Git UI (light) + tasks + snippets + optional tmux bridge + in-app updates + a small editor beside the terminals.  
**v0.3+:** SSH/remote, AI, notarization/Homebrew, etc. — park until designed.

Repository-level product boundaries live in this file and `CLAUDE.md`.
Standalone `docs/` and archived `legacy/` trees are intentionally excluded
from version control.

## Project structure

| Path | Role |
|------|------|
| `src/` | React 19 + TypeScript UI (`features/`, `stores/`, `lib/tauri/`) |
| `src-tauri/` | Tauri v2 Rust: PTY, persistence, commands |
| `.github/` | CI/release workflows and repository-facing media |
| `scripts/` | `verify-v01.sh`, `audit-rust.sh` |

## Commands

```bash
pnpm install
pnpm dev / pnpm tauri:dev
pnpm check / pnpm test:run / pnpm build
pnpm tauri:build
pnpm verify:v01
pnpm audit:rust
cargo check --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml
```

## Style

- TypeScript/React: 2-space, semicolons, `strict`; components `PascalCase`
- Rust: rustfmt, 4 spaces
- Conventional Commits: `feat:`, `fix:`, `chore:`, `docs:`, `test:`
- High-frequency PTY output must not go through Zustand

## Testing & gates

- Unit: Vitest + Cargo for domain/PTY/SQL
- Lifecycle: real Tauri smoke (jsdom is not enough)
- Release gate: `pnpm verify:v02` + `pnpm audit:rust`
- Do not claim cross-platform release readiness without automated gates and
  packaged human smoke evidence

## Security

- Least-privilege Tauri capabilities only
- No free-form shell executor; profile-validated spawn only
- Parameterized SQL; treat PTY/OSC data as untrusted
- Never commit secrets, machine-specific paths, or `.firecrawl/`

## Scope discipline

- Keep v0.2 focused on multi-OS local terminals, light Git, tasks, snippets,
  the optional tmux bridge, and the small editor.
- The small editor opens, changes, and saves text files of the project (UTF-8, up
  to 2 MiB). No autocompletion, language server, debugger, or file management
  (new files, rename, delete; only a file that was deleted while it was open can
  be created again). Only a save that the user asks for writes, and it names the
  version that the user has seen, so another one is not replaced. Only Rust
  touches the files, after it has checked the path. The text of files stays out
  of Zustand. CodeMirror is loaded when the editor is first shown, not at start.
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
- SSH/remote, AI, notarization, distribution channels, plugins, and IDE surfaces
  beyond the small editor require explicit product design before implementation.
- Do not reintroduce tracked `docs/` or `legacy/` trees.
