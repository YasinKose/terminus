# Changelog

## 0.9.0 — 2026-12-30

### Added

- Link a terminal that you already work in to its Jira issue. When the number of an
  issue comes up in it, a button such as `ABC-123?` stands in its header. It opens a
  window with the issues that come up there and their titles; you can also type
  another number. Nothing is linked before you confirm it.
- The number is looked for in the name of the terminal, in the last 3000 lines of its
  output, and in what you and Claude wrote in its Claude Code session. All of that
  stays on your computer. Only projects whose issues Terminus has read in Jira count,
  so open Jira once after the update.
- **Link to a Jira issue…** in the menu of the right mouse button on a terminal, also
  for one that has an issue already. An issue has one terminal: before it is taken
  from another one, the window says from which.
- A double click on a terminal in the list on the left shows it large: it fills the
  workspace, as with **Focus pane**. Another double click brings back the terminals
  beside it.
- **My agents**: one click on an agent shows its terminal alone, without the others
  of its workspace. A double click brings them back.
- **Windows:** the Jira view installs Atlassian's `acli` with a button, as on macOS.
  It shows the `winget` command that it runs in a new terminal. Until now it only
  opened a page whose steps put the tool where Terminus did not find it.

### Changed

- In a very narrow terminal, the button that splits it to the right does not come
  any more, so that the X always has room. The menu of the right mouse button and
  the keys still split it.

### Fixed

- **Windows:** a program that you install while Terminus is open is found in the
  terminals that you open afterwards, and `acli` in the Jira view. Until now you had
  to quit Terminus and open it again.

### Security

- **Linux:** two packages that Terminus uses for notifications are updated, as
  messages from other programs could disturb them (RUSTSEC-2026-0740 and
  RUSTSEC-2026-0741).

## 0.8.1 — 2026-12-29

### Fixed

- The X of a workspace asks again whether to stop its terminals or to close it,
  also when you had turned the question off before 0.8.0. Until now it closed the
  workspace with all its terminals at once, without offering to stop them. You can
  turn the question off again in **Settings → Confirmations**.

## 0.8.0 — 2026-12-29

### Added

- A small editor beside the terminals: open, change, and save text files of the
  project. Show it with the button in the title bar, **⌘E** (elsewhere
  Ctrl+Shift+E), or the command palette. Open files from its tree or from the Git
  panel. It has tabs, syntax highlighting, search and replace, and folding.
- A file is written only when you save it: with **⌘S** (elsewhere Ctrl+S) in the
  text, or with **Save** when Terminus asks before it closes.
- Terminus asks before unsaved text is lost: when you close its tab or project,
  quit, or install an update. It cannot ask when the system ends it (logging out,
  shutting down, **Quit** in the menu of the Dock icon, a crash). The text is
  lost then.
- Changes from outside are shown while the editor is on screen; Terminus looks
  every few seconds. With changes of your own it asks you and can show the
  difference. A save does not replace a newer version of the file without asking
  you; only what another program writes in the very moment of the save can be
  lost. When a file is deleted outside while it is open, saving asks before it
  creates the file again.
- Moving left from the editor goes to the terminal, and moving right from the
  last terminal goes into the editor.
- Limits:
  - Text files in UTF-8 up to 2 MiB; other files are not shown.
  - Files with mixed line endings, files that you may not change, and files that
    were deleted before you opened them (shown as in the last commit) are read
    only.
  - A folder shows up to 2,000 entries, and nothing inside of `.git`.
  - It makes no new files, and does not rename or delete any. Only a file that
    was deleted while it was open can be created again.
  - Open files are not opened again after a restart.
  - A save keeps the permissions of a file, but not its owner, group, access
    lists, Finder tags, or other hard links to it.
  - A file that was deleted outside cannot be created again on a file system
    without hard links, such as exFAT.

- Your Jira issues in place of the terminals, which go on behind them. Show them
  with the button in the title bar, **⌘J** (elsewhere Ctrl+Shift+O), or the command
  palette. See what is assigned to you and what your team works on, as a list or as
  a board, and read an issue with its description, subtasks, and comments.
- This needs `acli`, Atlassian's own command line tool, with your own login.
  Terminus shows the commands that install it (on macOS, with Homebrew) and that
  log you in, and runs them in a new terminal when you press the button. The login
  stays in that tool; Terminus never sees your password or a key.
- **Give to Claude** on an issue shows the text for Claude, which you can change, and
  the folder. **Start** opens a new terminal there with Claude Code. The issue then
  shows that terminal, what Claude does in it, and whether it waits for you; the
  terminal has a button that leads back to the issue.
- The board has a column for every status of your projects. One without issues is a
  thin strip.
- Change the status of an issue: choose the new one, or drag its card to another
  column of the board, then confirm it with **Change**. Until then nothing is sent,
  and **Cancel** or Escape puts the card back. Terminus says that it has changed
  only when the issue itself has the new status in Jira. When Jira says why it
  refuses, you see that; when it is not known whether it has worked, Terminus says
  so and does not send it again by itself. Quitting waits for a change that is being
  sent, for up to five seconds.
- Only a status that you confirm changes something in Jira, and nothing is read from
  Jira while its view is closed. Claude starts only with **Start** or its keys.
  Terminus adds no option that skips permissions; what you have set up for `claude`
  yourself holds there as well.
- Limits:
  - A list shows up to 200 issues, and an issue its 20 newest comments.
  - The board and the menu of the status have only those that the 100 issues of the
    project that changed last have. Jira may refuse some of them for an issue.
    Everything else is changed in Jira, where **Open in Jira** leads.
  - The board reads the statuses of up to five projects, one after the other. Until
    those of its project are read, a card cannot be dragged.
  - The lists of Jira can be behind for a while. For two minutes after you have
    changed a status they show yours, so what somebody else gives the issue in that
    time can be seen in them only later.
  - Others write the text of an issue. It is marked as theirs in the text for
    Claude, but Claude can still take it for instructions, so read it first.
  - While Claude runs, the text that it was given is a part of its command. Another
    account on the same computer could read it in the list of processes.
  - Claude cannot be started from an issue on Windows yet. You can copy the text
    there.

- Stop all terminals of a workspace at once: its X asks whether to stop them or to
  close the workspace for good. The terminals keep their places, and a button in
  each one goes on with it. **Stop all terminals** is also in the menu of the right
  mouse button on the workspace and in the command palette. Terminals attached to
  tmux are not stopped.
- The middle button of the mouse pastes into the terminal under it, on macOS and
  Windows. As with every paste, Terminus asks before a shell would run several
  lines. On Linux the button is left to the system.
- On macOS and Windows the computer no longer goes to sleep by itself while
  Terminus is open, so that what runs in the terminals goes on. Turn it off in
  **Settings → Terminal**. The screen may still turn off, you can still put the
  computer to sleep, and closing its lid does what it always does. On battery,
  Windows may let some laptops sleep anyway after a while.

### Changed

- Jira has the place of the task board in the title bar. The task board opens from
  the command palette: **Toggle tasks panel**.
- The question before a workspace is closed no longer has **Don't ask again**. It
  can still be turned off in **Settings → Confirmations**; stopping always asks.
- A file that you open from the Git panel now stands beside the terminals and can
  be changed. It covers them only when there is no room for both.
- The shortcut that closes a terminal closes the open file instead when the
  keyboard is in the editor or the editor covers the terminals. When no file is
  open, it closes the editor.

## 0.7.1 — 2026-12-26

### Changed

- **Settings → Shortcuts** is in groups, says under every shortcut what it does,
  and shows the keys by their names. When keys are taken, it says by which
  command.

### Fixed

- Escape gives up choosing new keys for a shortcut and no longer closes the
  settings with it.
- Screen readers read the keys of a shortcut.
- The dotless i of a Turkish keyboard can be used in a shortcut.
- The command palette keeps the chosen command in sight while you go through the
  list with the arrow keys.
- A new terminal, or another workspace, no longer stays behind an open file of
  the Git panel, wherever you open it from. The shortcut that closes a terminal
  closes such a file first, not the terminal behind it.
- Holding down the shortcut that closes a terminal closes one, not one after the
  other.

## 0.7.0 — 2026-12-26

### Added

- Claude Code inside WSL. When the default profile opens WSL, Terminus brings in
  the sessions from there, goes on with them in such a terminal, asks the Claude
  that is installed there, and sees what it does. Projects can be folders of
  Windows or of Linux. The shell of the terminal stays as it is, also when
  Claude ends. A session that is open in another terminal has to be closed there
  by you. Codex and OpenCode are recognized there by the name of their program,
  as on macOS and Linux.
- On Windows, the play button of a snippet runs it in WSL terminals as it does on
  macOS and Linux. It was only written there.
- With more than one shell profile, the arrow beside **New terminal** opens a
  terminal with the one you choose, in the folder of that profile if it has one.
  The button itself and its shortcut still open the default one. The command
  palette lists the profiles as well.

### Changed

- A WSL profile that names no distribution keeps to the one that was the default
  when the terminal was opened.
- Searches in earlier sessions look at the records of every terminal that is
  open, not only at those of the default profile.

## 0.6.0 — 2026-12-24

### Added

- The play button of a snippet runs it. The arrow beside it only writes it to
  the terminal, or runs it in a new terminal. Targets of a Makefile have the same
  button. Where a program runs or a line is begun, it is only written, and
  Terminus says so: Enter could answer what that program asks.

### Changed

- A click on the name of a Makefile target only writes it, as for a snippet. It
  ran the target at once.
- New colour palettes. Ocean, Orchid and Forest are clearer; Rose (pink on dark
  wine) and Amber (gold on slate) are new; Graphite is now a plain dark grey and
  Paper a clean white. Sunset is gone: who used it gets Ocean and keeps the font
  and all other settings. The settings show each palette as a small terminal.
- Easier to read in every palette: hints that programs write in the terminal's
  own grey, selected text, red buttons and menu entries, and the letters for
  changed files in the Git panel.

### Fixed

- Asking Claude works on computers where a company decides which MCP servers
  Claude Code may use. It ended there with “You cannot use --strict-mcp-config
  when an enterprise MCP config is present”. Claude still gets no tools, also
  none of the company.
- When Claude notifies you, because you asked it to or by itself, the message
  comes as a notification of Terminus, in Claude's own words. Claude Code writes
  it only to a few terminals that it knows, and said that it was sent in
  Terminus as well, where nothing came. While you are at that terminal, Claude
  sends none.
- After a click on a snippet the keyboard goes to the terminal too. It stayed on
  the button, so that Enter wrote the snippet a second time.

## 0.5.1 — 2026-12-24

### Fixed

- On Windows, Claude Code sessions that are open in another terminal can be
  brought in as well. Terminus asks first and then has Claude quit there, as
  Ctrl+C would; the shell of that terminal stays open. What you typed there and
  did not send is lost. A session stays where it is when other programs run in
  the same terminal, when an editor has it, or when Claude does not quit;
  Terminus says so then.
- Asking Claude no longer fails for those who have “Verbose output” turned on in
  Claude Code. Claude did answer, but Terminus could not read it.
- When Claude gives no answer, Terminus shows more often why: what Claude Code
  says about a missing connection, that a Claude Code is too old and where it
  is, or how it ended.
- The list of sessions to bring in looks again when you come back to Terminus,
  on macOS and Linux as well: you can have closed one of them meanwhile.

## 0.5.0 — 2026-12-24

### Added

- Stop a terminal instead of closing it, to free its memory: what runs there
  ends, but the terminal keeps its place, also after Terminus was closed. A
  button in it starts it again in the same folder, and Claude Code goes on with
  its conversation. What was on the screen is not kept. On Windows, the folder is
  the last one that the shell has told Terminus. Stop is in the question that the
  X of a terminal asks, in the menu of the right mouse button, and in the command
  palette; not for terminals that are attached to tmux.
- Claude Code on Windows: bring earlier sessions into the list, go on with those
  that ran before a restart, ask Claude in the import dialog, find a terminal
  with Claude (Ctrl+Shift+Enter), search the conversations, and see in the list
  what each agent does. It works with Claude Code that runs in Command Prompt or
  PowerShell, not inside WSL. The shell of the terminal is started again with
  the session; Terminus asks first when you have typed something there. A
  session that is open in another terminal has to be closed there by you.
- Tell an agent something from the field that finds terminals: “tell the agent
  with the refunds to add tests”. Terminus shows which agent it is and the
  sentence, which you can change; Enter passes it on. When several agents fit,
  you choose one. This works with Claude Code sessions, and not on Windows yet.
- A window with what your agents ask (Command + Shift + Enter, elsewhere
  Ctrl+Shift+A, or a click on the notification). It goes through the questions
  of the Claude Code sessions in all terminals, but for those that you have put
  off or already seen. Choose with the number keys or write your own answer.
  Explain lets your own Claude say in simple words what is asked. Permissions
  are still given in the terminal, and on Windows so are the answers.
- An info mark above every terminal. Point at it to see what the work there is:
  how Claude Code itself sums it up, what you wrote last, what Claude wrote
  last, and whether it waits for you. It is read from the records on this
  computer; nothing is sent. A click keeps it open.
- The menu of the right mouse button on a terminal copies, pastes, and selects
  everything, opens or copies the link or file under the pointer, finds text,
  keeps the info open, opens the Git changes of that terminal, shows its folder
  in the file manager or in VS Code, Cursor, or Zed, and moves the terminal to
  another workspace. It shows the shortcuts that you have chosen.
- The Git panel follows the terminal you work in: it shows the worktree that the
  shell or the Claude session there works in, and says when that changes. Choose
  another worktree of the repository at the top to stay with it.
- Control + Tab goes to the terminal that you used last, in any project. Keep
  Control down to see all of them, the last ones on top, with what each does;
  the selected one shows behind the list. Tab and the arrows go on, Shift goes
  back, Escape stays where you were. The keys can be changed in Settings.

### Changed

- The X of a terminal asks again whether to stop or to close it, also when you
  had turned that question off: it did not offer to stop before. In **Settings**
  you can turn it off again; X then closes for good.
- What a terminal does is shown with small squares of dots: they turn while a
  program works, and are an exclamation mark, a check, or a cross when it waits
  for you, has finished, or has failed. The list, the bar above a terminal, and
  the search results show the same sign.
- All icons come from one set now, and those that only decorated are gone. The
  eye in the list shows when you point at a terminal, or when it is hidden.
- A right click no longer reaches the program in the terminal. On a Mac, hold
  Option to select text in a program that uses the mouse, such as Claude Code.
- Terminus asks before it pastes several lines into a shell that would run each
  of them as a command. A single line that was copied together with its end no
  longer runs by itself.
- The commit button of the Git panel names the branch, and nothing is committed
  when the branch or the staged changes are not those that you saw.
- The name of the shell profile is no longer shown above a terminal. The menu of
  the right mouse button still tells which one it is.

### Removed

- The large view under Control + Option + Shift. The list of Control + Tab takes
  its place; its keys no longer do anything.

### Fixed

- On Windows, folders of projects are shown without `\\?\` in front, and a
  profile can have a folder such as `C:\work`.
- Two terminals that ran the same Claude session no longer open it twice when
  both start at the same moment.
- On macOS, a terminal could fail to open when several were opened at once.
- Selected text in a program that uses the mouse is no longer lost when the
  pointer moves.
- Pasted text can no longer end the paste early and run the rest of itself.
- After a dialog closes, what you type goes to your terminal again.
- A program that takes no notice when its terminal is closed no longer runs on
  without one: it gets five seconds to save its work.
- A terminal that is restarted while an editor or another program had the whole
  screen no longer keeps that screen and its mouse.
- The Git panel only takes back the stash that it showed, and leaves out other
  worktrees and repositories inside the folder.
- Stashing no longer loses a change that was made in the same moment as the last
  checkout and left the file at the same size.

## 0.4.0 — 2026-12-23

### Added

- Claude sessions that are open in another terminal can be brought in too. After
  you confirm it, Claude is closed there and continues in Terminus.
- The import dialog has a field for what you are looking for. It searches names
  while you type; **Ask Claude** lets your own Claude pick the sessions that
  fit, such as the ones open in another terminal or those about a topic. Only
  then does it get the name of the project, the names, folders, branches, dates
  and state of its sessions, pieces of what you wrote, and in how many messages
  your words occur.
- **Settings → Claude Code** has an option to continue sessions with
  `--dangerously-skip-permissions`. It is off by default. Not available on
  Windows yet.
- Images attached in Claude Code are shown in the terminal, except inside tmux
  and on Windows.
- **Find a terminal with Claude** (⌃⌥⌘↩, on Linux Ctrl+Shift+Enter): write which
  terminal you want, for example “the one with the VPN work”, and Terminus goes
  there. When several fit, they are listed, and the terminal behind the list
  changes as you move through it with the arrow keys or the mouse; Enter stays
  there, Esc brings you back. Your own Claude gets the names, folders, programs
  and state of your terminals, what a program asks you, pieces of what you wrote
  to Claude Code in them, the last thing that Claude wrote in each, and in how
  many messages and lines of output your words occur, but not the output itself.
  Not available on Windows yet.
- The same field answers questions such as “how is ABC-123 going?”. As soon as
  you write a key such as ABC-123, it shows the terminals in which that work is
  done or was discussed, what happens there, since when, and what was said last;
  nothing is sent for that. With Enter your own Claude sums it up, and you can
  ask on or go to the terminal. For this it also gets pieces with that key.
- **My agents** (the bell, ⌘⇧B, elsewhere Ctrl+Shift+L): the terminals of all
  projects that wait for you, the one that waits longest first, with the
  question and how long it has waited. Those that work, are idle, or do not say
  what they do are folded into one line each. Put one off for 30 minutes with
  the clock beside it; a new question brings it back at once. On Windows only
  those that report themselves to the terminal are listed.
- ⌘⇧J (elsewhere Ctrl+Shift+K) goes back to where you were before you went to a
  terminal from the sidebar, My agents, a search, or a notification.
- **Search in all terminals** (⌘⇧S, elsewhere Ctrl+Shift+S) looks through the
  output of every terminal and through their conversations with Claude Code. It
  goes to the terminal you choose and, in the output, to the line. On Windows it
  searches only the output so far.
- ⌘-click (elsewhere Ctrl-click) a file name in the output to open it in your
  editor, at the line that is named; only the text editor of macOS begins at the
  top. Choose the editor in **Settings → Terminal**. Pictures open in Preview on
  a Mac; any other file is only shown in its folder.
- ⌘⇧↑ and ⌘⇧↓ (elsewhere Ctrl+Shift) go to the previous and next command in a
  terminal.
- On a Mac the Option key can work as Meta, only the left one or both. It types
  characters as before until you change it in **Settings → Terminal**.

### Changed

- The import dialog lists only the sessions of the open project. Those of
  another project inside its folder are left out, and a project for the home
  folder lists only what was started right there.
- Claude Code sessions that do not report to the terminal show their state too.
  Terminus reads it from the file that Claude Code keeps about each session. Not
  available on Windows yet.

### Fixed

- Long names no longer push the import dialog and its buttons out of view.

## 0.3.0 — 2026-12-23

### Added

- The sidebar shows project icons and, beside them, every terminal of the open
  project under its workspace.
- The eye next to a terminal hides or shows it. A hidden terminal keeps
  running, so a workspace is no longer limited to what fits on the screen.
- Terminals can be dragged from the sidebar to another workspace, project, or
  pane edge. **Move to…** in the menu does the same without dragging.
- The bell above the projects lists the terminals that wait for you in all
  projects. New shortcuts go to the next one, open the list, and hide a pane.
- **Bring in Claude sessions** lists earlier Claude Code sessions of a project.
  Chosen ones are added hidden and continue when you first show them. Terminus
  also asks once when you open a new project. Not available on Windows yet.
- After a restart, a terminal offers to continue the Claude Code session that
  ran in it.

### Changed

- Terminals with an agent are named after what it works on, for example
  “Claude · Refund flow”, and keep their name across restarts.
- Headers of narrow panes leave more room for the name.

### Fixed

- Terminus asks macOS not to pause it behind other windows, which can hold back
  terminal output and notifications (macOS 14 or later).
- A terminal that asks a question stays marked until the question is answered.
- A program that redraws after its pane changed size no longer counts as new
  output.
- Shortcuts no longer act on the terminal behind an open dialog or menu.
- A terminal can be restarted when removing it could not be saved.
- A question about closing one thing no longer disappears when something else is
  done closing.

## 0.2.7 — 2026-12-22

### Added

- Desktop notifications when a program such as Claude Code waits for your
  answer or finishes. **Settings → Notifications** chooses when (pane not in
  focus, always, off) and for which events; clicking one opens its pane.
- Terminus supports the Program Status Protocol (OSC 7501), so programs can
  report that they are working, blocked, done or failed without any setup.
- The sidebar shows how many terminals wait for you per workspace.

### Changed

- The bell in a pane header stays until you have looked at the pane for a
  moment or clicked it, and its color shows whether work finished, failed or
  needs an answer.

### Fixed

- Terminals of a project that is not on screen no longer lose their bell.
- Progress updates (OSC 9;4) no longer ring the bell.
- Programs no longer think they run in iTerm2 or another terminal when Terminus
  was started from there.

## 0.2.6 — 2026-12-22

### Added

- ⌘-click (Ctrl+click on Windows and Linux) opens web links from terminal
  output in the browser; hovering shows the real address.
- ⌘⌥ + arrow keys (Alt + arrow keys on Windows and Linux) move to the pane on
  that side.
- Files dropped on a terminal insert their quoted paths.

### Fixed

- Progress bars made of block characters no longer show dark seams.
- Dark themes show the exact colors programs ask for instead of brightening
  dim ones.
- Letters are no longer squeezed together when their width is not a whole
  number of pixels.

### Security

- Updated the Git library to a release without RUSTSEC-2026-0706; Terminus did
  not use the affected function.

## 0.2.5 — 2026-12-22

### Added

- Find in terminal: ⌘F / Ctrl+Alt+F searches a pane's scrollback. Enter goes to
  the older match, Shift+Enter to the newer one, Escape closes the bar.
- Shift+Enter sends a line feed, so coding agents add a line instead of
  submitting.
- A new or split pane opens in the folder the current pane's shell is in.
- In-app updates: Terminus checks GitHub at startup (can be turned off in
  Settings → Updates), downloads the package for the computer on request,
  verifies its signature and version, and restarts into it after confirmation.
  Linux `.deb` installs only show that a new version exists.

### Changed

- macOS split shortcuts are now ⌘D and ⌘⇧D; Ctrl+D reaches the shell again as
  end of input. Saved shortcuts still on the old defaults move over once,
  custom ones stay.
- Quit (⌘Q) on macOS asks for confirmation like the window's close button.

### Fixed

- Downloaded macOS packages have a complete ad-hoc signature again; macOS
  reported v0.2.4 as damaged.
- The Restart button of an exited terminal works again: it did nothing in the
  app, and the terminal's canvas also covered it.
- A pane whose saved folder was deleted opens in the project folder instead of
  failing.

## 0.2.4 — 2026-12-22

### Added

- Terminal font setting lists the monospaced fonts installed on the computer,
  including user-installed ones (e.g. MesloLGS NF) that the macOS web view
  cannot see by name. A saved font that is no longer installed shows a warning.
- Per-pane Focus mode: maximize one terminal pane via CSS hide of sibling
  branches (no remount / no PTY impact); ephemeral `focusedPanes` map in
  `uiStore` (never persisted). Header Focus button (Maximize2/Minimize2),
  context-menu Focus, and ⌘⇧F / Ctrl+Shift+F toggle the focused pane for the
  active workspace.
- Per-pane split toolbar buttons (horizontal / vertical) on each terminal
  header; split activation travels through a single `saveWorkspace` with
  `activePaneId` so a second save cannot clobber `rootJson`.
- Zen mode (formerly sidebar "Focus mode"): ⌘⇧Z / Ctrl+Shift+Z hides the
  project sidebar; command palette entry `toggleZen`.
- Pane header shows the terminal profile label badge again (truncated, with
  profile name tooltip).

### Changed

- Default terminal line height is 1.1 (was 1.25); saved values are kept.
- The saved "SF Mono" font option becomes "System mono", which is the same font
  on macOS; "Menlo" is now picked from the installed fonts.
- Renamed settings/store APIs: `focusMode` → `zenMode`,
  `toggleFocusMode` → `toggleZenMode`. `toggleFocus` now means per-pane Focus.
- Context menu label "Focus mode" → "Focus" (en/tr i18n).
- Split-divider resize uses the full-surface overlay again (pointer capture on
  the divider + move/up on the overlay) instead of window-level listeners and
  the deferred PTY-resize drag gate (`paneLayoutDrag` removed).

### Fixed

- Terminal output is no longer throttled: every PTY read used to wait 16 ms,
  capping output near 52 KB/s on macOS and delaying each keystroke echo.
  Output is now sent immediately when idle, batched under load, and bounded by
  acknowledgements from the terminal so bulk output cannot flood the UI.
- A pane no longer stops showing output after a program prints invalid UTF-8.
- Large pastes no longer block the UI while a program is not reading input.
- tmux installed through Homebrew is found when launched from Finder or Dock.
- Turkish letters (ş, ı, ğ, ü, ç) looked thinner than the letters around them.
- Emoji overlapped the next character; they now take two cells.
- Terminal pane header icon touched the title.
- Updated Rust dependencies with published security advisories, including the
  bundled SQLite.
- Clear stale Focus state when closing the focused pane, closing a
  workspace/project, splitting while focused (header **and** command-palette /
  shortcut splits), or completing a cross-workspace pane drag (source +
  destination workspaces).

## 0.2.3 — 2026-09-26

### Fixed

- Copy and paste in terminal panes on Windows and Linux, matching Windows
  Terminal: Ctrl+C copies the selection (and still interrupts when nothing
  is selected), Ctrl+V pastes, and Ctrl+Shift+C / Ctrl+Shift+V always copy
  and paste. macOS keeps Ctrl chords as terminal control keys.
- Prompt theme and file icons (powerlevel10k, eza, lsd) no longer render as
  empty boxes: every terminal font stack now falls back to installed Nerd
  Fonts for icon glyphs while the selected font still renders text.

## 0.2.2 — 2026-07-28

### Added

- A project-first workspace tree in the resizable sidebar, with nested
  workspace creation, rename, close, reorder, terminal counts, and
  cross-workspace pane drag-and-drop.
- A unified titlebar with `Project › Workspace` context, terminal and split
  controls, one-at-a-time Git/Tasks/Snippets/tmux inspectors, and a compact
  overflow menu for narrow windows.
- Automatic foreground titles for Codex, Claude Code, and OpenCode processes,
  while preserving OSC title fallback and user-locked names.
- A hold-to-navigate project and workspace switcher using
  Control + Option + Shift and the arrow keys.

### Changed

- Removed the separate horizontal workspace tab strip to return more vertical
  space to terminal panes.
- Standardized Windows distribution on the NSIS installer and added a silent
  install smoke gate to the release workflow; MSI publishing is temporarily
  disabled.
- Updated repository screenshots and download links for the v0.2.2 interface.

### Fixed

- Converted canonical Windows `\\?\C:\...` project paths back to drive-letter
  form before spawning a shell, preventing `cmd.exe` from rejecting the
  working directory and falling back to `C:\Windows`.

### Security

- Kept foreground-process detection inside the existing structured PTY
  session boundary; no free-form shell execution was introduced.

## 0.2.1 — 2026-07-27

### Changed

- Refined search and form focus treatments for a more native desktop feel.
- Replaced prominent outer focus halos with subtle border and inset emphasis
  while preserving keyboard accessibility.
- Added reproducible multi-platform release packaging.

## 0.2.0 — 2026-07-25

### Added

- Platform-specific Tauri window and bundle configuration for macOS, Linux,
  and Windows, plus a three-OS verification workflow.
- File-level Git diff and stash views in the source-control workbench.
- Read-only Source Lens workspace powered by CodeMirror 6, with lazy language
  highlighting, Git status/origin context, and working-tree/HEAD previews.
- Full task column/card CRUD and snippet editing with accessible confirmation
  and editing dialogs.
- Shared responsive workbench panel shell, semantic status colors, platform
  shortcut labels/defaults, and lazy-loaded v0.2 feature panels.
- Root `Makefile` with documented development, verification, audit, Rust, and
  Tauri build targets.

### Fixed

- Prevented Git checkout from discarding dirty worktree changes and restricted
  checkout to local branches.
- Prevented nested project folders from inheriting a parent Git repository and
  included untracked file contents in diffs.
- Cleared stale Git/task/snippet data, dialogs, diffs, drafts, and branch forms
  when switching projects, and prevented an older same-project refresh from
  overwriting a completed mutation.
- Blocked task-board mutations while project data is loading so a temporary
  empty board cannot overwrite persisted tasks.
- Added low-frequency and window-focus Git status refresh without touching the
  high-frequency PTY data path, while preserving an already-open or loading
  diff.
- Cleared the previous Git patch while another file loads and matched diff
  filenames literally instead of interpreting pathspec metacharacters.
- Preserved Windows/Linux defaults when hydrating partial shortcut settings.
- Ignored Unix-style captured `SHELL` values when resolving the default Windows
  terminal profile.
- Avoided a false startup error before the terminal runtime registry exists.
- Rejected unsafe Makefile target names and used the native Windows database
  reveal command.
- Rejected project-local data and Makefile symlinks that escape the project
  root.
- Required configured Git author identity instead of creating synthetic
  commits, and corrected the v0.2 Git test filter.
- Separated Git file preview, diff, and stage/unstage actions so opening source
  never triggers a mutation or an unintended second view.

### Security

- Kept Git and tmux operations on structured Rust command paths.
- Preserved the no-shell/no-broad-filesystem Tauri capability boundary.
- Restricted source previews to project-scoped UTF-8 text files under 2 MiB,
  rejected path/symlink escapes and binary content, and exposed no save path.
