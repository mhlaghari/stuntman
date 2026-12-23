# Stunterm

A desktop window for your herdr-core terminals: a sidebar lists them by
project with their status, one pane shows a terminal live, and
"+ New terminal" starts a terminal in a folder you pick.

Right-click a sidebar row (or press F2 on it) for its menu: rename it
inline, highlight it with one of five colours, pin it to a "Pinned" group
at the top of the list, copy or open its folder, or close the terminal
(after a confirmation — the program running in it is stopped).

## Callsheet on feat/callsheet

**Agents** lists every agent session, grouped by project, with requests for
you at the top. The conversation sits in the middle. **Changes** and **Docs**
open beside it. Enter sends and Shift+Enter adds a line. The app follows the
light or dark setting of the system.

### Start a session

Choose **New session** (Cmd/Ctrl+N) or the **+** beside a project. Write the
task, then pick an agent and a folder. herdr-core must be connected.

**Work in an isolated copy** creates a git worktree on a new branch, so two
agents in one project cannot overwrite each other. It is ticked for you when
another agent is busy in that project. Worktrees live in
`~/.stuntman/callsheet/worktrees/<repo>/<branch>`. They start from the last
commit, without uncommitted changes or ignored files such as `node_modules`.
Callsheet never removes them. Merge the branch, then run
`git worktree remove <path>` in the project.

### Which agents appear

On a Mac, sessions you started in any terminal appear by themselves: Claude
Code, Codex, LLH and Antigravity. So do Codex threads of the ChatGPT app from
the last 24 hours. Those are read-only: reply in that app, or choose
**Continue in a copy**. If two Codex terminals share a folder and Codex runs
through its background server, the conversations cannot be told apart. The
rows then show the terminal text only.

When an agent in herdr-core or cmux waits at a question, its terminal screen
appears with buttons for the choices and keys. A key is sent only if the
screen is still the one you saw.

### All projects

**All projects** lists every project an agent worked in, in this order: needs
you, your turn, working now, this week, earlier. Each row says what the project
is, how the last conversation ended and the next step. The rows are saved in
`~/.stuntman/callsheet/projects.json`, so they stay when an agent deletes its
old conversations. Text shown there can also be read on a paired phone.

The first scan goes back 30 days. In `~/.stuntman/callsheet/config.json`,
`projectsSince` sets another date, and `projectNotes` names a folder of
`<project>.md` files whose `description:` line replaces the README text.

### Project page

Click a project name. The page shows the next step from the project's own
notes, its agents, Git state, notes and recent sessions. **Start an agent on
this** opens a new session with that next step. **Pin** keeps the project at
the top. Projects are added when an agent runs in them.

### Phone and other computers

Choose **Devices** in the sidebar. **Connect phone** shows a QR code. The phone
needs the Tailscale app on the same account. The button publishes port 4600
inside your tailnet with `tailscale serve`; other logins are refused. A paired
phone can read, reply, press the choice keys and start agents, but only in
folders that are already projects. Remove a device in the same dialog.

For another computer, install Callsheet and Tailscale there and choose
**Show address and code**. Enter both on this computer. The Mac must be awake
and the Callsheet service must run. It does not start at login; to add that,
see `tools/cs-service.js`.

### Order of the list

Requests for you are at the top, then **Your turn**: agents that finished and
that you have not opened since. **Clear** empties it. Pinned projects are next.
After them, projects with a working agent come first, then the project with the latest turn. Sessions inside a project
follow the same rule. The time on a row is the start or end of its last turn.

### Read Claude sessions

Claude conversations come from the transcripts in `~/.claude/projects`,
including sessions started in another terminal app.

On a Mac you can reply to sessions that run in herdr-core or in cmux. For
cmux, Callsheet pastes your message into that session's own panel and submits
it. It first checks that the agent is still running there. If it is not,
nothing is sent. A half-typed draft in the panel may be sent along with your
message, so clear it first. Sessions in other terminal apps are read-only.

**Continue in a copy** forks the conversation into a new terminal and leaves
the original alone. Paired devices can read these transcripts too.

**Move to Callsheet** closes an idle Claude or Codex session in its own terminal and
resumes the same conversation in herdr-core. After that you can close the old
terminal. herdr-core keeps the session running when Callsheet is closed.
Text typed in the old terminal but not sent is lost, and so are the options
the agent was started with. LLH has no move, because it would lose its profile.
Callsheet refuses the move if the agent is busy, has
a background command running, or has no saved conversation for that folder.

A **Remote** label marks a session with a Remote Control link. The label comes
from Claude's local session file, which does not say if the link is still live.

### Search

Open **Search** with Cmd+K on Mac or Ctrl+K on Windows. Live sessions appear
immediately. Enter opens the first result. **Next request** or Cmd/Ctrl+Shift+U
cycles through waiting agents, oldest first. Drafts stay in memory per session
until sent or the window closes. Switching to another view pauses the dashboard.

History search covers local Codex index entries, the 80 most recently modified
Claude session files, Antigravity metadata returned by its most recent session
list, and configured vault notes. OpenCode and LLH appear in live search.
A local desktop can resume a historical conversation through herdr-core when
its folder is known. Remote sessions stay on their original computer. Use
Node 22.13+ for the optional read-only Codex SQLite folder lookup.

The desktop subscribes to events and checks for missed changes every 15 seconds.
Agent tools without hooks refresh on independent schedules. An empty provider
can take up to a minute to appear. Search snapshots expire after 30 seconds.
The background service stays available for paired devices after the window closes.

To measure search and session switching offline, run `node tools/cs-bench.js`.
It creates its own synthetic history and deletes it on exit. For a comparison,
pass the path to an earlier copy of the `src` directory as the first argument.

### Continue a task in another agent

Choose **Hand off** on a session with a working folder. Review the task, latest
agent reply, unresolved request, recent project notes and Git status. Callsheet
uses the context available on that host. It skips raw terminal output. You can
add an in-progress board issue and edit the next step. Check for secrets and
make sure the original agent has stopped editing before starting another one.

- On the host desktop, start Claude Code, Codex, Antigravity or OpenCode via
  herdr-core. The chosen CLI must be installed. Callsheet passes the path of a
  private Markdown file to the new CLI. If its sandbox cannot read that file,
  copy the draft into the agent yourself.
- A paired device can send to an idle, writable agent in the same folder on
  the source host. **Copy** also works without a destination. Changing agents
  leaves the original session open. Callsheet does not synchronize checkouts.
- Task type and recent quota readings determine the suggested destination.
  Change either selector before sending. CL means Claude and CX* means a Codex
  snapshot. The lower of the two remaining quota windows determines headroom.
  Stale or missing readings contribute no capacity estimate. The suggestion
  makes no model request.
- Preview IDs expire after 30 minutes and can be sent once. Sent notes and
  task links live in the host's Callsheet state directory, which defaults to
  `~/.stuntman/callsheet`. The history keeps up to 50 handoffs. The audit log
  contains identifiers only. Redaction is best effort.

### Catch up and focus

**Briefing** shows current requests first, then worker failures, completions,
agent stops, handoffs and ended sessions. It starts at the last 6 pm in the
viewer's time zone. Select 24 hours or seven days to go further back. The
report uses the last 512 KiB of the worker ledger and recent recorded events,
up to 500 results per machine. Hook events require the corresponding hook to
have been active. An agent stopping does not establish that a task passed.

Focus keeps this project's sessions, errors and requests for input visible.
Registered projects with matching keys share the view across machines. Other
folders use the selected working directory and its descendants. Turn it on from
Search with **Show only this project**. **Show all** returns to all sessions.

## Run

```bash
npm install
npm start
```

herdr-core must be installed and reachable (`hc connect`). The window
reconnects on its own when herdr goes down.

## Build private desktop previews

From `stunterm/`, install the app dependencies with `npm ci` in a fresh
checkout. If `node_modules` points at a working sibling checkout, keep that
installation intact. The packaging tools have their own lockfile.

```sh
npm ci --prefix packaging
npm run dist:mac
npm run dist:win
```

The build stages the application in a temporary directory and copies the
finished installers to `release/`. The Mac target builds an ad hoc signed
Apple Silicon DMG on macOS. The Windows target builds a per-user x64 NSIS
installer. Preview builds use the stock icon, skip publishing and have no
Developer ID notarization or Windows publisher signature. Test the EXE on
a Windows machine before distribution.

The desktop uses Electron's bundled Node runtime for the local service.
`CS_NODE` overrides it. Install herdr-core for terminal features, Python 3
for Issues, Git for repository context, and the agent CLIs you intend to use.
The installer leaves agent sessions, hooks, account setup and device pairing
alone. A running service is reused. Closing the window may leave the service
running for paired clients. Run one desktop viewer at a time.

## Testing without your live terminals

```bash
npm test                                                  # unit tests, fake hc
STUNTERM_FAKE=1 npm start                                 # run against the fake hc
STUNTERM_FAKE=1 STUNTERM_SMOKE=<png path> npm start       # + a screenshot, then quit
```

- `STUNTERM_FAKE=1` runs `test/fake-hc.js` instead of the real `hc`. Never
  start the app without it on a machine with live terminals: two viewers
  resize the same terminal.
- `STUNTERM_SMOKE=<png path>` captures the window 2 s after the first state
  with a project, writes the PNG, and quits 0 (quit 1 after 20 s without
  one). `STUNTERM_SMOKE_TERMINAL=<address>` selects that terminal first.

## Gotcha

An agent started in herdr-core gets the login context herdr-core was started
in. If that was a background session, the macOS keychain refuses it, and LLH
stops with "API key auth failed". Restart herdr-core from a normal terminal.
That ends every session inside it.

Close herdr-app while using Stunterm: two viewers resize the same terminal.