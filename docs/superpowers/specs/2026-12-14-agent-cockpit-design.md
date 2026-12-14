# Stunterm: Linear for agents, in a cmux-style terminal app (design)

Date: 2026-12-14, revision 2. Status: draft for the owner's review. Only the attach probe exists.
The file keeps its first name ("agent-cockpit"); the product is now **Stunterm** **[owner]**.

How to read the tags:
- **[owner]** the owner said it. Their words are quoted.
- **(my call)** a choice I added. Reject any of them.
- **[checked]** verified read-only on the owner's Windows PC on 2026-12-14.
- **[reported]** found by the attach probe or the session coordinator today; I did not re-verify it.
- **[unchecked]** not verified. Do not build on it before checking.
- `~` means the home folder on both systems (`%USERPROFILE%` on Windows).

## 1. Intent and why

**[owner]** "i want to create a linear for ai agents. that i want to add to my stuntman". "i have certain
agents that i run, but i forget which agents in which projects, because i have too many projects. and i
call these agents from various folders too and i lose track". Agents means past conversations and named
agents: "yes both". "herdr is allowed, but i dont like herdr, i like cmux better. so something like cmux
on herder". "desktop app with popup notifications".

**[owner]** On the herdr window: "it has no notications. only sounds, i have to figure out which agent
notified me. there is a working, needs you pane. but i prefer cmux better or have just gotten used to it".

**[owner]** On scope: "no you know the product, linear, i want similar for agents". On use: "i will start
using the stunterm for all". On platforms: "ok do electron or tauri, both work but i want it for both
platforms windows and mac".

So Stunterm is three things in one window, on the herdr-core runtime:
1. **Issues**: a Linear-style tracker whose assignees are agents. Assigning work runs the agent.
2. **Terminals**: cmux's layout and habits. It replaces herdr-app as the place every agent is started.
3. **Register**: every past conversation and named agent, by project, with a way back in.

**Top requirement (unchanged).** A notification says WHICH agent, in WHICH project, on WHICH issue, and WHY
(needs you, ready for review, failed). A click lands on that exact pane. A missed popup stays findable.

## 2. Goals, non-goals, anti-goals

Goals (v1):
- G1. Issues with id, project, priority, status (Backlog, Todo, In progress, In review, Done, Cancelled) and an agent as assignee. Board and list views, keyboard-driven, with a command palette.
- G2. Starting an assigned issue runs the agent in a Stunterm terminal with the issue as its first message. Terminal status moves the card.
- G3. Agents create and update issues from a CLI (`stunt issue ...`).
- G4. A popup per event naming project, agent, issue and reason. Click = that pane. Unread list, pane ring, jump to latest unread.
- G5. cmux-style sidebar, live panes, splits. New terminals and agents start here.
- G6. Projects view and `stunt where <name>`: find past conversations and named agents, reopen one.
- G7. Windows and macOS from one code base. cmux's Cmd keys on the Mac.

Non-goals (v1, all my call): cycles, teams, several users, sync between the two computers, sub-issues,
estimates, labels, Git host links (PRs), cmux's built-in browser, ports in the sidebar, other machines
(`hc machine`), full-text search inside conversation bodies, an installer, auto-update, Linux, and rows for
agents started outside Stunterm (the owner starts everything here; `floor` still covers the rest).

Anti-goals (never):
- Never send issue text, conversation text, paths or titles off the computer. No telemetry, no listener.
- Never write to, move or lock another tool's history store.
- Never mark an issue Done or Cancelled for the owner. Never merge, push, rebase or delete a branch.
- Never start an agent because another agent asked. A run starts from the owner's action only.
- Never work around, hide from, or exclude itself from endpoint protection.
- Never guess status from screen text (herdr-core's manual says the same).

## 3. Constraints

- **Windows PC [checked].** Windows 11 native. Node v26.14.0, WebView2 158, `py` launcher, git, sqlite3 CLI.
- **Endpoint protection (Windows PC).** SentinelOne, mitigation "rollbackThreat". It flagged "herdr" once today; IT released it. The herdr binaries have a valid signature (CN=herdr) **[checked]** and were flagged anyway. New unsigned executables may be rolled back. Whether the Mac is managed is unknown.
- **Runtime.** herdr-core 0.1.23 (`hc`, Apache-2.0) **[checked on Windows]**. It ships for macOS and Linux (x86_64, aarch64) and Windows (x86_64) **[reported]**. It is not the herdrdev/herdr TUI. Truth is `hc --help`, `hc --skill`, `hc schema`, and the source at herdrdev/herdr-core tag v0.1.23.
- **Only the Windows PC can be tested from here.** Section 10 lists what the Mac must prove.
- **Live terminals.** The owner has agents running now. Tests use probe terminals only (the owner approved probes).
- **Privacy.** Issues and conversations can hold secrets. Everything stays local.
- **Private formats.** Each tool's history format is its own and can change.
- **Stuntman fit [checked].** Stuntman is Python scripts plus skills with pytest and offline CI. `SPEC.md` lists "a desktop agent launcher" under *Out (for now)* and puts native Windows outside the current delivery. Approval of this design changes both; the builder updates SPEC, STATUS, HANDOFF and README in the same change.

## 4. Approaches and decisions

- **Browser page or desktop app.** A page needs no new executable but its popups are weak and the browser takes terminal keys. **[owner]** chose the desktop app. The page remains the fallback if IT refuses.
- **Tauri or Electron.** **[owner]** accepts either. **Electron + xterm.js, unpackaged (my call, agreed by the coordinator).** Tauri is smaller but compiles a never-seen unsigned executable on every build, which a rollback policy can remove mid-work; its notification click on desktop is **[unchecked]**. Electron compiles nothing of ours, and its Windows click path is documented (`click`, `Notification.handleActivation`) **[checked in Electron docs]**. Cost: size and memory. Limits: the one local `electron.exe` (v33.4.11) is unsigned **[checked]**, so a first run may still be flagged; Windows toasts need an AppUserModelID and a Start Menu shortcut **[checked in Electron docs]**.
- **How a pane gets bytes: decided, path A.** Stunterm starts `hc connect` and speaks the protocol. Proven on Windows by the probe **[reported]**: attach with `observe` and interactive, echo, resize and detach all work.

Wire format **[reported]** (source: `crates/herdr-core/src/wire.rs` and `attach.rs`, tag v0.1.23):
```
line mode:  JSON-RPC 2.0, one message per line, until the reply to hello {framed: true}
framed:     [channel u32 LE][kind u8][len u32 LE][payload]      channel 0 = JSON-RPC
kinds:      0 DATA   1 CREDIT (u32 bytes consumed; window 256 KiB)   2 CLOSE
            3 RESIZE (u16 cols, u16 rows)   4 FOCUS   5 FACTS (JSON)   6 AUTOMATIC_INPUT
```
The probe script and a captured stream are in the session scratchpad, folder `attach-spike\`
(`attach-spike.mjs`, `capture-observer.bin`). Copy both into the repo's test fixtures before that folder
is cleaned. Still open: replaying the capture in xterm.js, and the same probe on the Mac.

## 5. Architecture

```
 history stores, agent folders --read-only--> bin/stuntman_index.py --> ~/.stuntman/stunterm/index.json
                                                      ^ `stunt where`
 owner (app) and agents (CLI) --> bin/stuntman_issues.py --> ~/.stuntman/stunterm/issues.db
                                  the ONE writer and rule keeper      ^ `stunt issue ...`
 +---------------------------------------------------------------------------------------+
 | Stunterm (Electron)                                                                   |
 |  main:     hc client | run manager | issue bridge | notifier | index reader           |
 |                 ^ narrow IPC, fixed list of calls                                     |
 |  renderer: sidebar | xterm.js panes | board and list | palette | notifications panel  |
 +--------------------------------+------------------------------------------------------+
                                  | stdin/stdout (JSON lines, then frames)
                                  v
                          hc connect  -->  herdr-core  -->  terminals (agents, shells)
```

- **Issue store (my call).** One SQLite file. One Python module is the only writer and holds every rule in section 6. The app writes by calling the CLI and re-reads when the file changes. Reason: agents and the app write at the same time, and one rule keeper cannot disagree with itself. Reading directly with Electron's built-in sqlite is allowed if the pinned version has it **[unchecked]**. If one CLI call per keystroke feels slow, the builder may keep one CLI child open.
- **hc client.** One `hc connect` child. `events.subscribe` gives a snapshot, then `created/lost/restarted/finished/removed/status/turn/title/labels/size`, a heartbeat every 15 s, and `missed` plus a fresh snapshot. On a dead child or two missed heartbeats: show "runtime disconnected", reconnect with backoff, treat the new snapshot as silent. Honour CREDIT, or a busy terminal stalls.
- **Run manager.** Ties an issue to a terminal with the label `stuntman.issue=<id>`. After a restart it rebuilds the ties from the snapshot's labels, so it keeps no second truth.
- **Call list (security).** The hc API can also run programs, write files and stop the server (`machine.exec`, `file.write`, `server.stop`) **[checked]**. The renderer never gets a generic "call hc". Main exposes: `events.subscribe`, `terminal.list/get/read/attach`, `templates.list`; `terminal.run` and `terminal.label` (`stuntman.` keys only) from a user action; `terminal.kill/rm/interrupt` from a menu item with a confirm. Nothing else. `contextIsolation` on, `nodeIntegration` off, a CSP with no remote sources.
- **Replacing herdr-app.** Stunterm creates terminals itself with `keep` on, as herdr-app does **[checked]**. It shows every hc terminal, including old ones, and never writes `herdr.*` labels. herdr-app should be closed while Stunterm is used: two viewers resize one terminal against each other. **[unchecked]**: whether `hc connect` starts a stopped core when herdr-app is not running; who updates the core then (Stunterm never does; `hc update` is the owner's).

Facts about terminals **[checked]**: a terminal started as a shell has `argv` = the shell; the agent is in
`foreground.argv` and in `agent` (`codex`, `claude-code`); `cwd` is the launch folder and `foreground.cwd`
the current one. `status` is the program's own OSC 7501 report: a word in `hc ls`, an object
`{app, state, kind, msg, progress}` in `hc get`; a shell has none. Seen at rest: Codex `done`, Claude Code
`idle`. Whether agy and opencode report is **[unchecked]**. On Windows the status does not clear when the
agent exits to PowerShell (hc manual): treat it as stale when the foreground program is the shell.

**Project identity (my call).** (1) Take the recorded folder as a literal string, compared without case;
never URL-decode: `Projects\ERDC%20-%20Phase%202` is a real folder name here **[checked]**. (2) In git: the
project is the main repository root (`git rev-parse --show-toplevel`, `--git-common-dir`), so worktrees,
including the ones Stunterm makes, fold into it. (3) Not in git: the folder is the project. (4) Home or a
drive root: "No project". (5) Folder gone: "Missing folder", hidden. (6) A project has a short key for
issue ids (`CHIT`), a name, and a hidden switch, all editable.

## 6. Issues

**Fields.** `id` (`CHIT-12`: project key plus a number that is never reused), `title`, `description`
(Markdown), `project`, `priority` (None, Urgent, High, Medium, Low), `status`, `assignee`, `flag`
(none, needs-you, failed) with a reason, `created_by` (owner or an agent's terminal), times, an activity
list (comments and moves), and `runs` (number, terminal, tool, session id if known, worktree, branch,
start, end, outcome). The assignee is a tool (`claude`, `codex`, `opencode`, `agy`), a named agent
(`claude:code-reviewer`) or an hc template, or nobody.

### Who moves a card

| Event | Result | By |
|---|---|---|
| Owner creates an issue | Backlog, or the column it was created in | owner |
| Agent runs `stunt issue add` | Backlog. It never starts a run. | agent |
| Assign | No move. A **Start** button appears. With the project's auto switch on, Start fires at once. | owner |
| Start | In progress. Worktree made, terminal started (below). | owner, or the auto switch |
| Terminal `working` again after a rest | back to In progress | automatic |
| Terminal `blocked` | stays In progress, flag **needs-you** (permission, question, sign-in), popup | automatic |
| Turn ends (`working` to `done` or `idle`), or the agent runs `stunt issue review`, or exit code 0 | **In review**, popup "ready for review" | automatic |
| `error`, exit code not 0, `lost`, killed | stays In progress, flag **failed** with the reason, popup. No retry. | automatic |
| To Done, to Cancelled, reopen, back to Backlog or Todo, priority, assignee, delete | | **owner only** |

- An agent that finishes goes to In review, never to Done. Done is the owner's word after looking.
- A finish counts only after this run was seen `working`, so the idle moment at start is not a finish.
- An agent that reports no status cannot move its card by status. Its brief tells it to run `stunt issue review`, which is the second path for every agent.
- **Start by default, auto per project (my call; the owner has not answered).** Auto fires only on the owner's own assign action. A status move, an agent's `add`, a restart or a failed run never starts anything.
- **Failed or blocked.** Both stay In progress and carry a flag, sit at the top of their column, and appear in the unread list. On a failed card the owner chooses: *Run again* (new terminal, same worktree, the brief plus the failure reason), *Open conversation* (the tool's resume command, section 9), move it, or cancel it. A blocked card clears its flag when the terminal works again.
- Cancelling an issue with a live run asks "Stop the agent?". The worktree is kept.
- If the app was closed, it compares each In progress issue with its terminal at start, sets flags quietly, and shows one summary popup at most.

### Starting a run

1. Make the workspace (next part). 2. Write the brief to `~/.stuntman/stunterm/runs/<id>/brief.md`: id,
title, description, and fixed lines telling the agent to run `stunt issue review -m "<summary>"` when
finished and `stunt issue block -m "<reason>"` when stuck. 3. `terminal.run` with `cwd` = the workspace,
env `STUNTERM_ISSUE=<id>`, labels `stuntman.issue`, `stuntman.project`, `stuntman.tool`, and a one-line
first message: "Read <brief path> and do it." A file avoids quoting and length trouble on both systems (my
call). The hc manual says to put the first task in `run`, because a send to a booting agent can be dropped.
First-message arguments, read from each `--help` today: `claude [prompt]`, `codex [PROMPT]`,
`opencode --prompt`, `agy --prompt-interactive`; a template takes `argv = [template, task]`. None was run
**[unchecked]**. Check `first_message.sent` in the result; if false, flag the card failed with the reason.

### Two agents, one repository (my call)

- **A worktree per issue** for git projects: `~/.stuntman/stunterm/worktrees/<project>/<id>` on branch `stunterm/<id>`, cut from the project's checked-out branch at Start. The agent's folder is the worktree, so two runs never share files.
- One live run per issue. A second Start is refused and jumps to the first.
- No git, or isolation switched off for the project: a second Start in a folder with a live run asks first and names the running issue.
- Stunterm never merges. In review shows the branch, the worktree path and the changed-file count; the owner merges, then marks Done. Done offers "Remove worktree", which runs plain `git worktree remove` with no force flag, on the owner's click only.
- **Known gap.** A new worktree has no untracked files (`.env`, installed packages, local data). v1 answer: the per-project isolation switch. A per-project setup command is later. Long paths on Windows are **[unchecked]**.

### CLI (shape only; my call)

```
stunt issue add "Fix login test" -p chit --priority high [--assign claude]   -> CHIT-12 (Backlog)
stunt issue list [-p chit] [--status todo] [--json]
stunt issue show CHIT-12        stunt issue comment [CHIT-12] -m "..."
stunt issue review [CHIT-12] -m "what I did"      stunt issue block [CHIT-12] -m "why"
stunt issue move CHIT-12 done   stunt issue assign CHIT-12 codex     (owner only)
```
Inside a run the id comes from `STUNTERM_ISSUE`. With `HC_TERMINAL_ID` set, the caller is an agent and may
only `add`, `list`, `show`, `comment`, `review` and `block`. This stops accidents; it is not a security
wall, because an agent can unset a variable.

## 7. Screens and keys

```
+----------------+---------------------------------------------------------------------+
| [Issues]       | Chit  board | list            filter: assignee, priority   [bell 2] |
| [Terminals]    |---------------------------------------------------------------------|
| [Projects]     | Backlog    | Todo        | In progress        | In review  | Done   |
|----------------| CHIT-14    | CHIT-12 !!  | CHIT-9  claude     | CHIT-7     | CHIT-3 |
| * Chit     (2) | Add export | Fix login   |  (o) NEEDS YOU     | codex      |        |
|   main         | -          | claude      |  permission        | 3 files    |        |
|   t9 claude .. |            | [Start]     | CHIT-11 codex      |            |        |
|   t2 codex  .. |            |             |  working 4 min     |            |        |
|   erdc_phase_2 |            |             | CHIT-10 FAILED     |            |        |
+----------------+---------------------------------------------------------------------+
Issue view:  left = title, fields, description, activity, runs.  right = that run's live terminal.
Terminals:   cmux layout. Sidebar row per project: branch, folder, unread count, latest notification
             text, one line per terminal with its state. Panes split right and down; blue ring = unread.
Notifications panel:   o 14:02 Chit  CHIT-9  claude  needs you: permission     (Enter = jump to pane)
Projects:    search box, then per project: live terminals, named agents [Start], conversations [Reopen].
```

| Action | macOS (cmux, per its README) | Windows (my call) |
|---|---|---|
| Jump to latest unread | Cmd+Shift+U | Ctrl+Shift+U |
| Notifications panel | Cmd+I | Ctrl+Shift+I |
| New workspace / workspace 1-8 | Cmd+N / Cmd+1-8 | Ctrl+Shift+N / Ctrl+1-8 |
| Toggle sidebar | Cmd+B | Ctrl+Shift+B |
| Split right / down | Cmd+D / Cmd+Shift+D | Ctrl+Shift+D / Ctrl+Alt+D |
| Focus pane by direction | Opt+Cmd+arrows | Ctrl+Alt+arrows |
| Command palette | Cmd+K | Ctrl+K on a board or list; Ctrl+Shift+K anywhere |

On Windows cmux's Cmd becomes Ctrl+Shift, because plain Ctrl+D, Ctrl+U, Ctrl+K and Ctrl+N belong to the
program in the terminal. Single keys act only when a board or list has focus, never in a pane: `C` new
issue, `S` status, `P` priority, `A` assignee, `/` search, `J`/`K` move, `Enter` open, `Esc` back. These
follow Linear from memory **[unchecked]**. The palette runs every action by name, including "Start",
"Go to terminal of CHIT-9" and "Reopen conversation". No global keyboard hook in v1 (my call).

## 8. From status to a popup

One pure function: `(previous facts, event, window focus) -> notification or nothing`.

| Transition | Reason shown | Popup? |
|---|---|---|
| any to `blocked` | "needs you: permission / question / sign-in" | always |
| `working` to `done` or `idle`, or the turn number rises | "ready for review" (issue run) or "done (4 min)" | issue run: always; other terminals: only after 20 s of work (my call) |
| any to `error`; finished with exit code not 0; `lost` | "failed: ..." | always |
| exit code 0 outside a run, `created`, `title`, `labels`, `size`, start of `working` | | never |
| first snapshot, reconnect snapshot, `missed` snapshot | | never (the floor's existing rule) |

- **Text.** `<Project> - <issue id and title, if any> - <agent> <reason>`, for example `Chit - CHIT-9 Fix login - claude needs you: permission`. Without an issue the agent label is the terminal's name, else tool plus conversation title, else tool plus address. The agent's own message line is off by default, because popups show over screen shares (my call).
- **Click.** Show and focus the window, select the project, focus that pane, mark it read. On Windows a click from Action Center after a restart arrives through `Notification.handleActivation`.
- **If missed.** Each notification is also a row in the panel, a ring on its pane, a flag on its card, a count on the sidebar row and on the tray or menu-bar icon. It turns read when its pane gets focus. The log is `~/.stuntman/stunterm/notifications.jsonl` (project, issue, terminal, reason, time).
- **Noise.** No popup when the window is focused and that pane is visible. One per terminal per transition; a flip back within 3 s is dropped. More than 3 in 10 s become one popup that opens the panel. Mute per project; one Do-not-disturb switch. No custom sounds: the complaint was sounds that name nobody. (Numbers are my call.)
- The tray or menu-bar icon keeps the app alive after the window closes (my call).

## 9. History and named agents

Sources, all read-only **[checked on Windows unless marked]**:

| Tool | Where | Used fields | Notes |
|---|---|---|---|
| Claude Code | `~/.claude/projects/<dir>/<session>.jsonl` | `cwd`, `sessionId`, `gitBranch`, `timestamp`, first `user` line | Take the folder from `cwd`; the directory name is lossy. 174 deeper files look like subagent runs **[unchecked]**: hidden. |
| Codex | `~/.codex/state_5.sqlite`, `threads` | `id`, `cwd`, `title`, `first_user_message`, `updated_at`, `source`, `git_branch`, `archived` | Last 30 days: 183 threads, 69 folders; 149 are `source = exec` (worker runs), 15 subagents. Both hidden by default (my call). |
| agy | `~/.gemini/antigravity-cli/conversation_summaries.db` | `conversation_id`, `title`, `preview`, `workspace_uris`, `last_modified_time` | 452 rows; `workspace_uris` format **[unchecked]**. |
| opencode | `~/.local/share/opencode/opencode.db`, `session`, `project` | `id`, `directory`, `title`, `time_updated`, `parent_id`, `agent` | 4.2 GB. Indexed queries only; never copy or scan. |

Rules: sqlite opened `mode=ro` with a short busy timeout, never `immutable` on a live file; a locked store
is skipped and named in the UI; each reader checks its columns and says "format changed" instead of
guessing. The index holds metadata only (first message cut to 200 characters). One Python indexer feeds
the app and `stunt where` (my call).

Named agents: `~/.claude/agents/*.md` (28), `<project>/.claude/agents`, `~/.codex/agents/*.toml`,
`<project>/.codex/agents`, `~/.config/opencode/agents` (11; the singular `agent` folder is absent), and
`hc templates` (none today). They are also the assignee list for issues.

Reopen and start. Flags read from each `--help` today; **no resume was run** **[unchecked]**:

| Tool | Reopen a conversation | Start a named agent |
|---|---|---|
| Claude Code | `claude --resume <session-id>` (`--fork-session`) | `claude --agent <name>` |
| Codex | `codex resume <SESSION_ID>` (`-C <dir>`) | **[unchecked]** |
| opencode | `opencode --session <id>` (`--fork`) | `opencode --agent <name>` |
| agy | `agy --conversation <id>` | `agy --agent <name>` |

If a live terminal already runs that session (its id is in `foreground.argv` or a label), jump to it.
Otherwise `terminal.run` in the recorded folder. The row always offers "Copy command". **[unchecked]**:
whether a resume must start in the original folder; whether `terminal.run` can start an npm shim such as
`codex.cmd` from `argv` or needs the `line` parameter. `stunt where <name>` prints matching named agents,
live terminals, issues and conversations with their commands, and `--json` when piped.

## 10. macOS: what must be checked there

Nothing below was tested. Each is a check for the Mac pass (slice 9), and cheap ones run earlier.
1. The attach probe passes unchanged (frames, RESIZE, CREDIT) against the Mac's herdr-core.
2. How Stunterm finds `hc`, `git`, `python3` and the agent CLIs: a Mac app started from the Dock does not get the shell's PATH. Needs a lookup plus a setting.
3. Whether `hc connect` starts a stopped core, and where the core and its config live (the manual names `~/.config/herdr-core` and `~/.local/share/herdr-core`).
4. Status behaviour: on Unix the status clears when the shell returns to the foreground (hc manual), unlike Windows.
5. Every store path in section 9 and each tool's resume and prompt flags on the Mac's installed versions.
6. Popups: permission prompt, the `click` event, behaviour of an unsigned and unpackaged app. `handleActivation` is Windows only, so a click after a restart needs its own answer.
7. Gatekeeper and file-access prompts for Documents and Desktop, for Electron and for the core (the manual says grants given to Herdr.app do not pass to the core).
8. Cmd keys from the table, the menu bar and the menu-bar icon.
9. Paths: `/` separators, case rules, worktrees under `~/.stuntman`.
10. Intel or Apple Silicon: Electron and herdr-core builds match the machine.

## 11. Left to the builder

UI framework, layout code, colours, fonts, xterm.js add-ons. Issue table layout and the change signal
between CLI and app. Index file layout and refresh timing. Exact `git` calls. How Python is found (`py -3`
on Windows, `python3` on the Mac). Whether `issue` and `where` are verbs of `bin/stunt` or their own
scripts. The Electron version (pin it exactly, commit the lock file). Code lives in `stunterm/` in this
repo and is not wired into `install.sh` until the owner says so (my call).

## 12. Build order (thin slices, usable early)

| # | Slice | Usable for | Done when |
|---|---|---|---|
| 0 | **Attach proof.** Protocol part is DONE on Windows **[reported]**. | | Left: `capture-observer.bin` replays correctly in xterm.js; probe script and capture are in the repo's fixtures. |
| 1 | **Issues core and CLI.** Python only, no executable, both systems. | Tracking work from any terminal today; agents can file issues. | Every row of the move table is a passing test; an agent caller is refused `move done`; two writers at once lose nothing; pytest green. |
| 2 | **Shell, sidebar, one pane, new terminal.** | Basic herdr-app replacement. | A status change shows within 1 s; a full-screen program draws right, typing and resize work; closing a pane leaves the program running; a kill of the `hc connect` child shows "disconnected" and recovers; the call-list test passes. |
| 3 | **Notifications.** | The owner's main complaint. | Each row of section 8's table is a passing test. On the PC: a blocked probe gives a popup naming project, agent and reason; the click focuses that pane; ignored, Ctrl+Shift+U reaches it; a reconnect gives none. |
| 4 | **Board, list, issue view, palette, keys.** | Linear-style tracking in the window. | An issue is created, prioritised, assigned and moved without the mouse; a CLI change appears within 1 s. |
| 5 | **Start an issue.** Worktree, brief, run, automatic moves, flags. | The core loop. | Start on a probe issue makes the worktree and terminal; the card goes In progress, then In review at turn end; a blocked and a failed probe set their flags and popups name the issue; two issues in one repo run in two worktrees; nothing reaches Done by itself. |
| 6 | **Splits, workspaces, layout restore, rename, close.** | Daily terminal use. | Panes side by side and stacked; layout survives a restart. |
| 7 | **Index, `stunt where`, Projects view, reopen.** | "Which agent, which project". | 30-day counts equal a direct count taken in the same minute; store files unchanged in size and time; Reopen works once per tool, tried by the owner. |
| 8 | **Named agents and templates as assignees.** | | Every agent file found by hand appears; an issue assigned to one starts it. |
| 9 | **macOS pass.** | The Mac. | All ten checks in section 10 answered, slices 1 to 8 pass there. |

## 13. Testing

- **Pure functions first:** the move table (6), the popup table (8), project identity (5), the frame codec against the captured stream.
- **Python:** pytest with tiny synthetic stores and issue files built in the test. Never copy a real transcript into the repo. Include a `%20` folder name, a missing folder, a locked database, a missing column, and two writers at once.
- **App:** `node --test` against a fake `hc` that speaks JSON lines and replays recorded frames. CI stays offline.
- **Safety:** the renderer cannot reach a method outside the call list; labels outside `stuntman.` are refused; no request leaves the computer; an agent caller cannot set Done.
- **Git:** worktree tests run in a temporary repository, never in a real project.
- **By hand:** the popup checklists on each system. Live tests use probe terminals and probe issues only; a test never touches a terminal it did not create.

## 14. Risks

| Risk | How the design limits it |
|---|---|
| SentinelOne flags or rolls back the app | No compiled code of ours, no installer, no self-update, no runtime download, no native module, no global hooks, no injection. It reads only the user's own files and starts only `hc`, `git` and Python. Tell IT what will run (the pinned `electron.exe` and its hash) **before** the first run. If flagged: stop, report to IT, never retry under another name or path. If refused: the page fallback. Slice 1 needs no executable at all. |
| Runaway agents (an agent files issues that start agents) | Agent-made issues land in Backlog and never start. Auto-start fires on the owner's assign only. No automatic retry. |
| A bug disturbs live agents or a repository | Call list, probe-only tests, confirm on kill, one live run per issue, worktrees outside the repository, no merge, no force. |
| The Mac behaves differently | Section 10, checked before the Mac is called supported. Until then the doc claims Windows only. |
| herdr-core changes (0.1.x), or herdr-app did work we now miss (core start, updates) | Check `hello` generation and methods at connect and refuse politely on a mismatch. The two **[unchecked]** items in section 5 are checked in slice 2. |
| A card shows In review when the agent only asked a question in prose | In review means "the agent stopped; look". The owner replies in the pane and the card returns to In progress by itself. |
| A worktree lacks `.env` or packages, so the run fails | Per-project isolation switch; the failure is flagged with its reason. |
| A tool changes its history format | Column checks, "format changed" in the UI, other stores keep working. |
| Secrets in issues, titles, popups | Local files in the user's home only, metadata cut to 200 characters, message text off in popups. |
| Popup fatigue | The noise rules in section 8, all adjustable. |

## 15. Open questions for the owner (most important first)

1. Assigning an issue: wait for **Start** (designed default), or start at once? The per-project auto switch covers both; which should be the default?
2. Is a worktree per issue the right default, given that a worktree has no `.env` or installed packages?
3. May we ask IT to allow an unpackaged Electron app on the PC before its first run? Is the Mac managed by IT too?
4. Issues live on each computer separately, with no sync between the PC and the Mac. Is that acceptable for v1?
5. A turn that ends moves the card to In review, even when the agent only asked a question. Acceptable?
6. May agents file issues freely (they land in Backlog and never start a run)?
7. Should a popup also show the agent's own message line?
8. Are the Windows keys in section 7 right for you?
