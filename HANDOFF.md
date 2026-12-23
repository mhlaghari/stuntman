# HANDOFF

## All projects page — 2026-12-23

On `feat/callsheet`, pushed, not merged. 449 Node tests pass.
`src/node/catalog.js` scans Claude, Codex and LLH history for project folders
and saves a `card` on each entry of `projects.json`: `about`, `last` (asked,
answer), `next`, `at`, and `holds` for a folder that only contains other
projects (hidden). It runs when the page opens (`GET /v1/projects?fresh=1`, at
most once a minute). `renderProjects` in `view.js` shows it.

- Antigravity-only projects are found only while a session is live.
- Git state is not on the list, only on the project page: `git` took minutes
  across all folders here.
- The owner wants projects since Stunterm began (2026-12-14), not older ones:
  `projectsSince` is set in the local config.

## Callsheet as the only window — 2026-12-23

On `feat/callsheet`, pushed to GitHub on 2026-12-23, not merged. 447 Node
tests pass. Kept out of the public repo: `opencode.json`, `skin 2.css`,
`docs/superpowers/research/` and `docs/superpowers/designs/`. `stunterm/README.md` covers use.

- **All agents:** `src/node/adapters/cli.js` finds Codex, LLH and Antigravity
  terminals and ChatGPT-app Codex threads. `registry.js` `joinAgents` merges
  each with its terminal.
- **Questions:** `GET …/screen` and `POST …/key`, with a mark so that a key
  only goes to the screen the user saw.
- **Projects:** `src/node/project-home.js`, pins, and automatic registration.
- **Phone and peers:** `src/node/connect.js` and the Devices dialog.
  **Boundary changed:** a paired phone may start agents, only in registered
  project folders (else 403 `unknown_folder`).
- **Fixed in `src/main/hc.js`:** herdr-core puts several events in one frame.
  The client dropped the connection each time. `model.js` now reads a question
  that comes before the first turn (Codex hook review).

Checked live on throwaway sessions: Claude, Codex, LLH and Antigravity start
in herdr-core; replies reach Codex and LLH in cmux and Codex in herdr-core;
Codex moves from cmux; a phone-sized browser paired over the Tailscale address
started Codex, answered its hook question and replied.
**Not verified:** a real iPhone, a second computer, Windows, keys sent to
cmux, **Continue in a copy** for Codex, Antigravity past its folder-trust
question.

Gotchas:
- LLH started in herdr-core fails with "API key auth failed": the running
  herdr-core (since 2026-12-14) is in a `Background` session, where the
  keychain is locked. LLH in cmux works. Restarting herdr-core from a normal
  terminal should fix it, but ends t1 and t2. Not done.
- `tailscale serve` also listens on port 4600. To stop the service, use the
  pid in `~/.stuntman/callsheet/node.json`, never "whatever listens on 4600".
- Codex outside cmux runs through a shared server and stores its threads as
  `vscode`, like the ChatGPT app. `originator` in the rollout tells them apart.
- `codex queue` only stores a message; nothing runs it. So ChatGPT-app threads
  stay read-only.
- Listing takes about 1 s on a busy Mac (`ps eww` and `lsof`), every 5 s.

Next: the owner uses it for a day and pairs the iPhone and the PC, then review
and merge. Later ideas: review with proof, agent race, night shift, project lead.

## Callsheet redesign — 2026-12-22

On `feat/callsheet`, uncommitted. Goal: the standard of T3 Code and Xirp.
All 437 Node tests pass. `stunterm/README.md` covers use.

- **Conversations:** `src/node/transcript.js` reads the tail of Claude
  transcripts. Before, 11 of 13 real sessions opened empty. `registry.js`
  joins the CLI, hook and terminal rows of one process.
  Sessions with a Remote Control link carry a **Remote** label.
- **Replies to cmux:** `findPanels()` in `src/node/adapters/cmux.js` maps a
  Claude process to its cmux panel, and `send` checks it again before pasting.
  Tested live on a throwaway session. Two known gaps: cmux did not protect a
  draft typed by script, and a send in the half second while Claude exits
  can still reach the shell.
- **Move to Callsheet:** `src/node/move.js` closes an idle Claude process and
  resumes it in herdr-core. Tested live from cmux; the conversation carried
  over. The process must be gone before the resume, or two copies would write
  to one transcript.
- **Order:** busy projects, then latest turn (`statusUpdatedAt` in Claude's
  own session file; transcript dates change while a session is idle).
- **New session:** prompt, agent, folder, optional git worktree
  (`src/node/repo.js`).
- **One layout:** projects, conversation, side panel. `app.js` `patch()`
  updates the page in place, so selection, scroll and opened steps survive.
- **One skin:** tokens in `src/web/style.css`, light and dark, Geist bundled.
  `src/renderer/skin.css` only uses those tokens.

Verified on the Mac: reading real sessions, and with simulated agents
approve, send, start in a worktree, hand off, briefing and browser split.
The 2026-12-23 entry above lists what is still unverified.

Gotchas:
- Restart the app and its service (port 4600) to load this code. The
  installers in `release/` predate it.
- The page pauses while its window is hidden. For automated screenshots, turn
  on focus emulation or the pane stays blank.
- The tests use a small DOM stub that skips `patch()`. Check UI changes in the
  real window.
- `src/renderer/skin 2.css` is an iCloud duplicate of the old skin. Unused.

Next: try New session and Continue in a copy on real herdr-core, then review
and commit.

## Callsheet desktop previews — 2026-12-20

The current Electron app opened on the Mac. See `stunterm/README.md` for
private DMG and EXE builds. The artifacts are in `stunterm/release/` and
ignored by Git. Installer work remains uncommitted on `feat/callsheet`.
All 420 tests passed. The Mac image mounted and verified, and the copied
app displayed five simulated sessions and opened Briefing. The Windows
installer and x64 payload passed archive checks. Windows execution, public
signing and notarization remain outstanding.

Before replacing the desktop framework, measure Antigravity discovery.
The Mac service's `agy acp` child reached about 880 MiB RSS during a
session with only Claude rows. Investigate starting it when needed and
releasing it safely when unused. Keep phone work on the paired web client
for now. Test reconnect, alerts, approvals and replies on a physical phone.


## Callsheet handoffs, briefing and focus — 2026-12-20

On `feat/callsheet`, still uncommitted. See `stunterm/README.md` for use and
limits. The host prepares a draft on demand. The user reviews it and chooses
an idle destination in the same folder or launches a new local CLI. The
original session stays open. Routing reuses the existing quota probe. Briefing
reads the bounded local activity log and worker ledger on demand. Focus keeps
urgent requests visible across projects. No dependencies or timers added.

Mac verification with isolated state and simulated providers passed all 419
Node tests, two loopback nodes, desktop handoff and briefing, and a paired
390 px web view. The benchmark still issued 20 requests for 20 switches.
Next verify actual Windows and Mac CLI launches, note access from each CLI
sandbox, paired connectivity and real CPU usage. No real session, service
configuration or pairing was changed.


## Callsheet performance pass — 2026-12-20

Work remains uncommitted on `feat/callsheet`. From the original stuntman
checkout run `npm --prefix ../stuntman-callsheet/stunterm start`. Do not
overwrite the sibling checkout or assume its untracked files exist in Git.

- Desktop receives events through the main process. Hidden dashboards disconnect.
  Claude, OpenCode, LLH and Antigravity discovery use independent snapshots.
  Slow Git lookups, quotas, remote sessions and port scans no longer hold up
  a subscribed local dashboard. Search indexing uses a worker on demand.
- Compact session queue, real machine names, per-session drafts, immediate live
  search and Next request. Historical resume uses the original folder and
  waits for the new terminal. See `stunterm/README.md` for limits.
- Verified on Mac with fake tools and isolated state. All 410 Node tests passed.
  A simulated Claude notification appeared in Electron in 164 ms. Search kept
  focus and per-session drafts survived switches. Over 22 idle seconds with empty
  Claude and OpenCode CLI fixtures, invocations dropped from 34 to 2 and main
  panel writes from 6 to 1. The offline benchmark went from 100 to 20 requests
  for 20 switches. Initial indexing costs more due to worker startup.
- Actual history metadata resolved folders for 77 unique Codex entries and the 80
  sampled Claude files. No real conversation was launched. No pairing, hook
  installation, background service installation or live Windows testing was done.
- Next check a live Mac/Windows pair, including reconnection and idle CPU over
  a longer interval. A possible next feature is linking a board issue to each
  participating session and its last handoff across machines.

## Callsheet v1 built (full scope + Away mode + Browser + cockpit suite) — 2026-12-18

**Worktree `../stuntman-callsheet`, branch `feat/callsheet`. All waves W0–W8 built and verified offline; uncommitted, nothing pushed, `stunterm/package.json` untouched.**

**What was built (100% delegated via `bin/stunt` to Gemini 4 Hydrogen & Carbon; 0 direct code edits by orchestrator):**
- **Spec & Design:** Repaired `docs/superpowers/specs/callsheet-v1.md` fixing all 12 blockers and 11 majors from `SR1-neon-spec-review.md`; copied approved Arcade Pop + Cream reference `docs/superpowers/designs/callsheet-wireframes.html`.
- **W0 Foundation:** `stunterm/tools/cs-check.js` (excludes `# SKIP`/`# TODO`, `-uall` porcelain), `stunterm/src/node/store.js` (atomic writes, raw unquoted token files, `audit.jsonl`, Windows `icacls`), `adapter-contract.js` + 5-harness `adapters/fake.js`, `test/fake-hc.js` extensions.
- **W1–W2 Core & Mesh:** `auth.js` (role bound at `pair/start`, 30-day TTL, 5-try lockout), `server.js` (loopback-only enforcement for `local`/`hook` routes, `Tailscale-User-Login` check, 1 MiB `/v1/hook` limit, SSE socket cleanup), `registry.js` (no `vendor:'shell'`, `\r\n` collapsed on carriers, 15-min stale hide timeout), `projects.js` (`$HOME`/drive-root guard, literal `%20`), `peers.js` (live `peers.json` reload), `config.js` + `main.js` CLI (`serve`, `pair`, `devices`, `revoke`, `peer`, `away`).
- **W3 All 5 Agents + Away Mode + 3 Carriers:** `adapters/hc.js` (`describe()` `!shell` check, `path.win32`), `hooks/callsheet-hook.js` + `adapters/hooks.js` + `routes/hook.js` (full untruncated `fullCommand` up to 16 KiB, `idle_prompt` excluded, subagent guard, `AskUserQuestion`/`ExitPlanMode` fallthrough, concurrent `requestId` holds with disconnect abort cleanup), `adapters/claude-agents.js` (`claude agents --json`), `adapters/tmux.js`, `adapters/cmux.js`, `adapters/llh.js` (`~/.pi/agent/llh-phone-token` + `127.0.0.1:8787`), `adapters/opencode.js`, `adapters/agy.js` (ACP JSON-RPC).
- **W4 Cockpit Inspect Engine:** `diff.js` (`unstaged|staged|branch|last-turn`), `markdown.js` (`realpath` guard + `fs.watch` `doc.changed`), `ports.js` (`lsof`/`netstat` child-PID dev ports), `telemetry.js` (`ledger.jsonl` + cached `usages` + battery), `search.js` (read-only Codex/Claude/Vault search + resume argv), `routes/inspect.js`.
- **W5 Arcade Pop + Cream Web & iPhone 17 PWA:** `stunterm/src/web/{index.html,style.css,manifest.webmanifest,markdown-view.js,api.js,view.js,app.js}` — permanent `#cs-composer` outside `#cs-main` so SSE refreshes never wipe typed replies or dismiss the iOS keyboard, strict CSP, 44px+ touch targets, full command display, Diff/Docs/Preview tabs, `Cmd+K` palette, Telemetry strip.
- **W6 Unified Stunterm Electron Shell + Built-in Browser:** `stunterm/src/main/{browser-pane.js,capture.js,callsheet.js}` (`WebContentsView` split browser, console/error ring buffer, `snapshot`, `act`, Click-to-Grab `pickElement`, `takeShot` + `ClipRecorder`, system `node` spawn instead of detached `electron.exe`), `routes/browser.js`, `tools/cs-browser.js` + `bin/stunt browser` routing, additive integration in `app.js`/`preload.js`/`renderer.js`/`style.css`.
- **W7–W8 Tools & E2E:** `tools/cs-wire-hooks.js` (dry-run default, `--apply`, `--remove`, conflict/Codex warnings), `tools/cs-service.js` (`launchctl bootstrap` with `PATH` on macOS, hidden VBS + `schtasks` on Windows), `test/cs-e2e.test.js` + `test/cs-e2e-hook.test.js`.

- **R1–R5 Live Desktop & Visual Repairs (verified by live screenshot capture):** Filtered archived inactive `agy` sessions >6h (504 -> 16 recent), faithfully styled Electron shell + web UI to Arcade Pop + Cream with SVG dark rail, removed broken CSP-blocked `<iframe>` and legacy `[ Pick Element ]` brackets, booted directly into Callsheet with Split Browser Launchpad & `loadError` card, added SSRF-guarded `callsheet:fetch` Electron IPC proxy + `pollOnly` mode (fixing `file://` -> `127.0.0.1:4600` `CROSS_SITE` 403 while keeping `server.js` CSRF strict), hid `Pair` tab when authenticated, compacted multi-line `bin/usages` quotas pill (`deepseek $6.19`), and formatted numeric epoch-ms message timestamps to `HH:MM`.

**Verified (host-run):**
- `npm --prefix stunterm test`: **397/397 passed** (0 failed, 0 skipped, 0 todo; includes all 61 pre-existing Stunterm tests + 336 new Callsheet tests across 25 `cs-*.test.js` suites).
- `python3 -m unittest discover -s tests`: **183/183 passed** (`OK (skipped=1)`).
- Live desktop window (`npm --prefix stunterm start` + `node stunterm/src/node/main.js serve` on `127.0.0.1:4600`) captured and visually verified: Arcade Pop + Cream cockpit, live sessions, Split Browser rendering `http://127.0.0.1:4600/` side-by-side, zero `CROSS_SITE` errors.
- `bash -n bin/stunt`: exit 0. `stunterm/package.json` unchanged.

**Worker cost (37 `agy` calls: Hydrogen primary + 3 early Carbon units, W0–W8 + R1–R5):**
- 3,069,545 tokens (2,353,268 in / 716,277 out + 24,585,746 cache read) · `$0` (Antigravity subscription). Note: Gemini 4 Hydrogen passed every assigned unit first try at 5x–10x lower quota burn than Carbon.

**Next steps (owner by hand):**
1. Review changes in `../stuntman-callsheet` and test locally: `CS_FAKE=1 node stunterm/src/node/main.js serve` (or launch Stunterm via `npm --prefix stunterm start`) and open `http://127.0.0.1:4600`.
2. Preview hooks safely (dry-run): `node stunterm/tools/cs-wire-hooks.js --vendor claude` and `--vendor codex`; pass `--apply` only when ready.
3. Expose via Tailscale Serve on Mac & PC: `tailscale serve --bg 4600`, set `allowedHosts` + `tailscaleUser` in `~/.stuntman/callsheet/config.json`, run `node stunterm/src/node/main.js pair` to pair your iPhone 17 (Add to Home Screen), and `pair --peer` / `peer add` to link Mac and office PC.
4. Run `npm --prefix stunterm test` on the Windows office PC, then commit when ready.

## Callsheet experiment (previous state) — 2026-12-18

**Worktree `../stuntman-callsheet`, branch `feat/callsheet` (cut from
`feat/stunterm-issues`). Nothing committed, nothing pushed. No build started.**

**Goal (owner).** His own app, not T3 Code. It monitors and replies to all his
coding-agent sessions (Claude Code, Codex, Antigravity, OpenCode, LLH) on the
Mac and the office Windows PC, and from his iPhone 17 over Tailscale. It has a
Projects tab and a "who needs me" view. It grows `stunterm/`. T3 Code, Herdr
and cmux are examples to learn from. He also named "Orca": not researched, and
the product is not identified.

**Experiment rule.** Fable writes specs and orchestrates; other models do the
research, designs and all code. Until 12-18 the workers were free cloud models,
then local Qwen4. On 12-18 the owner changed it: use Antigravity heavily
(Gemini weekly quota resets 2026-12-20 06:14 UTC).

**Owner's answers.** Adopt running sessions if possible. Office-PC sessions run
on the PC and he remote-controls them. Own machines only. Tailscale only.

**Files (all untracked in the worktree).**
- `docs/superpowers/research/R1..R6.md`, `R4a/b/c.md`: raw research by free
  models (T3 Code, Herdr, cmux, Claude, OpenAI, agy/OpenCode/LLH, phone, repo).
- `research-brief.llh.md` (Qwen4 via LLH, the stronger one) and
  `research-brief.md` (Qwen4 via OpenCode). Fable read only the weaker one.
- `docs/superpowers/specs/callsheet-v1.md`: Fable's spec, 482 lines, 28 cards
  in waves W0 to W6. **Not safe to build as written.**
- `docs/superpowers/research/SR1-neon-spec-review.md`: Neon XHigh's review of
  the spec. 12 blockers, 11 major, 1 minor; 10 claims checked on the web.
- `docs/superpowers/research/briefs/`: every brief sent to a worker.
- `tools/research_check.py`, `tests/test_research_check.py`: 8 tests pass. The
  checker fits research files, not briefs or reviews.
- `opencode.json`: local OpenCode-to-Ollama config. Do not commit it.

**What the review found.** Checked by the host against our own files:
- Spec section A8 rejected T3 Code on wrong facts. `R1.md` says T3 is MIT,
  supports Tailscale HTTPS beside its relay, and has Pi as a provider (LLH is
  a Pi shim).
- LLH has no adapter in the spec; OpenCode and Antigravity are deferred.
- The server rejects bodies over 64 KiB; the hook script posts up to 1 MiB.

Reported by Neon, not checked by the host: a paired phone or peer token can
start a shell on either machine; phone approval shows only 200 characters of a
command; the gate tool counts skipped tests as passed; about nine cards do not
list the files they need.

**Owner decision 12-18.** We build our own. T3 Code is not adopted.

**Next step (proposed, owner has not approved it yet).** Fable repairs the
spec from `SR1-neon-spec-review.md` and `research-brief.llh.md`: add adapters
for LLH, OpenCode and Antigravity (T3 uses ACP; `agy acp` exists), remove the
remote shell, fix the gate and the cards' `reads:` lists. Neon reviews the
repaired spec once. Then probes P1, P2, P4 (run P4 from a shell outside cmux),
a design unit, and the build with Carbon, one worktree per card.

**Still open for the owner.** The "Away" switch (phone approves permission
prompts). Whether v1 ships without push. Card W5.5 writes hooks into
`~/.claude/settings.json` and Codex `hooks.json`: needs his approval before
anything runs it. Whether the office PC allows Tailscale and an always-on Node
process. Which product "Orca" is.

**Measured (all $0 beyond subscriptions).**
- Cloud free models: about 2M input and 250k output tokens in 3 hours. One
  OpenCode free model gives about 1M tokens a day. Pinning one model: a wave
  in 5 minutes against 25 or more, but it uses the model up.
- Local Qwen4, same brief task: OpenCode 697 s, LLH 73 s. The first LLH run
  stalled for 20 minutes; cause not proven.
- Antigravity Neon XHigh spec review: 556 s, 263k tokens plus 1.65M cache
  read, about 2% of the Gemini week and 6% of the five-hour window.
- Antigravity Opus 5.5 High: one failed 72k-token turn took 7% of the
  Claude-and-GPT week and 13% of its five-hour window. Use it rarely.
- `agy usage` prints both quota pools. `bin/usages` shows agy as n/a.

**Gotchas.**
- Headless `agy --mode plan`: a piped or compound shell command is denied,
  and the run ends with status SUCCESS and an empty response. Check
  `denied_actions` in the JSON. Tell the model to use its file-read tool and
  single plain commands. Web search works.
- Free cloud models stop on a web-search permission prompt; the worker rotates.
- The vault lookup was done by the host. Do not send vault notes to free
  models.
- Ollama has a new tag `qwen4-64k` (remove with `ollama rm qwen4-64k`).
- Stunterm was started in real mode from the main checkout this session.
- This file is 93 KB, far over the 8 KB rule. Not trimmed here.

## Stunterm issues: board file, handoffs, agent pickup — 2026-12-14

**Branch `feat/stunterm-issues`, working tree, uncommitted.** Plan:
`docs/superpowers/plans/2026-12-14-stunterm-board-file.md`.
- Rules: new `take` event (agent or owner; only Todo -> In progress, else
  "<status> cards cannot be taken; only Todo") and `handoff` (no status
  change; refused on done/cancelled).
- Store: `take` (status check + move + assignee in ONE BEGIN IMMEDIATE;
  refuses a card assigned to someone else, sets it when empty), `handoff`
  (activity kind "handoff"), `last_handoff` (newest handoff, else newest
  review comment, else ""), `next_card` (own In progress card first, else
  free-or-mine Todo by priority then number; never writes), `write_board`
  (atomic `<root>/.stuntman/board.md` + `.gitignore` `*`; OSError ignored).
- CLI: verbs `take`, `handoff`, `next` (`-p`, `--agent`, `--json`; empty =
  "stunt issue: nothing to take in <name>", exit 1) and `setup` (owner only:
  managed `<!-- stunterm:issues:start/end -->` block in CLAUDE.md and
  AGENTS.md, existing line endings kept, running twice changes nothing).
  Board rewritten after every successful add/take/handoff/comment/review/
  block/move/assign/edit/delete. Agents may run next/take/handoff.
- Tests: rules 5, store 19, CLI 19 pass; `npm test` in stunterm/ 61 pass.
  Pre-existing Windows-only failures (symlink fixtures, `WinError 193`)
  unchanged from HEAD.
- Gotcha: `Path.write_text` gained `newline` only in 3.10; board and setup
  use `open(..., newline=...)` to stay Python 3.9-compatible.
- Next: owner review, then commit when authorized.

## Stunterm issue board: Task 1, issue bridge — 2026-12-14

**Branch `feat/stunterm-issues`, working tree, uncommitted.** Plan:
`docs/superpowers/plans/2026-12-14-stunterm-board.md` (slice 4). Task 1 only.
- `bin/stuntman_issues.py`: new `projects` verb (`projects [--json]`; rows
  ordered by name; `--json` prints `[{key, name, root}]`, plain prints one
  `KEY  name  root` line each). Open to agents (not in `OWNER_VERBS`).
- `stunterm/src/main/issues.js` (new, CommonJS, no deps): `class Issues`
  (`list/projects/show/add/move/edit/comment/remove`) + `pythonCommand`
  (`STUNTERM_PYTHON`, else `python` on win32 / `python3`). Runs the real CLI
  via `execFile` (never a shell) with `STUNTERM_ACTOR=owner` and
  `PYTHONIOENCODING=utf-8`; rejects with the last non-empty stderr line.
  Validates id/status/priority/assignee before spawning. Free text goes as
  `--title=V`, `--message=V`, `-dV`, and the add title after `--`. Edit
  assignee uses the `assign` verb (`none` clears).
- Tests: `tests/test_issues_cli.py` +1 (`test_projects`, 8 pass);
  `stunterm/test/issues.test.js` (new, 4 tests: round trip incl. exact
  storage of `'--priority "x"\nمرحبا'` and `-m hi`, validation, missing
  python; `npm test` 53 pass). Both suites green on Windows.
- Pre-existing, unchanged: 86 `WinError 193` suite errors (tests exec
  shebang scripts on Windows) and 2 fails in test_compatibility/test_shifts.
- Next: Task 2, the board view (renderer, board-model, refresh).

## Stunterm issues: rules, store, CLI, shell routing — 2026-12-14

**Branch `feat/stunterm-issues`. Tasks 1–3 committed there; task 4 done in
the working tree. Nothing pushed; `install.sh` not run.** Plan:
`docs/superpowers/plans/2026-12-14-stunterm-issues-cli.md`.
- `bin/stuntman_issue_rules.py`: pure move rules (`apply`, `Card`, `Refused`).
- `bin/stuntman_issues.py`: SQLite store (WAL, one writer), project identity
  (subfolder/worktree/submodule aware), and the `stunt issue` CLI: `actor()`
  (owner only at an interactive prompt unless `STUNTERM_ACTOR=owner`), verbs
  add/list/show/comment/review/block/move/assign/edit/delete, one-line refusals
  (`stunt issue: <why>`, exit 1), usage exit 2, UTF-8 stdout/stderr.
- Task 4: `bin/stunt` routes `issue` before any backend check or power guard;
  new `bin/stunt.cmd` (CRLF) runs `issue` from cmd/PowerShell and refuses any
  other verb (exit 2); `main()` ignores a leading `issue` argument;
  `install.sh` ships `stuntman_issue_rules.py`, `stuntman_issues.py`,
  `stunt.cmd`; README/SPEC/HANDOFF/STATUS updated.
- Fixed in `bin/stunt` (kept LF): the `STUNT_PATH` python snippet now prints
  forward slashes (`replace(os.sep, "/")`) — on Windows `realpath` returns
  backslashes, so `${STUNT_PATH%/*}` never stripped the file name.
- Tests: 3 rules + 13 store + 7 CLI, all pass on Windows (Python 3.13).
- Gotcha: a test helper method named `run` breaks `unittest` on Python 3.11+
  (`TestCase.run` exists and `__call__` delegates to it); the CLI tests use a
  module-level `run()`.
- Gotcha: inside a submodule `git rev-parse --git-common-dir` is
  `<parent>/.git/modules/<name>`; `project_root` uses `--show-toplevel` there.
- Still broken on native Windows (older, not fixed here): `stunt exec` gets past the path bug, then
  `stuntman-floor-run` starts the bash script directly and Python raises `WinError 193`.
  Call the worker CLI directly on Windows, or fix that next.
- Next: slice 2 (app shell, one pane). Task 4 is committed.
- Stunterm window slice 2 task 6 (working tree, uncommitted): "+ New terminal"
  button (folder picker → `terminal.run`), row labels fall back to "program
  address", `stunterm/README.md`; tests in `stunterm/test/newterm.test.js`.

## First real use of `free` — 2026-12-12 (Pencil Garden)
- Three units on free OpenCode models, $0, all passed review. OpenRouter Muse
  Ember was rate limited for real and the worker moved to the next model.
- Gotcha: iCloud had offloaded project files; reads and builds hang until
  `brctl download` fetches them.

## Free worker built — 2026-12-11

**Released as 0.19.0 on 2026-12-12**, together with the 0.18.0 work below.
CI green; Claude Code plugin updated to 0.19.0 on this Mac.
- **Not released:** `shifts` (`bin/shifts`, `skills/shifts`, `tests/test_shifts.py`,
  its `install.sh` lines, dated 2026-12-05) is still uncommitted in the working tree.
- Codex still has 0.18.0+codex installed (local marketplace on this folder).
- `free` is now first in `STUNTMAN_WORKER_ORDER` (`~/.zshrc`, `~/.bash_profile`).
  `STUNTMAN_WORKER=free` too (default for calls that name none).
- 0.19.1, released 2026-12-12: `free` honours `STUNTMAN_MODEL` (it ignored it);
  delegate skill says a named worker or model beats the default. Codex updated
  from this folder (so it also has the unreleased `shifts` files).
- **Next:** the large build test of the `free` worker is on hold (owner, 2026-12-12); owner decides whether to release `shifts`.
- `bin/free-models` (list / exec / resume), `STUNTMAN_WORKER=free` in `bin/stunt`,
  `skills/free`, delegate skill, `install.sh`, README, `tests/test_free.py` (7).
- Live: three parallel tasks landed on three limits (OpenCode Muse Ember, OpenCode
  shared, OpenRouter), all wrote their file, $0; resume worked.
- opencode 2.4.3 on 429: `provider.free-limit` exits at once with `retryAfterMs`;
  a plain `provider.rate-limit` retries with backoff, so the worker kills it at
  attempt 3. Both observed against a fake local server, not a real exhausted limit.
- Limits: OpenCode free models share one daily counter per IP except Muse Ember and
  SubQ Savant; OpenRouter `:free` share 50/day (1000 after $10); Kilo 200/h per IP.
- `PREFER` order in `bin/free-models` is a guess, not benchmarked.
- Next: owner runs `opencode auth login kilo` and `... nvidia`, then one live run on
  each.
- `test_legacy_installer...` timed out once (20 s) under load; passed on rerun.

## Capabilities file against skimmed handoffs — 2026-12-02

**What changed (0.18.0, released inside 0.19.0):** an agent skimmed l-agents' 97 KB `HANDOFF.md` and called Composio and Google Sheets missing when both were built. Opus advised; implemented here.
- `bin/scaffold`: writes a `CAPABILITIES.md` stub (only if missing) and a separate `stuntman:capabilities` block in the instruction file, so projects scaffolded earlier gain the rule on a rerun. HANDOFF rule now says 80 lines and 8 KB.
- `bin/capcheck` (new, stdlib Python): every backticked path in a table row exists (bare names are searched in the project), no row checked over 14 days ago, `HANDOFF.md` at most 8 KB. Silent when there is no `CAPABILITIES.md`. It never touches a Keychain or data folder.
- `hooks/capabilities-inject.sh` (new, SessionStart, capped at 12 KB) and `hooks/handoff-guard.sh` runs capcheck and adds its findings to the one-time stop nudge.
- Skills `handoff` and `scaffold` read, flag and update the file. `install.sh` ships `capcheck`.
- Verified: `python3 -m unittest tests.test_compatibility` (29 pass, 5 new); capcheck clean on `../l-agents` (it caught one wrong path of mine).

## Previous entry (kept: still unreleased work below)

## On battery, refuse workers that run on this Mac — 2026-11-30

**What changed (released as 0.17.0):** Hamza asked for it after a claude worker ran
`ollama/qwen3.8:27b-mlx` on the Mac's GPU for about 19 of 20 minutes on battery.
- `bin/stuntman_power.py` (new), called at the top of `bin/stunt` before the
  floor and guard wrappers, for exec, resume, scout and manual use. Exit 3 is a
  refusal; any other failure lets the worker run.
- Counts as local: free-claude-code refs `ollama/`, `lmstudio/`, `llamacpp/`
  when their base URL is this computer (`~/.fcc/.env`, or a gateway model ID in
  `STUNTMAN_MODEL`); opencode providers with a localhost `baseURL`, or those
  names with no `baseURL`. Remote GPU boxes, codex, agy, muse and Ollama cloud
  models are never refused.
- It checks at the start only: unplugging during a run does not stop it.
- `tests/test_stunt.py`: 9 new tests (the refusals failed before the change), a
  fake `pmset` so the suite gives the same result on battery. All suites pass.
- The delegate skill runs the plugin's own copy, so the Claude 0.14.0 and Codex
  0.16.0 copies got the same block by hand first; updating both plugins to 0.17.0
  replaces it.
- Owner's setup: a DGX route for the claude worker (free-claude-code 6.19.58 and a
  `fcc-dgx` launcher) was built, tested and then removed the same day at his
  request. free-claude-code is back on 1.2.41 (`2b70e26`) with its original
  `~/.fcc/.env`. The proxy is stopped, so the claude worker returns an error until
  `fcc-server` is started; its model is then local Qwen again.
- Gotcha: free-claude-code 6 rewrites `~/.fcc/.env` and drops settings. Back it up.
- Deleted `bin/floor 2`, `bin/floor-hook 2` and `skills/floor/SKILL 2.md`: byte for
  byte the versions in `9c788d3`. The qwen experiment note is still untracked.
- Next: nothing required. A custom free-claude-code provider on localhost is not
  recognised as local by the battery check.

## Model pins: Gemini 4 Neon; Codex gpt-6.2-astra — 2026-11-27

**What changed (docs only, NOT committed):** Hamza asked for the latest Codex
and Gemini models.
- agy: `gemini-3.8-flash-high` → **`gemini-4-neon-high`** in the README
  examples, `skills/delegate/SKILL.md` and the `bin/stunt` comment. His own
  `STUNTMAN_WORKER_ORDER` (`~/.zshrc`, `~/.bash_profile`) changed the same way.
  Checked: `STUNTMAN_WORKER=agy STUNTMAN_MODEL=gemini-4-neon-high bin/stunt exec`
  → `"ok"`. Why Neon: newest Gemini 4 (GA 2026-11-18), top Coding Agent Index
  (59 vs Carbon 55, Hydrogen 52). Hydrogen is Google's named upgrade from 3.8
  Flash if speed matters more.
- codex: README example `gpt-5.6-terra` → `gpt-6.2-astra`. The codex worker has
  no pin and follows `~/.codex/config.toml`, now `gpt-6.2-astra` (xhigh).
  Checked: `STUNTMAN_WORKER=codex bin/stunt exec` → `"ok"`, session model
  `gpt-6.2-astra`.
- Gotcha: GPT-6.2 needs Codex CLI ≥ 0.171.0 (added to catalogs in 0.171.0).
  On 0.161.0 both 6.2 models answered 400 "not supported when using Codex with
  a ChatGPT account" — the message blames the account, but the cause was the
  old CLI. Hamza updated to 0.172.0 and both work.
- Next: nothing required. The plugin cache (`~/.claude/plugins/…/stuntman`)
  still has the old SKILL example until the plugin is updated; the real pin is
  the env var.

## Review fixes + Stuntman TV (0.16.0) — 2026-11-15

**What changed (released as 0.16.0; first numbered 0.14.1, then rebased onto
the 0.15.x dispatch work pushed from Windows):**

- Review: `docs/review-2026-11-15.md` — Fable, Astra and Argon reviewed
  read-only; host verified every claim. Fixes 1-4 + floor expiry done below;
  fixes 5 (Stop hook on deltas) and 6 (housekeeping) not done.
- `bin/stunt` + new `bin/stuntman_guard.py` (agy, 2 feedback rounds): unknown
  backend → exit 2 JSON; guard = `STUNTMAN_TIMEOUT` (default 3600, 0 = off,
  kills the process group; `taskkill /T` on Windows), always one JSON line,
  `~/.stuntman/ledger.jsonl`; `stunt scout` = `codex -s read-only` or
  `agy --mode plan --settings <read allow-list>`, others refuse. Claude/agy
  normalizers no longer crash on empty output. Floor wrap stays outermost.
  New `tests/test_stunt.py` (10, fake CLIs). Delegate skill step 0 uses scout.
- `bin/usages` reads Codex via `codex-window` (all files, `CODEX_HOME`); a
  passed reset shows `?`, never `~0%`; `blocked` shown. worker-meter finds
  `usages` via `$STUNTMAN_USAGES`, plugin cache, PATH, `~/.local/bin`, and
  says "usages not found" (opencode, 1 round).
- `bin/floor`: any non-ended session silent 6 h leaves the board (codex).
- 0.16.0 manifests (worker-meter 0.1.1), manifest-agreement test,
  `.github/workflows/test.yml` (offline suites on macos-latest) (opencode).

**Verified:** Python 24+18+16+10 OK, JS 36+26, worker-meter 8/8. Live with
real CLIs through the repo `bin/stunt`: agy exec ok, agy scout and codex scout
both read `README.md` and answered right with no file changes, `codxe` → exit
2, 3 ledger lines. Not verified: CI on GitHub (needs a push), Windows paths.

**Stuntman TV (designed, not built):** owner wants an always-on retro TV
showing who needs you / who is working across projects, shipped with
stuntman, Mac + Windows. Mock in Garage Studio's "Dubai After Hours" look:
https://claude.ai/artifact/AQFjikhHsatAFRErgZePKD (TV board). Proposed build:
`bin/floor-tv` (Python + Tk, always on top, polls `floor --json` every 3 s —
0.14 s per call), sprites pre-sliced to PNG (Tk has no webp), `/floor tv` /
`/floor tv off`. Vexel-crew-under-windows idea parked (Mac-only, Vexel).
Working Tk preview (throwaway, live floor data) shown on the owner's screen:
`<session scratchpad>/tv_preview.py`. Learned: Tk 9.0.3 on macOS drops the
title bar only via `wm attributes -stylemask ""` (overrideredirect and
MacWindowStyle do not); `-transparent` works for the window but every widget
paints black, so the TV must fill its rectangle (boxy CRT, no floating
antenna/legs); place with `geometry()` before `deiconify()`.
**Owner-approved size after two rounds ("too big", then "no skyline, small
font"):** 280x176, no skyline, SF Mono/Menlo 8 pt bold (7 pt for chips), 4 rows
max (needs-you first, oldest first; at least one working row), 22x24 sprites,
failed-in-last-hour as a coral `✕N` in the header. Drag to move, right-click
closes, starts bottom-right.

**Stuntman TV built (same day):** owner ran `/floor tv on` → spec E
(`<session scratchpad>/spec-E-tv.md`) delegated to agy (Gemini 3.8 Flash):
`bin/floor-tv` (pure `layout()` + Tk `TV` class + `on`/`off` with
`~/.stuntman/floor/tv.pid`, stderr to `tv.log`), dev-time
`bin/make-tv-sprites` (Pillow) → `skills/floor/board/assets/tv-<skin>.gif`
(330x24 strips, 15 frames: jump 0–4, riff 5–10, horns 11–14; GIF because
macOS system Python has Tk 8.5, which cannot read PNG), 13 tests, SKILL
`## TV`, README row, install.sh. Gate green first try; lead removed 3 nits
(unused `re`, bad annotation, duplicate mkdir). Checked on screen with live
data; `on` twice → "already on"; `off` kills it and removes the pid file.
Worker cost: 148k in / 43k out (+2.2M cache read), $0.

**Released:** `f77e3ec` pushed to `main` on 2026-11-15. The Mac was 3
commits behind (0.15.0 `/dispatch`, mod 0.2.0, 0.15.1, all pushed from
Windows on 2026-10-20), so the work was rebased on top and became 0.16.0.
Conflicts in 6 files (manifests, HANDOFF, SPEC, STATUS, install.sh) were
resolved by keeping both sides; 112 Python + 2 JS tests green after merge. GitHub CI
(`test` workflow, macos-latest) passed on its first run.

**Next step (on the Mac):** `/plugin marketplace update stuntman`, update
stuntman to 0.16.0, then `/floor tv on`. Still pending from 2026-10-20:
`/plugin install dispatch-band@stuntman` and the dispatcher check below.
Then check the TV on Windows (`python bin/floor-tv on`).

**Worker cost this session:** agy 378k in / 107k out (3 calls), opencode
170k / 14k (3 calls, free model), codex 294k / 3k for a one-line floor
change (Astra default, xhigh) — pin a cheaper Codex model for small units.
Reviews: Fable 180k, Astra 118k.

**Gotchas:**

- `agy -p --mode plan` headless refuses every shell command. Pass
  `--settings '{"permissions":{"allow":["command(cat)","command(grep)",…]}}'`.
  The auto-mode classifier blocks `--dangerously-skip-permissions` for this.
- `codex exec -o file` saves only the last message. Here that was Astra's
  reply to this repo's Stop hook; the review was in the log.
- The Stop hook fired twice in this no-code session (the `* 2` untracked
  files) and once inside Astra's headless run. Review finding #7.
- Earlier entry below says worker-meter runs `usages` from PATH. It doesn't:
  it runs `~/.local/bin/usages`.
- This folder is iCloud-synced. A git rebase/checkout that rewrites files
  makes iCloud leave `<name> 2` copies (12 after this rebase, all
  byte-identical, deleted after `cmp`). Never commit them. Still on disk and
  older than this session: `bin/floor 2`, `bin/floor-hook 2`,
  `skills/floor/SKILL 2.md` (owner to decide). They also trip the Stop hook.
- Always `git fetch` before release work: the Windows box pushes to `main`.

## Dispatch: one window prompts every project — 2026-10-20

**What changed (0.15.0):**

- `bin/stuntman_dispatch.py`: `floor who | send | wait | spawn`. `send`
  resolves a project (agent id, exact slug, unique prefix), picks its
  interactive session (reachable idle first, never a worker) and calls the
  floor's existing `send_to_session`. `wait` blocks until the agent settles
  after `--since`. `spawn` opens a tmux window (current session, else session
  `stuntman`) running `claude` or `codex` with an optional prompt.
- `skills/dispatch/SKILL.md`: the dispatcher loop and refusal table.
- `plugins/dispatch-band` (mod 0.2.0): a band of pixel crabs (`hooks/crab.ts`:
  colour = project, hat = host, pose = state, drawn with half blocks), a `/crew` pane,
  and `@project` routing via `prompt.submit` → `floor send` → `{ drop }`. It finds
  the floor at `STUNTMAN_FLOOR_BIN`, else the newest plugin cache, else
  `~/.local/bin/floor`, and runs it with `python3`.

**Review fixes (code-reviewer pass):** `--` before targets and a refusal of
spawn prompts starting with `-` (no flag injection into claude/codex); spawn
runs one `shlex.join` command string (safe on tmux < 3.0); `@` routes on exact
names only and skips names that exist as files here; the mod sends by folder
with `--not <own session id>`; two ready sessions in one project are ambiguous;
`wait` needs a `UserPromptSubmit` after `--since` (new `prompt_ts` in the floor
reducer); a refused `@` send refills the prompt box.

**Verified:** 16 Python tests (`tests/test_dispatch.py`), 7 mod tests,
`claude plugin validate`, `tsc` clean. Built on Windows: the 26 pre-existing
shebang/symlink test failures are unchanged.

**Floor fix (0.15.1, from the owner's screenshot):** background subagents
vanished from the floor when the parent's turn ended (`Stop` cleared
`children`), and a subagent's tool calls flipped the parent to running. Now a
subagent's events refresh only the subagent (its permission prompts still mark
the parent `needs_input`); children clear on their own `SubagentStop`, on
`SessionEnd` or `Interrupt`, and drop off after 10 silent minutes. The band
says "1 agent" and labels its own session "this session". 3 new floor tests.

**Owner call (2026-10-20):** the auto-shrunk Vexel looked bad in the terminal
(the painted 192 px sprite has no pixel grid). The band uses crabs instead;
the floor web board keeps the full Vexel art.

**WSL verified:** in Ubuntu WSL with tmux 3.4, `floor send` typed into a real
pane and `floor spawn` opened a window; hostile text stayed literal. A fake
`claude` stood in for the agent.

**Not verified:** a real Claude Code session in tmux, and the band in a real terminal. **Next step (on the Mac):** `/plugin marketplace update
stuntman`, update stuntman, `/plugin install dispatch-band@stuntman`, start a
dispatcher in tmux, then `@<project> hello` and `/stuntman:dispatch`.

## usages fix: Codex plan with no weekly window — 2026-10-08

**What changed (pushed as `dddc52b`):** `bin/usages` crashed on a Codex plan
(prolite) whose snapshot has no weekly window (`weekly_pct` is `None`). It now
prints `wk n/a`. New test in `tests/test_compatibility.py`. The live board shows
the row correctly.

**worker-meter mod:** moved from the session-only dev folder into
`plugins/worker-meter` and listed in `marketplace.json`. `claude plugin validate`
passes and its 6 tests pass. Not yet installed on the owner's machine.

**Next step:** `/plugin marketplace update stuntman`, then
`/plugin install worker-meter@stuntman`, restart, and check the quota row shows
above the prompt. It runs `usages` from PATH. Four untracked duplicates (`bin/floor 2`,
`bin/floor-hook 2`, `skills/floor/SKILL 2.md`, the qwen experiment note) are
still not committed.

## Delegate skill: token discipline + agy default — 2026-10-08

**What changed (released in 0.14.0):**

- `skills/delegate/SKILL.md`: new optional step 0 SCOUT (read-only worker does
  the reading or web research, replies in at most 30 lines with `path:line` or
  URL evidence); a one-line quota probe before large delegations; "wait, don't
  poll"; review is now gate first, then the diff, not whole files; specs carry
  a 3-attempt loop cap and a 10-line reply cap. These are fixes 1-3 from the
  2026-09-17 economics entry below. `bin/stunt` is unchanged.
- New `STUNTMAN_WORKER_ORDER`: a list of workers, most preferred first, each
  with an optional `=model`. The skill sends one unit to the first worker that
  answers, parallel units to different workers, scouts to a free or flat-rate
  worker, and a twice-failed unit to the next worker before the host takes
  over. Read by the skill only; `bin/stunt` still runs one backend per call.
- Owner's machine only: `~/.zshrc` and `~/.bash_profile` now set
  `STUNTMAN_WORKER_ORDER="agy=gemini-3.8-flash-high opencode=opencode/big-pickle codex"`
  and `STUNTMAN_WORKER=agy` (was `STUNTMAN_WORKER=codex`). The owner wants no
  single default: agy, codex and free opencode models used a lot, Claude least.
  New shells pick it up.

**Verified:** 36 offline tests pass. One scout through
`STUNTMAN_WORKER=agy STUNTMAN_MODEL=gemini-3.8-flash-high bin/stunt exec`
returned the right answer in 19 s (30,042 in / 997 out, no file changes).
A one-word probe through `bin/stunt` succeeded on all three listed workers:
opencode `opencode/big-pickle` 5 s, codex default 8 s, agy
`gemini-3.8-flash-high` 10 s. Not verified: that a lead follows the spread
rules on a real task, the lead-side saving, and the scout brief on codex /
opencode / muse.

**Why:** floor log 2026-10-06 07:02 to 10-08 00:28 shows 45 worker starts:
23 opencode, 19 codex, 3 agy. The owner pays for Antigravity and wants it used
first. The default sent everything unnamed to Codex.

**Next step:** run one real task through the new flow (scout, spec, worker,
gate) and record lead and worker tokens, to see whether the skill text changes
behaviour.

**Gotchas:**

- agy with no model pin uses its own default, `Gemini 3.7 Flash (High)`
  (`~/.gemini/antigravity-cli/settings.json`). Pin `STUNTMAN_MODEL` per call
  for anything harder.
- agy's Claude models ran out of quota on 2026-10-05 while Gemini kept working.
  Probe first.
- Read-only is an instruction, not a sandbox. `agy --mode plan` and
  `codex -s read-only` exist but `stunt` does not use them yet.
- Release state: 0.14.0 pushed as `7082940`. On the Mac the Claude Code plugin
  went 0.13.0 -> 0.14.0 and the Codex plugin to `0.14.0+codex.20261008004655`;
  open sessions need a restart, and other machines still need a plugin update.
  The vault page `wiki/projects/stuntman.md` was refreshed the same day.
- Not in 0.14.0, still in the working tree: an uncommitted 2026-09-17 edit to
  `STRATEGY.md`, and four untracked files (`bin/floor 2`, `bin/floor-hook 2`,
  `skills/floor/SKILL 2.md`, `experiments/harness/2026-09-16-qwen-medium.md`).
  The Stop hook counts the untracked files as code changes, so it reports
  "HANDOFF.md / STATUS.md were not updated" even on a freshly released tree.

## Scaffold: reply style + bounded docs — 2026-10-07

**What changed (released in 0.14.0):**

- `bin/scaffold` appends a write-once `<!-- stuntman:style:start … end -->`
  block to every selected instruction file: answer first, five short sentences
  or fewer, plain words, one next step, one question at most. Rerunning scaffold
  in an already-scaffolded project adds it. An edited or emptied block is kept.
- New contract and stubs say `HANDOFF.md` / `STATUS.md` are rewritten, not
  appended (80 / 120 lines), with older entries in `docs/handoff-archive.md`.
- New `SPEC.md` stub sections: Commands, Boundaries (always / ask first /
  never), Success criteria. New `HANDOFF.md` stub section: Verified. Structure
  borrowed from `spec-driven-development` and `context-engineering` in
  addyosmani/agent-skills. Not adopted: ADR files and a separate plan / task
  folder — they add docs, and the measured problem was too much text.
- 4 new tests in `tests/test_compatibility.py`; 36 offline tests pass.
- Docs updated: `skills/scaffold/SKILL.md`, `README.md`,
  `docs/how-it-works.md`, `docs/codex.md`, `SPEC.md`.

**Why:** measured 15 scaffolded projects. Seven have a `HANDOFF.md` over 2,000
lines and a `STATUS.md` over 1,900, and the contract makes every session read
both. Nothing told sessions to replace instead of append. Astra (Codex) gave an
independent review and reached the same fix.

**Next step:** decide whether to migrate existing projects. The new contract
text reaches new projects only, because an existing contract block is never
rewritten (open decision in `SPEC.md`). This file itself is 900+ lines and
needs the same trim.

**Gotchas:**

- Released as 0.14.0. An installed plugin keeps its old copy until it is
  updated and the session is restarted. To use it sooner, run
  `bin/scaffold <project>` from this checkout.
- The owner's global `~/.claude/CLAUDE.md` still says "If uncertain, ask" and
  "present multiple interpretations". It pulls against the "ask one question"
  rule in the style block.

## Delegation economics — lead and worker both ran out — 2026-09-17

Diagnostic session. No code changed; this entry is the finding.

Codex hit 100% of its weekly window and drained its credit balance to 0 at
23:47 UTC (03:47 local) mid-flight on the Adversaria iOS build. Measured from
`~/.codex/sessions/2026/09/16/`:

| | model calls | input tokens | output tokens | avg input/call |
| --- | --- | --- | --- | --- |
| Codex lead A `01a0aac7` | 384 | 47,159,514 | 210,269 | 132,059 |
| Codex lead B `01a0abc6` | 187 | 20,545,267 | 117,117 | 115,289 |
| Workers (Opus/Gemini/Swift-Qwen) | — | 92,147,338 | 480,842 | — |
| **Day total** | | **159,852,119** | **808,228** | **198:1** |

**Two Codex leads were running at once.** Both `originator: codex-tui`, same
cwd, CLI 0.154.0 — two terminals opened by hand, not spawned by Stuntman. A
spawned worker reports a different originator. Neither session could see the
other, and both drew on the same balance: it fell 142.14 -> 0.00 in four
minutes because two spenders were each watching only their own half.

### What actually costs the tokens

Not spec writing, and not delegation. Classified by tool call, lead session A:

| Lead activity | calls | |
| --- | --- | --- |
| Spawn / drive workers | 117 | of which **57 were empty `write_stdin` polls** |
| Read source + logs to verify | 76 | |
| Build / test / simulator | 45 | |
| Write spec | 1 | |

The cost is `turns x context`, and nothing else. 384 calls x 132k average
context = 47.2M. The lead *emitted* 210k tokens all day; it paid 47M to
re-read its own transcript once per turn. The 57 empty polls — literally
"are you done yet?" — each resent ~132k of context for zero information:
about 7.5M tokens, 16% of the session.

**This applies to workers identically.** `opus-app-fix2` spent 36,874,013
cache-read input against 58,701 output across 84 turns. Delegation moves the
writing, not the arithmetic. Opus reported $59.86 list-price-equivalent across
four calls (`opus-app` $10.10, `opus-app-fix1` $24.72 on a run that was
aborted, `opus-app-fix2` $24.86, `opus-architecture` $0.20). Local Swift-Qwen
and Gemini reported $0.

`worker-accounting.json` in the run directory says $35.01 and is **stale** —
written 03:44, before `opus-app-fix2` finished at 04:12. Regenerate it.

Screenshots are a red herring. They are 79% of the rollout file by bytes and
~0.03% of the bill: measured token deltas put a 3.11 MB base64 PNG at +2,856
tokens, and all seven images together at roughly 14k of 47.2M. Base64 length
is not token cost. Do not optimise here.

### Contrast that proves the architecture

Same system, one day earlier: `experiments/harness/2026-09-16-qwen-medium.md`.
Local Qwen built Orbit Lab in 16m 34s for 19,852 output tokens at $0, and the
lead barely spent anything. The difference is a **deterministic gate returning
a verdict** instead of a lead reading evidence. Adversaria had no gate for UI
correctness, so the lead read everything — and Opus self-tested in a loop for
84 turns.

### Fixes, in payoff order

1. **Block on workers; never poll.** Wait on the PID, read the result once.
   57 turns -> 1. Recovers ~16% of lead spend immediately.
2. **Gate, then look.** Gate emits pass/fail plus numbers; the lead opens
   artifacts only on failure. `review-ui.mjs` already does this for Retina.
3. **Cap worker turns and context.** A worker that self-tests 84 times costs
   what a lead costs. Bound the iteration count and make the gate external.
4. **One lead per quota.** Two leads cannot see each other's spend.

### Corrections to earlier notes

- Opus `correction2` (PID 19715) was **not** cut off. It completed at 04:12
  local — `terminal_reason: completed`, `subtype: success`, 84 turns — 25
  minutes *after* the lead died. `swift-speech-fix2` also completed. Workers
  are independent processes and outlive the host; that is working as designed.
- What is missing is **host verification**, not worker output. Nothing the
  workers produced after 03:47 has been independently checked.

## Adversaria iOS delegation — 2026-09-17 (stalled at the quota wall)

**Status as of 03:47 local:** the Codex lead is out of quota, both remaining
workers completed on their own, and nothing they produced is host-verified.
See the delegation-economics entry above. Resume by verifying worker output,
not by re-running workers.

The user authorized a real iOS build using downloaded Swift-Qwen/OpenCode,
Opus, GPT-5.6 and Gemini, and clarified **no LLM anywhere in app functionality,
local or cloud**. Development models stay on this Mac. New project:
`../adversaria-ios/`; its SPEC, shared API contract, HANDOFF and STATUS own
current implementation state. Desktop `../meeting-note-taker` is read-only.
This supersedes the earlier proposed mobile inference/WhisperKit direction.

Swift-Qwen Q4_K_M (18 GB) is downloaded, SHA256-verified, and installed as
local Ollama `swift-qwen27-64k`. OpenCode implementation started 21:36 UTC.
GPT-5.6 Sol owns core/tests,
Opus owns SwiftUI/project/UI tests, and Gemini via `stunt`'s Antigravity backend
owns audio. Direct Gemini CLI returned UNSUPPORTED_CLIENT; Antigravity works.
The user accepted Xcode 27 setup; command tools now work, XcodeGen is installed,
and the iOS 27 simulator runtime is installed. Core tests (15), hosted app tests
(11), and the unsigned build pass; first broad UI runs exposed defects and
are being corrected. Host visual review also caught covered navigation headings.
Worker evidence lives
at `~/.stuntman/adversaria-ios-build/`. Next: review/build/test and let
Swift-Qwen implement its bounded service after download. No new generic harness
engine, plugin release, commit, signing, or publishing has been performed.

**Update — both workers finished after the lead died.** `opus-app-fix2`
completed 04:12 local (`terminal_reason: completed`, 84 turns, $24.86 list
equivalent) reporting `xcodegen generate`, `build` and `build-for-testing` at
exit 0 and hosted tests 19/20 — the one failure is
`SpeechInputValidationTests`, GPT-5.6's lane, not Opus's. Before/after heading
screenshots are in `opus-round2-evidence/`. `swift-speech-fix2` also completed.
All of that is **worker self-report and has not been independently verified by
a host.** Treat it as unreviewed until someone re-runs the build and tests.

## Codex harness trial — 2026-09-16 (complete)

The user asked to try the harness from Codex and recalled Qwen 27B / Swift.
There is still no shipped `harness` skill; this runs the existing delegate
workflow with the saved Orbit Lab spec and deterministic gate. Installed local
worker: `ollama/qwen27-64k` through OpenCode 1.18.3, with model option
`reasoningEffort: medium`. Swift-Qwen is not installed.

- Fresh run: `~/.stuntman/harness-test/orbit-lab-qwen-medium-20260916T151555Z/`.
- OpenCode session: `ses_f5535b8b1ffeufLP2P5ZrfNICM`.
- First pass: 16m 34s, 19,852 output tokens; unchanged saved gate passed.
  Host review caught a Retina/DPR coordinate bug that gate did not cover.
- One same-session worker correction: 2m 10s, 1,992 output tokens. Qwen fixed
  center coordinates in `toScreen()` and `drawSun()`; no lead implementation
  edits. Host independently passed the saved gate plus 14 UI checks across
  DPR 1/2, viewed the screenshot, and matched the verified file's final hash.
- Total worker calls: 18m 44s; 62,792 input + 21,844 output + 440,620 cache-read
  tokens; $0 reported local inference. Codex host usage was not measured.
- `run-metadata.json` is `verified_pass`; both worker calls have exited.
  The final app is `orbit-lab.html`; screenshot `final.png`. Previous artifacts
  are preserved. Full report: `experiments/harness/2026-09-16-qwen-medium.md`.
- This does not demonstrate a medium-effort speedup. The resolved config
  requests medium and pins main/small models to local Ollama, but effective
  runtime effort was not instrumented. The old run's effort was not recorded;
  this prompt explicitly included gate execution and the run compacted context.
- Next: choose/install a compatible local Swift-Qwen quantization and repeat
  with the same prompt plus both gates in a fresh directory. The variant
  survey and reusable harness engine remain pending. Preserve `review-ui.mjs`
  as the Retina regression check; current gates use this Mac's Film Crew
  Playwright module and cached Chromium. No plugin release or model download
  was performed, and no commit was made.

## Current handoff — 2026-09-15

Small documentation-only session. No code, no commit.

### What changed

- **`skills/scaffold/SKILL.md` step 3:** when a project has no `README.md`
  (a brand-new project), the scaffolding agent now infers what is being built
  from the code/structure/notes and drafts a README (purpose, how to run,
  stack best-practice conventions), flagging guesses — instead of only saying
  the file is missing. Considered and rejected: an unconditional "update the
  wiki every iteration" line in the CLAUDE.md contract (the Stop hook already
  nudges on >7-day vault drift; per-iteration would nag at real cost).
- Reviewed scaffold end to end for the user (`bin/scaffold`,
  `bin/stuntman_roster.py`, the skill) and gave a ranked improvement list;
  nothing from it is implemented yet.

### Direction stated by the user (2026-09-15, ladder wording not yet confirmed)

Stuntman should be the end-all skill, for other users too. Tier ladder:
Tier 0 leads Fable (Claude Code) + Astra (Codex) only plan/spec/debate/spawn/
review; Tier 1 free workers (opencode free models, gemini CLI, agy, muse,
non-Astra codex) do all implementation first; Tier 2 paid second-best (Opus/
Sonnet sub-agents, GPT Sol/Terra/Luna) only after bounded, gated Tier-1
failure with a recorded reason; leads implement only after Tier 2 fails.
Vault should be the #1 knowledge layer (plugin-native, configurable path,
graph query as `/delegate` step 0). He plans a live end-to-end demo video.
The ladder was confirmed 2026-09-16.

**New skill idea `/harness` (2026-09-16):** leads spec, a local 27B
(`qwen3.8:27b-mlx`, Ollama: tools + thinking, 262k ctx; 128 GB RAM; ollama,
mlx_lm, LM Studio installed) builds end to end with zero user decisions;
"invent something" mode where the leads generate the idea. Recommended shape:
a *profile* of the tiered `/delegate` engine (Tier 1 pinned local, Tier 2
off, full autonomy), not a separate engine. Prior art to reuse: film-crew's
`worker-qwen-local`, Ollama route, `tools/render-check.mjs`, `orchestrator/
run.mjs`. Vault lessons: local models oscillate on subjective feedback and
converge on mechanical error feedback; one-shot truncates (agentic writes
required); Ollama tool calls may be narrated, not executed
(`references/claude-code-local.md`); opencode's Ollama path was broken in
June and opencode has no local provider configured now. First experiment:
verify real tool execution through the chosen route before writing skill code.

### Harness test — 2026-09-16 (local 27B, end to end, ~45 min)

- **Route (zero new backend code):** `bin/stunt exec` / `resume` → opencode →
  project-local `opencode.json` (provider `ollama`, npm
  `@ai-sdk/openai-compatible`, baseURL `http://127.0.0.1:11434/v1`) → Ollama
  tag `qwen27-64k` (Modelfile `FROM qwen3.8:27b-mlx`, `num_ctx 65536`; Ollama's
  default context is too small for an agent's system prompt). Direct API smoke:
  real structured `tool_calls`, not narrated; 10 s cold incl. load; ~51 tok/s.
- **Spec:** "Orbit Lab" — single-file solar system (Kepler orbits, log-radial
  view, time warp, planet panels) + Hohmann mission planner. Build 12m21s,
  540 lines, 14.2k output tokens, $0. Worker showed on the floor (room `orbit-lab`).
- **Gate** (`gate.mjs`, film-crew style headless render + hard numbers): ids,
  canvas painted, zero errors, Δv 5.596 km/s / 258.9 d / phase 44.3° within
  tolerance, Plan button + Space interaction, and an accent-pixel check that the
  transfer arc is painted. Round 1 passed the initial gate first try.
- **Loop:** lead review found 3 spec deviations → one feedback round via
  `stunt resume` (same session, 6.5 min, 7.5k tokens): fixed 2, and
  **deflected** on the third ("already correct, no change needed"). The
  arc-pixel check proved the ellipse was never painted: unit bug (`at` already
  in km, multiplied by `AU_KM` again → path drawn off-canvas). Lead applied the
  one-line fix (recorded escalation); final gate passes.
- **Lessons (bake-off confirmed):** a weak worker's self-verification claim is
  not evidence — the gate must *measure* what the spec promises (pixels, not
  "code looks right"); a spec that supplies formulas removes physics errors, so
  the residual bug class is units/plumbing; one bounded feedback round is
  worth it, a second on a deflection is not — escalate.
- Artifacts: `~/.stuntman/harness-test/orbit-lab/` (html, SPEC, gate.mjs,
  opencode.json, Modelfile, screenshots, stunt JSON). opencode asked for a
  `/tmp/*` external-directory permission during the run (auto-rejected,
  harmless). Ollama now carries the extra tag `qwen27-64k` (shares blobs).
- **Implication for `/harness`:** the route is solved; what is missing is
  exactly the engine — gate runner, bounded retries, escalation record.

### Qwen3.8-Flash-Next research — 2026-09-16 (candidate main harness worker)

- Model: 125B MoE, 6B active, + 51B n-gram table; 262k ctx (1M YaRN); MTP head;
  arch `qwen4_exp` (Qwen 4 preview), released 2026-08-28. Official agentic
  numbers vs the 27B: DeepSWE 58.7 vs 42.2, Toolathlon 73.5 vs 67.1, SWE-bench
  Pro 62.5 vs 61.7, LiveCodeBench ~tied. Sampling temp 1.0 / top_p 0.95 /
  top_k 20; thinking on by default, `reasoning_effort` low|medium|xhigh
  (use medium for agent work; xhigh burns tokens).
- Size on this Mac (M5 Max, 128 GB, 752 GB free, Ollama 0.34.0 ≥ 0.33.1 MLX
  runner): Ollama MLX tag `qwen3.8-flash-next:125b-mlx` = 105 GB; GGUF q4_K_M
  120 GB; MTPLX packs 106/115 GB (n-gram table streamed from SSD → ~80 GB RAM).
  KV ≈ 25 KB/token (262k ≈ 6.5 GB). 128 GB is borderline: nothing else can be
  loaded beside it; cap worker context at 64–128k.
- Reported speed on M5 Max 128 GB: llama.cpp GGUF 30.7 tok/s @4k, 10.9 @262k;
  oMLX 0.7.0-dev2 58–67; MTPLX 2.11 68 @16k, 61 @100k, 44 @206k, ~76–84 with
  MTP spec decoding; mlx-serve dyn Q4-Q8 52 tok/s + 1200 tok/s prefill.
  A6B prefill ≈ 2.5× the 27B's on Macs (matters most for agent loops).
- Agentic reliability is mixed: one M5 Max 128 GB user had llama-server
  segfault on tool calls (GGUF UD-IQ4_XS) and went back to the 27B; others
  run it as their pi/OpenCode/Xcode agent ("3× faster completing apps",
  "best model for 128 GB"). MLX routes (Ollama MLX tag, MTPLX, oMLX) have
  the better reports; avoid llama.cpp GGUF for agentic use on this Mac.
  Day-0 runtime churn; some say the 27B at Q8 still does better on their tasks.
- Plan: pull the Ollama MLX tag, rerun the Orbit Lab spec + gate unchanged,
  compare against the 27B run (12m21s, 1 deflection). If Ollama MLX tool
  calls misbehave or it is slow, `brew install youssofal/mtplx/mtplx` and
  point opencode at `http://127.0.0.1:8000` (OpenAI + Anthropic APIs;
  `mtplx connect opencode` prints the config). Not started; user to approve
  the 105 GB download.

### Worker A/B plan + first real harness project (2026-09-16)

- The 27B test likely ran at Qwen's default `reasoning_effort: xhigh`
  (14.2k output tokens for 540 lines). A/B on the unchanged Orbit Lab spec +
  gate, cheapest first: (1) base 27B MLX with `reasoning_effort: medium`
  (no download); (2) `ukisai/Swift-Qwen3.8-27b` — adapter fine-tune, 58%
  fewer thinking tokens, <1% loss, LiveCodeBench up, ~1.95× faster; GGUF/BF16
  only (convert with `mlx_lm` or run on Ollama's llama.cpp engine); license
  "Swift Open License v1.0" (free under $1M revenue); (3) Flash-Next MLX.
  Record tok/s, build time, gate rounds, escalations.
- User idea: **Adversaria mobile app** as the first real `/harness` project.
  Adversaria is a desktop app today; no mobile plan in its docs. Toolchains on
  this Mac: Xcode 27.0, Node 26.5, Expo 57. Lean SwiftUI + on-device WhisperKit
  (strict compiler gate; matches the on-device/local-first principle); build
  the engine first, then milestones each with `xcodebuild` + XCTest +
  simulator-screenshot gates. Not decided; awaiting the user.

### Findings this session (verified on this Mac)

- **Windows floor:** this checkout still had the unconditional `import fcntl`
  (hook dies at import, `floor-hook` swallows it, nothing is logged — which is
  why sub-agents never appeared on the Windows box). **Already fixed upstream**
  by the 09-14 Windows session in v0.13.1 (`msvcrt` lock, `process_identity`
  returns `None` on Windows, rotation failure tolerated, board says view-only);
  today's work was rebased onto it. The Windows box needs `/plugin` to pick up
  the new version and a session restart so hooks load from the new cache.
- **Spawn visibility:** event log has `SubagentStart: 3` vs `SubagentStop: 78`
  — sub-agents mostly appear on finish, not spawn. Cause unknown; check
  before filming.
- **Installed but unwired CLIs:** `gemini` (free tier; `-p`, `-o json`,
  `--approval-mode yolo`, `-r`, `--include-directories`) and `cursor-agent`
  (`-p`, `--output-format`, `--resume`, `--model`, `-f`). Both fit the agy
  pattern in `bin/stunt`.
- **opencode free roster now (6):** muse-spark-1.3/1.2-contributor-free,
  mimo-v2.5-free, nemotron-3-ultra-free, nemotron-3.5-lightning-free,
  ling-3.0-flash-fin-free; plus 4 deepseek (paid). No xai/moonshot/zai keys.
- macOS has no `timeout` binary — shell discovery must not rely on it
  (`stuntman_roster.py` uses Python timeouts, so it is unaffected).
- Vault has no branding-guidelines note; "build X in my branding" from a new
  folder would not resolve until `wiki/concepts/laghari-labs-brand.md` exists
  and the graph is rebuilt.

### Next step (for 2026-09-17 — harness day)

Committed and pushed at the end of 2026-09-16 as **v0.13.2** (both manifests
bumped so the scaffold skill change reaches installs; rebased onto the 09-14
v0.13.1 Windows-session release): scaffold SKILL.md README bootstrap, these
docs, and `experiments/harness/orbit-lab/` (spec, gate, local opencode
provider config, 64k Modelfile, final build + screenshot). Run `/plugin` on
each machine to update.

1. **Survey Hugging Face variants of the candidate workers** (user request):
   people have fine-tuned and re-quantized these, and a variant may be better
   for a specific task. Look for, per base model, and record name / what it
   changes / formats (MLX, GGUF, safetensors) / size / license / reports:
   - Qwen3.8-27B: reasoning-efficient tunes (`ukisai/Swift-Qwen3.8-27b`,
     BottleCap `ThinkingCap-Qwen3.6-27B` lineage), coder/agentic tunes,
     abliterated builds, MLX conversions incl. dynamic/mixed quants
     (`ddalcu/Qwen3.8-27B-MLX-Serve-4bit`, oQ builds), NVFP4/Q8.
   - Qwen3.8-Flash-Next: `mlx-community/*-4bit` and `*-oQ8e-mtp`,
     `Vontra/*-MLX-{4bit,8bit-MTP,oQ4,oQ4-MTP}`, `pipenetwork/*-MLX-mixed-4_8bit`,
     `Youssofal/*-MTPLX-{Optimized,Bare}-Speed`, unsloth UD GGUFs, AtomicChat
     GGUFs (n-gram table in its own shard), abliterated builds.
   - Alternative free workers worth a row: Gemma 4 31B, GLM 5.3 Flash,
     DeepSeek V4 Flash, Muse Glimmer 30B (already in Ollama here).
   Output: a table in `experiments/harness/WORKERS.md` and a shortlist to A/B.
2. Worker A/B on the unchanged Orbit Lab spec + gate (see the A/B plan
   above): base 27B at `reasoning_effort: medium` → Swift-Qwen → Flash-Next
   (105 GB pull needs the user's OK). Record tok/s, build time, gate rounds,
   escalations.
3. Run more tasks through the harness loop (user wants several), then build
   the `/harness` engine from what repeats: gate runner, bounded retries,
   escalation record, milestone loop. `experiments/harness/orbit-lab/gate.mjs`
   is the gate template (physics checks are task-specific; render/ids/
   errors/interaction/pixel checks are reusable).
4. Then Adversaria mobile milestones (SwiftUI lean; see above).

Still open from earlier: spawn-visibility check on the Mac (3 starts vs 78
stops); `gemini` as a sixth backend; tiered delegation in `/delegate`; fold
`/vault` into the plugin; Stop-hook detector fix (snapshot porcelain at
`SessionStart`, diff at `Stop`). Offer `/vault` capture of today's harness
lessons.

### Gotchas

- The three untracked ` 2` duplicate files still trip the hook on every
  stop in a clean session. Preserve them; do not fabricate HANDOFF/STATUS
  entries to silence it.
- Claude Code sub-agents spend the Claude subscription — they are Tier 2,
  not free workers. Consumer subs (SuperGrok, Kimi app) generally do not
  grant CLI/API tokens; only vendor CLIs that honor a sub are "free at the
  margin" (codex, agy, muse, gemini).

## Previous handoff — 2026-09-14

**Latest: v0.13.1 plugin release (Windows session).** The Dubai Floor pushed
earlier today never reached installed copies: `/plugin` reported "already at the
latest version (0.13.0)" because it compares the manifest version, and no bump was
made. Worse, today's `main` could not run on Windows: `bin/stuntman_floor.py`
imported `fcntl` unconditionally. The Windows fix existed only as `202a62e` on
`fix/windows-floor-support` (and as a hand-patched plugin cache on the Windows
box), so a bare version bump would have overwritten that cache, the board would
not start, and `floor-hook` (which swallows exceptions) would silently stop
recording every session.

What changed: cherry-picked `202a62e` onto `main`; `bin/stuntman_roster.py`
`apply_block` now keeps the line endings of the file on append and of the replaced
block on refresh (CRLF checkouts previously got bare-LF blocks spliced in and were
rewritten on every scaffold run; two platform-independent tests added); bumped
`.claude-plugin/plugin.json` to `0.13.1` and `.codex-plugin/plugin.json` to
`0.13.1+codex.20260914105507`.

Validation on Windows: 29 passed, 2 skipped. The 21 remaining failures are test
harness only: 18 `WinError 193` (tests exec shebang scripts such as `bin/scaffold`
directly) and 3 `WinError 1314` (symlink fixtures need a privilege). Before this
change the suite could not collect `tests/test_floor.py` on Windows at all. Not
re-run on macOS/Linux this session; the roster change is a no-op for LF files.

Next step: run `/plugin` on each machine to pick up 0.13.1 and restart sessions
so hooks load from the new cache. Optional: make the Windows-failing tests invoke
scripts through `sys.executable`/`bash`, and skip symlink fixtures without the
privilege. Gotcha: **every change meant for installs needs a version bump in both
manifests**; source/site-only deliveries leave installs on the old cache.

**Latest Floor follow-up:** removed Demo World and its simulated agents, drawer
actions, pose overrides, and demo URL behavior. The Dubai skyline and expressive
live animations remain. Header status buttons hide/restore Working (running and
thinking), Needs you, Done, Failed, Idle, Silent, Left, and Other. Show all resets
both status and project selections. The counter, bays, manifest, and attention
sidebar reflect visible agents; audio still observes the full live snapshot.
Filters survive status transitions and temporarily missing projects. An old
`?demo=1` link now opens the live board. README/site keep the earlier staged
screenshot with an accurate caption; no private live screenshot was published.

The user approved the Floor and authorized committing and pushing it, adding a
real screenshot to the repository and existing website, and completing the queued
Stuntman runtime review. This delivery uses `main` and the existing GitHub Pages
source `docs/`; it does not reinstall the plugin or create a separate hosted site.

**Delivery verified:** commit `1025c181ab63e6ab75ef41b5d71d5c6353c42a08`
is on `origin/main`. GitHub Pages reports that revision built successfully;
the public Floor section is present and its JPEG returns HTTP 200 with bytes
identical to the repository asset.

The delegation-policy documentation was subsequently committed and pushed as
`16f32f1`; its remote SHA was verified. README embeds the tracked screenshot,
and the live website's JPEG still matches the repository asset byte-for-byte.

### What changed

- **Latest direction:** the user reaffirmed that Fable and Astra should plan,
  write specifications, and review, with implementation delegated by default and
  lead-model implementation reserved for exceptionally hard work. The recommended
  next step is runtime worker selection, bounded retries, approved fallbacks, and
  recorded escalation reasons. This discussion changed documentation only;
  automatic routing/enforcement is not implemented and OmniRoute is not installed.
- **Approved Floor:** detailed Dubai skyscraper panorama and project rooftop bays,
  one supplied Laghari Labs lightning logo, **lagharilabs.com**, and project/status
  controls in the header. Keep this composition; the tall project-building
  experiment was rejected. Five exact expressive Vexel atlases are retained.
- Working agents riff on guitar; thinking/needs-input agents headbang with rock
  horns; failures rage; completion starts with a guitar jump, then victory, then
  idle. No continuous running. The latest follow-up removed demo pose previews.
- Audio remains opt-in with five voices and separate done/help/failure cues.
  Initial/reconnect snapshots are silent. Pause/reduced-motion, stable keyed DOM,
  focus/drafts, transcript cancellation, and guarded tmux prompting are retained.
- **Screenshot:** `docs/assets/floor-demo.jpg` is an earlier Safari capture of the
  now-retired demo, linked from README and the Floor showcase on the site.
  It contains simulated projects only. The user plans to supply a video later.
- **Scaffold:** `bin/stuntman_roster.py` adds a managed inventory block to selected
  `CLAUDE.md` / `AGENTS.md`. Fable and GPT/Astra are preferred spec writers/reviewers;
  other models execute. CLI presence and bounded catalogs are snapshots, not
  authentication/price guarantees. Reruns replace only their own valid block,
  preserve user text byte-for-byte, and skip malformed markers with a warning.
  The legacy installer includes the new helper. No model inference in discovery.
- **Wiki:** corrected generated and skill instructions: Graphify 0.5.0's
  `graphify update` rebuilds code, not Markdown semantics. Agents maintain notes;
  `/wiki` rebuilds their graph; the Stop hook only nudges. The post-delivery hook
  then requested a personal-vault sync: its Stuntman page, index, hot cache, log,
  and existing graph-refresh lesson were updated. The vault's own Markdown-aware
  helper refreshed graph JSON, HTML, and canvas. Restart the graph MCP/new session
  after a rebuild; the current connection was not claimed to reload automatically.
- **Runtime review:** `docs/runtime-review.md` records verified direct OpenCode
  delegation, the Windows/WSL support boundary, and cited research distinguishing
  OmniRoute from OmniRouter. Native Windows is not supported end to end; WSL is
  unverified. No router or account configuration was installed or changed.

### Review and verification

The Floor implementation was delegated to Antigravity `gemini-3.8-flash-high` and
Muse in the earlier visual pass, with host fixes after review. This runtime pass
used `opencode/muse-spark-1.3-contributor-free` for scaffold and site/wiki changes.
Host review corrected overbroad cache parsing and trailing-newline preservation
through same-session feedback. The source scaffold was also exercised against
real installed catalogs in a disposable project for both hosts.

The live-filter follow-up was also implemented by
`opencode/muse-spark-1.3-contributor-free`, session
`ses_f62020361ffek4gLbNcD30ezik`. One review round fixed project selection across
empty snapshots, avoided repeated unchanged live-region announcements, and
clarified captions. Host verification passed 36 world + 26 audio + 46 Python
checks (108 total), plus JavaScript syntax and whitespace checks. Safari verified
Done/Working hide and restore, combined filters, empty-result guidance, project
selection and Show all reset, and real agents at the former demo URL. No prompts
were sent during these UI checks. Artifacts: `/tmp/stuntman-floor-filters-20260914/`.

- Earlier delivery: 46 Python tests and 48 JavaScript checks (22 world + 26 audio) passed.
- Shell syntax, whitespace, asset HTTP/MIME/body checks, and screenshot dimensions
  checked; the approved demo was inspected in Safari. No real prompts were sent
  from the Floor during verification. Site rendering and public deployment passed.
- Worker accounting is saved in `/tmp/stuntman-review-20260914/`; OpenCode reports
  usage and zero cost for the selected free route. Host usage is separate.

### Next step

Recommended next development task: specify and implement delegation policy in
Stuntman's execution path. Use one Fable/Astra lead per task, delegate routine
exploration/implementation/tests/docs, run deterministic checks before lead review,
and escalate with a recorded reason after bounded worker attempts. The scaffold
currently records instructions; it does not enforce automatic worker routing.
Start with the tested direct OpenCode route and evaluate a small backup pool;
current free availability/pricing must be checked, with no silent paid fallback.
OmniRoute remains an optional provider-failover layer to evaluate later.

Add the user's video to the existing Floor showcase when supplied. No redesign
is queued. Full WSL validation remains optional future work.
Child-specific Vexel rigs and optional server auto-start remain deferred.

The personal vault has separately configured four-hour graph refresh and nightly
03:30 ingest jobs. Read-only launchd inspection found the graph job's last exit
was 78 (EX_CONFIG); the ingest job's current record had zero runs. Manual graph
refresh passed. Repairing scheduled automation is a separate follow-up; no job,
privacy, power, or authentication settings were changed here.

Local Floor: `http://127.0.0.1:4517/`. If stopped, run
`./bin/floor --no-open`. The installed plugin cache remains the earlier version;
this task publishes source/site changes, not a plugin reinstall.

Review artifacts: `/tmp/stuntman-review-20260914/`. Prior visual specs, worker
results, and rejected artwork: `/tmp/stuntman-floor-world/`. The repository assets
are authoritative; temporary artifacts may disappear. Preserve the pre-existing
untracked `bin/floor 2`, `bin/floor-hook 2`, and `skills/floor/SKILL 2.md`.
The post-push Stop-hook audit found no tracked changes. The hook inspects only
working-tree status, so these three pre-existing untracked files trigger its
missing-memory warning after memory updates are committed. Do not delete them
or create repeated documentation commits just to silence that warning.

## Previous handoff — 2026-09-05

The user authorized finishing `/floor` together with Codex compatibility and
committing the combined work. Version 0.13.0 brings all eight skills to Claude
Code and Codex. The original floor draft was incorporated from the main
checkout in the isolated `codex/compatibility` worktree.

- Codex manifest and marketplace, `install.sh --codex`, shared host setup,
  AGENTS.md scaffolding, local quota snapshots, and native launch phases.
- `/floor` retains the user's expressive Vexel atlas. Shared plugin hooks
  record Claude/Codex lifecycle events; the `stunt` wrapper emits worker
  start/finish/failure events without changing its stdout result contract.
- Sessions are keyed by host and ID, subagents by actual ID. Concurrent tool
  calls and locked log rotation are handled. Transcript reads omit reasoning,
  system content, and tool results. Monitoring makes no model calls.
- Prompting requires a ready live foreground TUI in tmux, checked by PID and
  process birth identity. Workers, approvals, busy/headless and non-tmux
  sessions are view-only. HTTP input validates host, origin, token, and size.
- The board supports keyboard navigation, reduced motion, mobile width,
  per-session drafts, stale-request protection, and reconnect states.
- All 31 offline tests pass, as do manifest/skill validators and shell checks.
  Fresh Codex app-server discovery returns all eight enabled skills, no load
  errors, and all required helpers/hooks/assets. Desktop and 390/320px browser
  checks cover keyboard controls, escaping, empty/reconnect states, reduced
  motion, per-session drafts, and failed sends; no JavaScript errors or
  horizontal overflow. No paid model calls were used for these checks.

The original floor draft is preserved in the named Git stash
`stuntman-floor-before-codex-integration-2026-09-05` when integrating main.
Keep that recovery copy until the user no longer needs it.

Start a new Codex thread after installing. The user reviews/trusts session
hooks through `/hooks`; installation does not bypass trust. `floor --wire-hooks
--host claude|codex|both` is for standalone installs, not an extra plugin step.

Prior floor work (Aug 30–31): local hook-fed Vexel board, transcript drawer,
and tmux prompting were implemented and exercised against live Claude Code.
The custom son/daughter rigs and floor auto-start remain optional follow-ups.
The earlier usage board still estimates expired windows as approximately zero;
Codex relay instead uses `codex-window`, which correctly treats expired data as
unknown current capacity.

## Earlier context

- **Prior (2026-08-29, later): added `muse` (Meta's Muse Code CLI) as a fifth `/delegate`
  backend + documented the Grok/Kimi route (v0.10.0 → v0.11.0, committed with authorization).**
  User asked to "add for opencode too, and grok, and kimi and muse". Findings: **opencode was already
  a backend** (Route B since the start); **grok/kimi have no CLIs installed on this machine**, but both
  are already reachable through the opencode backend (`xai/…` / `moonshotai/…` once a key is added via
  `opencode auth login`) — documented in README/SKILL rather than coded; **muse was installed and fully
  wireable**. `bin/stunt` gained a `muse` branch: exec = `muse exec --json --approval-mode never
  [--model id] "<spec>"`, resume = same + `--session-id <id>` (**plain `muse resume` is TUI-only** —
  headless continuation is exec with a reused session id, verified live: it recalled prior context and
  edited the same file). `normalize_muse()` reads the JSONL event stream: session id from any event's
  `stream{kind:"session"}.id`, result/error from the `run.terminal.*` event (`payload.text`,
  `payload.terminal != "completed"` → is_error). **Muse emits no token usage in exec events** — usage
  reports zeros and `cost_usd` 0 (flat Meta-account billing; `muse login`). Safety profile: approval
  off but **muse's OS sandbox stays ON** (its default; codex-workspace-write-style). Muse writes to the
  cwd correctly with no extra flag (unlike agy's `--add-dir`). Smoke-tested live end-to-end through
  `bin/stunt` (exec created a file; resume applied review feedback in the same session,
  `muse-spark-1.2-contributor` default model). Docs: SKILL.md, README (Route E + Grok/Kimi note under
  Route B + FAQ), how-it-works, plugin.json 0.11.0 + muse/meta/grok/kimi keywords. Also this session:
  the earlier agy work was committed + pushed (`9d97c40`), muse as `8f28ad2`, and the marketplace
  clone fast-forwarded to both. **Mystery solved:** the clone's repeated uncommitted `bin/stunt` drift
  was self-inflicted — `~/.local/bin/stunt` is a SYMLINK into the marketplace clone, so "syncing" via
  `cp` wrote through it into the clone's working tree (see Gotchas).

- **Prior (2026-08-29): added `agy` (Google Antigravity CLI) as a fourth `/delegate` backend
  (v0.9.1 → v0.10.0, NOT committed).** User has an Antigravity subscription and wanted its models usable
  from the same plan/execute/review loop. `bin/stunt` gained an `agy` branch: exec = `agy -p "<spec>"
  --output-format json --dangerously-skip-permissions --add-dir "$PWD" --print-timeout 30m [--model id]`,
  resume = same plus `--conversation <id>`; `normalize_agy()` parses the single JSON line
  (`conversation_id` → session_id, `response` → result, `status != "SUCCESS"` → is_error;
  `output_tokens` already includes thinking, `total = input + output`, so no summing). `cost_usd`
  hardcoded `0` (flat subscription billing, like codex). Two load-bearing discoveries: (1) **without
  `--add-dir "$PWD"` agy edits its own scratch workspace** (`~/.gemini/antigravity-cli/scratch`), not the
  project — the wrapper always passes it, and specs should use absolute paths; (2) **`--print-timeout`
  defaults to 5m**, too short for real tasks — the wrapper passes 30m. **Smoke-tested live end-to-end
  through `bin/stunt` itself**: exec created a file (model pin `gemini-3.7-flash-high` honored), resume
  with review feedback rewrote it in the same conversation. The agy roster (`agy models`) spans
  Gemini 3.x tiers, Claude Sonnet 4.6 / Opus 4.6, and GPT-OSS 120B — one subscription, three model
  families. Docs updated: `skills/delegate/SKILL.md` (description, backend list, preflight, notes),
  `README.md` (Route D + choosing section), `docs/how-it-works.md` (backend block),
  `.claude-plugin/plugin.json` (0.10.0 + antigravity/gemini keywords). Edits made in the
  **Documents working copy** (no EPERM this session — the old sandbox gotcha didn't bite); the
  marketplace clone at `~/.claude/plugins/marketplaces/stuntman` needs a pull after commit/push.

- **Prior (2026-08-25): added a vault-staleness nudge to project handoff.** Project pages in
  the cross-project vault could silently drift far behind shipped code, so `hooks/handoff-guard.sh`
  now checks the matching `wiki/projects/<project>.md` even on a clean tree and nudges when its
  `updated:` date trails the latest commit by more than 7 days, with a fail-open once-per-day marker.
  The hook still emits at most one Stop decision and combines this with its unchanged handoff-docs
  reminder when both apply. `/handoff` now checks the same freshness signal during read-back and
  suggests `/vault`. Files touched: `hooks/handoff-guard.sh`, `hooks/hooks.json`,
  `skills/handoff/SKILL.md`, `README.md`, `.claude-plugin/plugin.json` (v0.9.1), `HANDOFF.md`, and
  `STATUS.md`.

- **Prior (2026-08-11, night): added `codex` as a third `/delegate` backend (v0.8.2 → v0.9.0,
  NOT committed).** Context: user installed OpenAI's official `codex-plugin-cc` Claude Code plugin and
  asked to wire the same CLI into stuntman's existing plan/execute/review loop. `bin/stunt` now has a
  `codex_invoke`-equivalent branch (inline, matching the opencode pattern) calling `codex exec --json
  --skip-git-repo-check -s workspace-write` for the first call and `codex exec resume <thread_id> --json
  --skip-git-repo-check` for iteration, plus `normalize_codex()` parsing the JSONL event stream
  (`thread.started` → session id, `item.completed`/`agent_message` → result — **last** one, since codex
  emits a preamble message before doing work and a final summary after, unlike claude/opencode's
  single-shot result, `turn.completed.usage` → tokens). No `STUNTMAN_CONFIG_DIR`-style isolation: unlike
  the `claude` backend (which needs a fake identity for the fcc proxy), codex reuses the user's real
  `codex login` directly, so worker sessions land in the same `codex resume` history as the user's own —
  documented as an accepted tradeoff, not a bug. `cost_usd` is hardcoded to `0` (ChatGPT/API flat billing,
  no metered field in the event stream). **Smoke-tested live end-to-end** (not just syntax-checked):
  `exec` wrote a haiku to a file, `resume` with review feedback correctly rewrote it (5-7-5, ends in
  "cut") reusing the same `thread_id` — full plan→execute→review→iterate loop confirmed working with real
  file edits. Docs updated to match: `skills/delegate/SKILL.md` (preflight check, Notes section, backend
  list in frontmatter description), `README.md` (Route C install block, `STUNTMAN_WORKER=codex` example,
  two FAQ answers), `docs/how-it-works.md` (backend table). `plugin.json` → 0.9.0 + `codex`/`openai`
  keywords. **Not synced to the `Documents/MyProjects/stuntman` working copy** — that path returns EPERM
  under the current sandbox (see Gotchas); all edits happened directly in the plugin marketplace clone at
  `~/.claude/plugins/marketplaces/stuntman`, which `git remote -v` confirms tracks
  `github.com/mhlaghari/stuntman` directly, so this **is** the canonical repo, just accessed via its
  install path. Next: get explicit commit authorization from the user (CLAUDE.md: never commit without
  it), then push.

- **Prior (2026-07-03, midday): `/wiki` upgraded with the graph-hygiene + OKF lessons from the
  laghari-vault rebuild (NOT committed).** Context: the vault's graph was a hairball because nav pages
  (index/hot/MOC/Dashboard) god-noded everything (Wiki Index alone had 52 edges); fixing it also adopted
  Google's OKF v0.1 (`type:` + one-line `description:` in every note's frontmatter, `log.md` per §7).
  Changes: **`bin/wiki`** now scaffolds `$VAULT/.graphifyignore` (nav pages + `_TEMPLATE*` excluded from
  every graphify build — `detect()` honors it natively incl. `graphify update`) and `wiki/log.md`, and the
  embedded CLAUDE.md schema gained `description:` + OKF/link-hygiene rules (link kebab-case basenames, not
  Title Case — broken links = ghost nodes in Obsidian). **`skills/wiki/SKILL.md`**: step 3 requires
  type/description frontmatter; step 4 explains the .graphifyignore and says never graph nav pages.
  Smoke-tested on a scratch 2-project folder (folder mode detected, new files written, idempotent).
  Both copies synced: repo ↔ `~/.claude/plugins/marketplaces/stuntman/` (diff-verified identical).
  The user-level `/vault` command (`~/.claude/commands/vault.md` — NOT part of stuntman) was rewritten
  the same way: OKF conventions, people/meetings/ideas awareness, new `ingest` (Adversaria DB → raw →
  curated pages) and `lint` subcommands. ✅ Shipped as **v0.8.2** (`aada4d6`, pushed; marketplace clone
  fast-forwarded). **⚠️ Follow-up found 2026-07-04:** the `/wiki` maintenance loop still tells users
  `graphify update wiki` — but `graphify update` only re-extracts CODE files (silent no-op on md-only
  vaults; verified live). The laghari-vault now uses its own `scripts/refresh_graph.py` (mechanical
  wikilink/frontmatter re-extraction of changed pages) — port that into `bin/wiki`'s scaffold + fix the
  SKILL.md/CLAUDE.md maintenance advice in the next release (v0.8.3 candidate). Lesson note:
  `laghari-vault/wiki/lessons-learned/graphify-update-md-vaults.md`.

- **Prior (2026-06-29, night): fixed the Film Crew `claude -p` process leak + closed stuntman's
  scope question.** The code fix lives in `../film-crew/` (committed `e1b9e8c`): Opus now reaches the
  subscription via the **OAuth token → Anthropic API** (`anthropic-oauth` provider), not `claude -p` —
  no CLI, no MCP spawns, faster. Also fixed a latent missing-import crash (`homedir`/`execSync`).
  Smoke-tested: real reply, `$0`/subscription, **zero `claude -p` workers system-wide**. Full detail in
  `../film-crew/HANDOFF.md`. **Product calls made:** (1) **stuntman keeps all 6 commands** — `/wiki` +
  `/launch` stay (they're good); the 6-vs-4 question is closed at **6**. (2) Captured a new build
  candidate — a `/launch`-adjacent ideation command (see Next step).
- _(Older entries below are from prior sessions — the Film Crew scaffold + bake-off direction. The
  intervening build sessions are logged in `../film-crew/HANDOFF.md` + `STATUS.md`.)_
- **Scaffolded the `film-crew` repo + shipped the router — the v2 build began.** New sibling repo
  `../film-crew/` (with its own CLAUDE/HANDOFF/STATUS living docs): an `agent-skills`-style scaffold
  (commit `f803933`) + an OpenAI-compatible **router v1** that routes by roster role — Opus via the
  `claude` CLI (subscription), others API/local — with BYO-key + `<think>`-strip + strip-params-on-400
  (commit `a468c0f`), plus **SSE streaming** (token-streamed for HTTP backends; uncommitted). Both hard
  paths tested end-to-end (Opus-on-subscription + local Ollama). See `../film-crew/HANDOFF.md`.
- **Validated the v2 direction with a live bake-off** (`../film-crew-bench/`, full writeup in its
  `RESULTS.md`). Hard spec (a self-contained Milky Way HTML with real physics) run across **Opus**
  (subscription), **DeepSeek Flash** (fcc), **Qwen3.6-35B-coding** (local Ollama). Findings: (1)
  **one-shot truncates** on cheap models (output cap → blank files); the **agentic harness**
  (incremental file write) fixes it — all three then rendered error-free. (2) **verify→fix works**:
  Flash converged (broken→clean galaxy in 3 rounds); the local 35B oscillated + needed **error-driven**
  (not visual) feedback. (3) **All three coded REAL physics** (flat rotation curve + density-wave arms,
  not painted-and-spun). (4) **Economics:** delegate-then-Opus-fix is far cheaper *iff the worker lands
  close* — a correctness fix cost Opus ~1% of a build; making weak output *good* ≈ a rebuild.
- **Film Crew design principles locked from the bench:** free **deterministic gate** (render + console
  errors) for the worker's self-iteration ($0 — Opus never sees those rounds); **Opus enters once** for
  judgment + a surgical fix; **pick the cheapest worker that lands _close_**, not the cheapest; verify
  must actually render (never "tags present"); feedback style scales with worker tier (mechanical for
  weak, subjective for strong); own the cost accounting (provider rates, not stunt's Claude-priced est).
- **Session = repo audit + a v2 *direction* decision. No product code shipped.** Read the whole repo
  (6 skills, `bin/stunt` + `bin/window`, the Stop hook, packaging, all four living docs), fetched the
  real free-claude-code (fcc) docs, and mined the vault (`my-agents`, `multi-agent-debate`,
  `claude-code-local`, `local-vs-cloud-llm`, `trading-agents`).
- **Mismatches surfaced** (user's "things feel mismatched"): (1) **scope sprawl** — SPEC says a
  3-boundary / 4-command tool but the repo ships **6**; `/wiki` + `/launch` remove no boundary;
  (2) docs disagree on the count (`SPEC.md` still says "the four commands"); (3) the **fcc coupling
  is half-hearted + brittle** — hardcoded `freecc`/`8082`, `install.sh` says `fcc-config` (doesn't
  exist — it's `fcc-init`), and raw `STUNTMAN_MODEL` bypasses fcc's tier routing; (4) **core loop
  unproven** (`/relay` never run live; no tests).
- **Proposed pivot (deliberate, NOT yet locked):** stuntman v2 = a **standalone multi-model agent
  crew**, no fcc dependency. Own *simple* router with **two buckets** — *Elite* (Claude / DeepSeek
  v4 Pro / GLM 5.2 → spec + debate + verify) and *Coding* (Qwen-local / DeepSeek Flash → execute).
  An **elite council** debates a human-written `spec.md` into an approved plan + design system, then
  a **cheap/local worker team** executes it (visible, tmux-style) and the elites verify + test.
- **Reuse + risk from the vault:** fork **`my-agents`** (TS/React/Express/SSE) — it already has
  BYO-key localStorage config, a model picker, and a live SSE "agent board" (the watch-them-work UI).
  Load-bearing risk = **real tool execution by cheap/local workers** (`claude-code-local`: naive local
  setups *narrate* tool calls and run nothing). Fixes the vault already names: real `tool_use`
  (vllm-mlx), DeepSeek **prompt-based** fncall (not native), OpenAI-compatible endpoints,
  strip-unknown-body-params-on-400, strip `<think>` leakage.
- Added `.gitignore` (`.claude/`, `.stuntman/`): the untracked `.claude/` session dir was tripping
  the Stop hook every turn (false positive). **Commit `.gitignore`** to keep future bare sessions quiet.

### Earlier — v0.7.0–v0.8.1 (prior sessions)

- **v0.8.1 — smoke-tested `/launch` end-to-end and fixed a real bug it surfaced.** Ran `/launch` on a
  second product (MIQ-Agentic). The run produced an *Adversaria* plan written to the wrong folder →
  root cause: the **Workflow runtime hands `args` to the script as a JSON STRING, not an object**, so
  `args.competitors` / `args.productBrief` were `undefined`, everything fell to defaults, and the
  brief-less research agents grounded on the ambient repo. Confirmed with a zero-agent diagnostic
  (`typeof args === 'string'`, both inline and scriptPath). Fix: `launch-workflow.js` now `JSON.parse`s
  `args` into `ARGS` and **throws** if there's no brief/competitors (no more silent generic plans).
  Re-ran clean — 20 agents, a correct MIQ-Agentic plan (recommended the vertical audit/CCM beachhead,
  respected the build-auth-first timeline, caught MIQ-specific issues like the DeepSeek-on-single-H100
  contradiction) written to `MIQ-Agentic/LAUNCH_PLAN.md` + `launch-plan-miq-agentic.html`. plugin.json → 0.8.1.
- Added a **6th command, `/launch`** — a product-launch strategist. New dir `skills/launch/`:
  - `launch-workflow.js` — a parameterized multi-agent `Workflow`: Phase 1 fan-out cited
    competitor + market/tailwinds/channel research → Phase 2 parallel synthesis (assessment,
    pricing, launch playbook, positioning) → Phase 3 two adversarial critics (feasibility +
    market-reality) → Phase 4 compile one **Product Success Overview** (returns markdown, writes
    a styled HTML report). Fully `args`-driven (productBrief / launchBrief / differentiators /
    competitors / date / htmlOut) so the one script serves any product. Syntax-checked (ESM +
    top-level await). Born from a real Adversaria launch plan (20 agents, ~1.6M tokens).
  - `SKILL.md` — orchestrates: ground in the repo docs → ask the 4 GTM decisions
    (beachhead/monetization/timeline/resources via AskUserQuestion) → build an 8–12 competitor
    set → resolve the script path (plugin or install.sh route) → run `Workflow` → write
    `LAUNCH_PLAN.md` (unescape entities) + report the verdict, surfacing any recommended pivot.
- **v0.8.0**: `plugin.json` bumped + keywords (launch / go-to-market / competitive-research /
  product-strategy); `install.sh` now copies the whole `skills/launch/` dir (first skill with a
  sidecar file, not SKILL.md-only); `README.md` command table + new "From a blank page to a launch
  plan" section; landing page `#commands` → **six cards** ("Six commands, one crew").
- _Prior this session (v0.7.0):_ added `/wiki` (second-brain scaffolder + graphify + MCP) and the
  commands-overview table/landing section — see the v0.7.0 entry in `STATUS.md`.

## Earlier next steps (historical)

- **`/floor` follow-ups (v0.13.x):** (1) **real son/daughter Vexel rigs** — generate in the same
  format as `laghari-vexel/assets/avatar-rig` (the user drives likeness; board slots them in by
  swapping the `.kid` sprite classes); (2) **put the stunt doubles on the floor** — `bin/stunt`
  emits exec/resume/review events into the same log so `/delegate` workers appear as cast members;
  (3) landing page card ("Eight commands"); (4) auto-start `floor` server (launchd or on-demand from
  the statusline). Get **commit authorization** for v0.13.0 first.

- **The bake-off answered the open build questions** (see `../film-crew-bench/RESULTS.md`): worker =
  DeepSeek-Flash tier (lands close) + local via Ollama/MLX; harness must be **agentic** (incremental
  write) with a **real render gate**; Opus reviews **once**. Name = **Film Crew** (new repo; stuntman
  is a part), modeled on `addyosmani/agent-skills` layout (`crew/` personas + `skills/` workflows +
  bundled router/server + web board reused from `my-agents`).
- **Next concrete move:** scaffold the `film-crew` repo skeleton + its `SPEC.md`, encoding the locked
  principles above. Roles: CEO = human → managers = Opus (subscription, via local `claude` CLI) /
  DeepSeek v4 Pro / GLM 5.2 (API) → workers = DeepSeek Flash (API) / Qwen (local Ollama|MLX). Flow:
  human writes `spec.md` → council debates → CEO approves → workers build (visible) → elites verify+test.
- **6-vs-4 RESOLVED → keep all 6.** `/wiki` + `/launch` stay; stuntman spans **idea → build → ship**.
  (`SPEC.md` still says "four commands" — update it to 6 the next time it's touched.)
- **New build candidate (user idea, not yet scoped): a `/launch`-adjacent command at the IDEA end.**
  stuntman has build (`/delegate`, `/scaffold`, `/handoff`, `/relay`) and ship (`/launch`) but no
  "what should I make?" front door. Proposal: an **ideation strategist** — given a domain + the user's
  own projects (via the graphify vault / `my-agents` graph), propose buildable ideas, each with a
  one-paragraph plan, and run every idea through an adversarial **"roast"** pass so only ones that
  survive critique surface. It bookends `/launch` (idea-in vs ship-out) and reuses the proven
  multi-agent `Workflow` + vault recall. Working names: `/forge` / `/ideate`. The user floated "roast"
  and "a plan on what to make" — fold both in: roast = the critic stage; plan = the output. **Scope it
  next session; don't build yet.**

### Deferred — pre-pivot polish (only if v1 continues)

- **`/launch` is validated end-to-end** (smoke-tested on MIQ-Agentic, v0.8.1 — 20 agents, correct
  product, right repo). Remaining: run it once via the `install.sh` route (`~/.claude/skills/launch/`)
  to exercise the path-resolution branch, and from a true `/launch` slash invocation (this session
  drove the workflow directly via `scriptPath`, not the SKILL's resolver).
- (Polish only) the landing `#commands` section now lists all six; the `#handoff` 3-card grid is
  still scaffold/handoff-only — a dedicated `/wiki` or `/launch` story card is optional.
- Then the `STATUS.md` "Planned" list: marketplace.json copy, smoke-test CI, real `/relay` test.

## Gotchas

- **`/floor` wiring lives in `~/.claude/settings.json`, not the plugin's `hooks/hooks.json`** — it's
  machine-level (must fire in every project), and shipping it in the plugin too would double-log
  every event. `floor --wire-hooks` is the one sanctioned wiring path (idempotent, backs up).
  Sessions only emit after they (re)start — though PreToolUse hooks were observed hot-loading into
  the already-running session that did the wiring.
- **`~/.local/bin/floor` + `floor-hook` symlink to the WORKING COPY** (`Documents/MyProjects/stuntman/bin/`),
  unlike `stunt` which links to the marketplace clone — repoint after the v0.13.0 release lands there.
- **Chrome resolves `localhost` to `::1` but `bin/floor` binds `127.0.0.1`** — the board URL that
  always works in every browser is `http://127.0.0.1:4517/`. (The Claude-in-Chrome extension also
  couldn't screenshot it; Playwright could.)
- **The floor's prompt path only reaches tmux-hosted sessions.** The hook's parent process is the
  `claude` binary itself; `/send` walks it up to a `tmux` pane and send-keys into it. VS Code
  integrated terminals have no injection API — those sessions are view-only on the board (the
  drawer says so). The `/send` token is per-server-run; restarting `bin/floor` invalidates open
  tabs (reload the page).
- The Vexel atlas cell math is load-bearing in `board/index.html`: 192×208 cells, one animation row
  each — idle r0/7f, waving r3/4f, jumping r4/5f, failed r5/8f, waiting r6/6f, running r7/6f,
  review r8/6f. If the atlas is regenerated, re-derive from `validation-extended.json`.
- **`~/.local/bin/stunt` is a SYMLINK to `~/.claude/plugins/marketplaces/stuntman/bin/stunt`** (since
  2026-08-25). Never `cp` a new stunt onto it — that writes through the symlink into the marketplace
  clone's working tree, dirtying it and blocking `git pull --ff-only`. The correct "sync" is: commit +
  push from the working copy, then `git -C ~/.claude/plugins/marketplaces/stuntman pull --ff-only`
  (discard any byte-identical drift with `git checkout -- bin/stunt` first). The PATH copy updates
  automatically via the symlink.
- **`muse resume` is TUI-only** — headless continuation is `muse exec --session-id <uuid>`. Muse's
  exec event stream carries no token usage (usage reports zeros). Approval is disabled per-run
  (`--approval-mode never`) while muse's OS sandbox stays ON.
- **agy (Antigravity CLI) works in its own scratch workspace by default** —
  `~/.gemini/antigravity-cli/scratch` — unless `--add-dir "$PWD"` is passed. `bin/stunt` always passes
  it, but any manual `agy -p` invocation without it will "succeed" while writing files to the wrong
  place. Give agy specs absolute paths. Also: agy's `--print-timeout` defaults to **5m** (stunt passes
  30m), and its `output_tokens` already includes `thinking_tokens` (don't sum them — that double-counts).
- **`~/Documents/Documents/MyProjects/stuntman` (the "real" working-copy path) returns `EPERM` under the
  current agent sandbox** — both Read and Bash. The plugin marketplace clone at
  `~/.claude/plugins/marketplaces/stuntman` is a full, clean, up-to-date checkout of the same
  `github.com/mhlaghari/stuntman` origin (verified via `git remote -v` + `git status`), so it's a safe
  stand-in — commits/pushes from there land in the same repo. If a future session needs the Documents
  path specifically, that's a macOS sandbox/TCC permission grant, not something fixable in-session.
- `codex exec resume` does **not** accept `-s`/`--sandbox` (errors: "unexpected argument") — the resumed
  thread inherits whatever sandbox mode the initial `exec` started with. Only pass `-s workspace-write` on
  the first call.
- Both `codex exec` and `codex exec resume` need `--skip-git-repo-check` outside a trusted git directory,
  or they refuse to run ("Not inside a trusted directory").
- The Stop hook (`hooks/handoff-guard.sh`) counts **any** untracked/modified non-doc path as "work"
  — incl. `.claude/`. So a dirty tree with no HANDOFF/STATUS edit nags on every stop. `.gitignore` now
  covers `.claude/` + `.stuntman/`; touching HANDOFF/STATUS also silences it.
- The Stop hook must respect `stop_hook_active` (no loops) and **fail open**; it
  only acts when `HANDOFF.md` exists (scaffolded). It detects "code changed but
  docs not touched" via `git status --porcelain` — once HANDOFF/STATUS show as
  modified it goes quiet, so it nudges roughly once per work burst, not per turn.
- Plugin hooks **auto-load from `hooks/hooks.json`** (no `plugin.json` pointer
  needed; mirrors everything-claude-code). Command uses `${CLAUDE_PLUGIN_ROOT}`.
- `bin/scaffold` writes docs via a `make` helper + quoted heredocs (backticks safe).
- GateGuard (everything-claude-code) gates every Edit/Write and blocks `rm`.
- `/wiki` is a **soft-depends on graphify** (`pip install graphifyy`) + `mcp` pkg + the
  `claude` CLI (for MCP wiring). The SKILL prefers invoking the user's `/graphify` skill
  for the graph step but documents a direct-pipeline fallback so the plugin stays usable
  standalone. `bin/wiki` itself has **zero deps** (pure bash) — only the populate/graph
  steps need graphify. Vault is `<folder>-wiki/`; graphify runs over the *notes*, not the
  project code (right altitude, avoids the node_modules explosion).
- `/launch` ships a **sidecar `launch-workflow.js`** beside `SKILL.md` — the only skill that
  isn't SKILL.md-only, so `install.sh` copies the whole dir (`cp "$HERE/skills/launch/"* …`).
  The skill resolves the script via `${CLAUDE_PLUGIN_ROOT}/skills/launch/…` (plugin) or
  `~/.claude/skills/launch/…` (install.sh route). It's **token-heavy** (real web research,
  ~15–25 agents) and authorizes its own `Workflow` call. Pass `date` explicitly — workflow
  scripts can't read the clock (`Date.now()`/`new Date()` are unavailable).
- **The Workflow runtime delivers `args` to the script as a JSON STRING**, not a parsed object —
  `launch-workflow.js` `JSON.parse`s it into `ARGS` (and fails fast if the brief is empty). Any new
  `args`-driven workflow must do the same, or `args.foo` is silently `undefined`, the run falls back
  to defaults, and (brief-less) the research agents ground on whatever repo the run sits in — which is
  exactly how the first MIQ smoke test produced an Adversaria plan in the wrong folder.

## Last updated

2026-09-16 — Harness test passed end to end on the local 27B (Orbit Lab,
$0, one lead fix); Flash-Next and Swift-Qwen researched; tier ladder
confirmed; Adversaria mobile proposed as first real harness project.
Committed and pushed with `experiments/harness/orbit-lab/`.

2026-09-15 — Scaffold skill now drafts a README for README-less projects.
Stop-hook false positives on read-only turns documented; detector fix offered.

2026-09-14 — Completed and verified the Floor visual/audio upgrade; restored the
user-preferred skyline/rooftop layout, retained new branding and rock animations.
Changes remain uncommitted.

2026-08-31 (night, round 2) — `/floor` is now interactive: cards show each agent's last words;
click → drawer with the live conversation + a prompt box that types into tmux-hosted sessions via
send-keys (ppid→pane resolution, token-guarded POST /send; verified live end-to-end). Non-tmux
sessions = view-only with an honest badge. Expressive v2 Vexel atlas swapped in (same geometry).

2026-08-31 (night) — added `/floor` (v0.13.0, uncommitted): one live avatar board for every Claude
Code session on the machine — Munder Difflin's hooks-as-event-plane ideology + the Laghari Vexel
cast. `bin/floor-hook` (8 lifecycle hooks in `~/.claude/settings.json`, backed up) →
`~/.stuntman/floor/events.jsonl` → `bin/floor` state reducer + board at `127.0.0.1:4517`. States:
working/thinking/**waving-needs-you**/done/silent; rooms per project; Task sub-agents as hue-shifted
son/daughter placeholders. Smoke-tested with real hooks (caught this session + a concurrent
meeting-note-taker session live). Next: real kid rigs, stunt doubles on the floor, commit auth.

2026-08-29 (night, later) — README gained a "What's what" cast table (orchestrator / stunt double /
five backends / bin tools / living docs / Stop hook) — **written by the Gemini stunt double itself**
(`/delegate` via agy, `gemini-3.7-flash-high`, verbatim spec insertion, 15+/0−, zero review rounds).

2026-08-29 (night) — README + website revamped to the v0.12.0 reality: five-backend story everywhere
(hero, diagram, command table, "The trick" gains the vendor-CLI-convergence paragraph), `/usages` got a
README section + a seventh landing-page card ("Seven commands, one crew"), and `marketplace.json`'s
description finally lists all seven commands. Also synced the vault this session (`/vault`: stuntman
page refreshed + new [[vendor-cli-headless-contracts]] lesson; graph refreshed).

2026-08-29 (evening) — added `/usages` (v0.12.0): one zero-token usage/limits board across the stunt
doubles (Claude live, Codex from its session-file `rate_limits` snapshot with expired-window handling,
DeepSeek balance live, agy/muse honestly n/a) + a cached `--statusline` segment wired into the user's
statusline script (backup kept). Smoke-tested all three modes live.

2026-08-29 (later) — added `muse` (Meta's Muse Code CLI) as a fifth `/delegate` backend (v0.11.0):
exec + resume via `muse exec --json --approval-mode never` (+ `--session-id` for resume; `muse resume`
itself is TUI-only), smoke-tested live end-to-end through `bin/stunt`. No token usage in muse's event
stream → zeros; sandbox stays on. Grok/Kimi documented as opencode-backend routes (`xai/…` /
`moonshotai/…`) — no dedicated CLIs installed. agy work committed (`9d97c40`), marketplace clone
fast-forwarded.

2026-08-29 — added `agy` (Google Antigravity CLI) as a fourth `/delegate` backend (v0.10.0): exec +
resume wired through `bin/stunt` with `--add-dir "$PWD"` (load-bearing) and a 30m print timeout,
smoke-tested live end-to-end (file created, review feedback applied in the same conversation, model pin
honored). Roster spans Gemini 3.x / Claude 4.6 / GPT-OSS on the user's flat subscription. Docs +
plugin.json updated. Not committed — needs user authorization first.

2026-08-11 (night) — added `codex` as a third `/delegate` backend (v0.9.0), wiring OpenAI's Codex CLI
into the existing plan/execute/review loop alongside claude/opencode. Smoke-tested live end-to-end
(exec + resume, real file edits, session continuity). Docs + plugin.json updated. Not committed — needs
user authorization first. Session closed.

2026-06-29 (night) — fixed the Film Crew `claude -p` process leak via an `anthropic-oauth` provider (Opus → OAuth token → Anthropic API, like fcc / Claude Code); committed in film-crew (`e1b9e8c`). **Resolved stuntman 6-vs-4 → keep all 6** (`/wiki` + `/launch` stay). Captured a new build candidate: a `/launch`-adjacent ideation/"roast" command (`/forge`). Session closed.
2026-06-29 (late) — **bake-off validated the v2 direction** (`../film-crew-bench/`, see `RESULTS.md`): agentic harness fixes one-shot truncation; verify→fix converges cheap workers; all 3 models coded real physics; economics = free-gate-iterate + Opus-once, "pick the worker that lands close." Film Crew design principles locked.
2026-06-29 — repo audit + **v2 direction decision** (standalone multi-model agent crew; reuse `my-agents`; council + cheap/local worker team; drop fcc dependency). No code shipped — 3 questions open before building. Added `.gitignore`. See "What changed this session."
2026-06-27 — v0.8.1: smoke-tested `/launch` on MIQ-Agentic; fixed the args-as-JSON-string bug it caught (`JSON.parse` + fail-fast). Re-ran clean.
2026-06-27 — v0.8.0: `/launch` product-launch strategist (`skills/launch/` + parameterized workflow); README + landing page + install.sh + plugin.json.
2026-06-26 — v0.7.0: `/wiki` second-brain scaffolder + docs (README/how-it-works/install.sh).
2026-06-19 — living-document system + Stop hook (v0.6.0).
