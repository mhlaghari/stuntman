# STATUS

_The board — a **living doc**. Where the project stands right now; refresh it
every session._

## Delivery — 2026-09-14

| Area | Status |
| --- | --- |
| Callsheet: all projects page (2026-12-23) | **Pushed on `feat/callsheet`, not merged; running on the Mac.** Every project an agent worked in since 2026-12-14: what it is, last result, next step, and who waits for the owner. Saved, so it outlives deleted conversations. 449 tests pass. |
| Callsheet as the only window (2026-12-23) | **Pushed on `feat/callsheet`, not merged; running on the Mac.** Lists and answers Claude Code, Codex, LLH and Antigravity terminals, plus ChatGPT-app Codex threads (read-only). Project page with next step and pins, Your turn list, Devices dialog for phone and other computers. 447 tests pass; start, answer and reply checked live, also from a phone-sized browser over Tailscale. Installers rebuilt. Not verified: real iPhone, Windows PC. Known problem: LLH started in the current herdr-core cannot read its keychain key. |
| Callsheet redesign (2026-12-22) | **Built in `../stuntman-callsheet`, uncommitted.** Claude conversations readable, one row per process, New session with optional git worktree, side panel for changes and docs, one skin with dark mode. Replies reach herdr-core and cmux sessions, and an idle Claude session can move into herdr-core. 437 tests pass; checked in the real window with real sessions (read only) and simulated agents. |
| Callsheet installers (2026-12-20) | Private Apple Silicon DMG and Windows x64 EXE in `../stuntman-callsheet/stunterm/release/`. Mac preview verified with simulated sessions. Windows runtime test and release signing outstanding. |
| Callsheet workflow (2026-12-20) | Reviewed handoffs, agent suggestions, morning briefing and project focus in `../stuntman-callsheet`, uncommitted. All 419 tests passed with isolated fixtures. Live Mac and Windows pairing remains unverified. |
| Callsheet performance (2026-12-20) | Implemented in `../stuntman-callsheet` on `feat/callsheet`, uncommitted. Event-driven desktop, lighter session queue, search and local resume. 410 tests passed on Mac with offline fixtures. Real Windows pairing remains unverified. |
| Callsheet v1 (2026-12-18) | **Built, live-verified on Mac desktop (uncommitted).** Worktree `../stuntman-callsheet`, branch `feat/callsheet`. Repaired spec (`callsheet-v1.md`) fixing all 12 SR1 blockers + 11 majors; built all waves W0–W8 + live visual/runtime repairs R1–R5 via `bin/stunt` (`agy` Gemini 4 Hydrogen/Carbon, 0 direct orchestrator code edits): core daemon, loopback/Tailscale auth, live peers, all 5 agents (`claude`, `codex`, `agy`, `opencode`, `llh`) + 3 carriers (`hc`, `tmux`, `cmux`), hardened Away mode (full untruncated commands), Arcade Pop + Cream web/iPhone PWA (sticky composer, compact quotas pill, `HH:MM` timestamps), unified Stunterm Electron shell (native Callsheet mount, `callsheet:fetch` IPC proxy, SVG dark rail) + `WebContentsView` Split Browser (`stunt browser` CLI, Launchpad/error card, Click-to-Grab, Shot/Clip), Diff/Markdown/Ports/Telemetry/`Cmd+K` Search, and hook/service tools. Verified: `npm --prefix stunterm test` **397/397 pass** (0 fail, 0 skipped), `python3 -m unittest` **183/183 pass**, live desktop screenshot inspected clean. Next: owner review, Tailscale/iPhone/Windows PC testing, then commit. |
| Stunterm issues (2026-12-14) | **Board file + agent pickup done in the working tree (uncommitted).** New verbs `take`, `handoff`, `next` and owner-only `setup`; every change rewrites `<project root>/.stuntman/board.md` (In progress, Todo, In review, last handoff per card); managed block in the project's CLAUDE.md and AGENTS.md; agents may run next/take/handoff. Rules 5 + store 19 + CLI 19 + stunterm 61 tests pass on Windows. Earlier CLI work (tasks 1–4) committed on `feat/stunterm-issues`; nothing pushed; `install.sh` not run. Next: owner review. |
| Shifts relay (2026-12-05) | **In the working tree only; not committed or released.** `bin/shifts`, `skills/shifts`, `tests/test_shifts.py` (7 pass), `install.sh` lines. Left out of 0.19.0 pending the owner's decision. |
| Free worker (2026-12-11) | **Built, tests pass, ran live on OpenCode + OpenRouter; released in 0.19.0. 0.19.1 (named models via `STUNTMAN_MODEL`) released.** `STUNTMAN_WORKER=free` rotates free models on OpenCode, Kilo, NVIDIA, OpenRouter (`bin/free-models`, `skills/free`). Kilo and NVIDIA not connected yet, so untested live. |
| Capabilities file (2026-12-02) | **Released in 0.19.0, tests pass.** `CAPABILITIES.md` stub + rule block in `bin/scaffold`, `bin/capcheck` (paths exist, rows checked within 14 days, `HANDOFF.md` ≤ 8 KB), SessionStart hook `hooks/capabilities-inject.sh`, Stop guard runs capcheck, handoff and scaffold skills updated. First user: l-agents. |
| Battery refusal (2026-11-30) | **Released in 0.17.0.** `bin/stuntman_power.py`: on battery, a worker whose model runs on this Mac is refused. |
| Review fixes (2026-11-15) | **Released in 0.16.0 (`f77e3ec`); GitHub CI green on its first run.** From `docs/review-2026-11-15.md` (Fable/Astra/Argon). `bin/stunt` guard: timeout, one-JSON contract, ledger, backend check, read-only `scout` (live-tested on agy + codex). `usages` via `codex-window`, reset = unknown. Floor drops 6 h-silent sessions. Offline CI + manifest test. Not done: Stop hook on deltas, `* 2` cleanup. |
| Stuntman TV (2026-11-15) | **Released in 0.16.0, verified on Mac.** `bin/floor-tv on|off` + `/floor tv on|off`: 280x176 always-on-top TV, needs-you rows (oldest first, max 3) then working rows per project, failed-in-1h count. 13 tests (`tests/test_floor_tv.py`). Built by agy (Gemini 3.8 Flash). Not verified: Windows (pythonw detach, `tasklist`/`taskkill`), Tk 8.5 system Python. |
| Dispatch (2026-10-20) | **Built, tested off-screen, released as 0.15.0.** `bin/stuntman_dispatch.py` adds `floor who/send/wait/spawn`; `skills/dispatch`; `plugins/dispatch-band` mod 0.2.0 (pixel crab band, `/crew` pane, `@project` routing; the shrunk Vexel was dropped as unreadable). 16 new Python tests and 8 mod tests pass; review fixes applied; mod validates and type-checks. Not yet seen live in tmux (built on Windows, no tmux). |
| usages Codex no-weekly-window fix (2026-10-08) | **Pushed as `dddc52b`.** `bin/usages` no longer crashes when a Codex plan has no weekly window; it shows `wk n/a`. Test added. |
| worker-meter mod (2026-10-08) | **Packaged, not yet installed. Fixed for plugin-only installs in 0.1.1** (finds `usages` via plugin cache / PATH). Quota row above the prompt for Claude, Codex and DeepSeek. Now `plugins/worker-meter`, listed in `marketplace.json`; validate and 6 tests pass. Next: install and check it on screen. |
| Delegate skill token discipline (2026-10-08) | **Released in 0.14.0.** `skills/delegate/SKILL.md` now has a read-only scout step, a quota probe, wait-don't-poll, gate-then-look review, a 3-attempt worker loop cap and a 10-line reply cap. New `STUNTMAN_WORKER_ORDER` lists several workers; the skill spreads units across them and tries the next worker before the host takes over. Skill text only; `bin/stunt` is unchanged. Owner's shell now sets `STUNTMAN_WORKER_ORDER="agy=gemini-3.8-flash-high opencode=opencode/big-pickle codex"` (was `STUNTMAN_WORKER=codex`; floor log 10-06 to 10-08: 45 worker starts, 23 opencode, 19 codex, 3 agy). All three answered a one-word probe through `bin/stunt` (5 to 10 s); one agy scout returned a correct answer in 19 s. Not measured: whether a lead follows the spread rules on a real task, and the lead-side token saving. |
| Scaffold reply style + bounded docs (2026-10-07) | **Released in 0.14.0.** `bin/scaffold` appends a write-once `stuntman:style` block (answer first, five short sentences or fewer, plain words, one next step) and tells new projects to rewrite `HANDOFF.md` / `STATUS.md` instead of appending (80 / 120 lines, older entries to `docs/handoff-archive.md`). New `SPEC.md` stubs carry Commands, Boundaries (always / ask first / never) and Success criteria; new `HANDOFF.md` stubs carry Verified. 36 offline tests pass (4 new). One A/B sample: same vague question, 132 words with the block, 336 without. Existing contract blocks are not migrated. |
| Delegation economics (2026-09-17) | **Finding, not a feature.** Codex lead hit 100% of its weekly window and drained credits to 0 mid-build. Lead 67.7M input / 327k output over 571 calls; workers 92.1M input / 481k output; day total 159.9M:808k = 198:1. Cost is `turns x context` for leads *and* workers alike — 57 empty "are you done yet?" polls alone cost ~7.5M tokens. Two Codex leads were running on one quota. Fixes listed in HANDOFF. |
| Adversaria iOS (2026-09-17) | **Stalled at the quota wall, not finished.** Authorized app build in `../adversaria-ios`, NO LLM anywhere in runtime functionality. `opus-app-fix2` and `swift-speech-fix2` both completed after the lead died and self-report build + 19/20 hosted tests; **none of it is host-verified.** Opus reported $59.86 list equivalent across four calls, one of them ($24.72) on an aborted run. `worker-accounting.json` is stale — it predates fix2. Follow that project's HANDOFF/STATUS. |
| Codex harness trial (2026-09-16) | Verified: local `qwen27-64k` rebuilt Orbit Lab in 16m 34s, then fixed a host-found Retina bug in one 2m 10s review round. Saved gate + 14 DPR 1/2 UI checks pass; no lead implementation edits, $0 reported local inference. Swift remains untested/uninstalled; reusable harness engine remains planned. Report: `experiments/harness/2026-09-16-qwen-medium.md`. |
| Floor scene | Approved detailed Dubai skyline and project rooftop bays retained. |
| Branding and controls | One header logo, lagharilabs.com, and project/status filters with Show all and visible/total counts. Five expressive Vexel skins. |
| Animation/audio | Guitar, rock-sign headbanging, rage, jump/victory; opt-in voices and completion/help/failure cues. Demo world and pose previews removed. |
| Live interaction | Live-only polling; status filters compose with project selection across bays, manifest, and attention sidebar. Selection survives empty snapshots. Stable DOM/focus, drafts, cancellation, and guarded tmux sending retained. |
| Scaffold | Managed agent roster, Fable/GPT-Astra planner roles, bounded model discovery, preservation and idempotence tests. 2026-09-15: skill drafts a README for README-less projects. |
| Delegation policy | Role instructions shipped; automatic worker selection, retry/fallback policy, and recorded escalation remain planned. Latest discussion reaffirmed delegating implementation by default. |
| Wiki review | Agent-driven notes and semantic graph refresh documented; incorrect code-only update advice fixed. |
| OpenCode | Free Muse Spark 1.3 Contributor route used for implementation and review feedback through Stuntman. |
| Plugin release | **v0.13.1** ships this Floor to installs (0.13.0 installs never received it: `/plugin` compares the manifest version, which had not moved). Includes the Windows floor fix `202a62e`, previously only on `fix/windows-floor-support`, and CRLF-preserving roster writes. |
| Windows/router review | WSL remains unverified. Native Windows: floor board and hooks run (view-only, no tmux); 18 tests that exec shebang scripts and 3 symlink fixtures still fail on Windows, harness-only. OmniRoute investigated and documented, not installed. |
| Validation | 46 Python + 36 world + 26 audio checks pass (108 total); syntax/whitespace pass. Safari verified hide/restore, combined filters, Show all, and former demo URL rendering real agents. |
| Website/repo | Earlier visual delivery `1025c18` built on GitHub Pages. Follow-up docs describe live-only filtering and label the retained JPEG as an earlier staged preview. |
| Documentation delivery | Delegation policy and next steps committed and pushed as `16f32f1`; remote SHA verified. README screenshot and public image rechecked. |
| Personal vault | Stuntman page, index/hot/log, and graph-refresh lesson updated; Markdown-aware helper refreshed graph JSON/HTML/canvas. Existing scheduled graph job reports exit 78 and needs a separate repair. |

Recommended next: implement runtime delegation policy using the working direct
OpenCode route. Add the user's video when provided. WSL validation and an isolated
OmniRoute trial are optional future work. No further Floor redesign is queued. Future
changes meant for installed copies need a manifest version bump in both
`.claude-plugin/plugin.json` and `.codex-plugin/plugin.json`.

Earlier post-push audit: no tracked changes remained. Three preserved, pre-existing
untracked duplicate files cause the Stop hook to repeat its memory warning after
commits; this does not indicate missing implementation or memory updates.

## Built

**v0.13.0 release baseline** — eight skills for Claude Code and Codex, shared helpers, project
memory, and a local agent board.

- **Codex compatibility:** native manifest and marketplace, CLI installation,
  eight host-aware skills, AGENTS.md memory, optional shared Stop hook,
  snapshot-only quota probe, and native launch phases.
- **`/floor`:** Claude/Codex session hooks plus Stuntman worker events, grouped
  by project with host labels and the expressive Vexel atlas. Transcript
  drawer, real child IDs, overlapping tool calls, concurrent log rotation,
  worker failure state, keyboard/mobile/reduced-motion support. Prompting
  requires an idle/done foreground TUI in tmux and verified process identity;
  other sessions are view-only. Origin/token/size checks protect local input.
- **Release-baseline validation (2026-09-05):** 31 offline tests, plugin/skill validators, and shell checks
  pass. Fresh Codex discovery finds eight enabled skills with no load errors.
  Browser checks pass at desktop, 390px, and 320px widths, including keyboard,
  drafts, failed sends, reduced motion, escaping, and empty/reconnect states.
  Live Codex hook delivery awaits the user’s hook trust in a new session.

- **`/usages`** (`skills/usages`, `bin/usages`) — **v0.12.0:** one board for
  every stunt double's usage + limits, all zero-token: Claude 5h/7d live (via
  `bin/window`), Codex 5h/weekly from its last session snapshot in
  `~/.codex/sessions/` (expired windows shown as ~0%), DeepSeek balance live
  (opencode's stored key), agy/muse honestly n/a (neither exposes usage
  locally — verified). `--json` and a cached `--statusline` mode (300s TTL,
  fails silent); the user's `~/.claude/statusline-command.sh` now appends the
  `🎬` worker segment.

- **`/delegate`** (`skills/delegate`, `bin/stunt`) — plan with Claude, execute
  with a cheap worker (Claude-via-proxy, `opencode`, `codex`, `agy`, or
  `muse`), review with Claude. **v0.9.0:** added `codex` as a third backend
  (OpenAI's Codex CLI, no proxy, reuses the user's own `codex login`) — same
  plan/execute/review/iterate contract as the other two, smoke-tested live
  end-to-end. **v0.10.0:** added `agy` (Google's Antigravity CLI) as a fourth
  backend — no proxy, reuses the user's Antigravity subscription; roster spans
  Gemini 3.x, Claude Sonnet/Opus 4.6, and GPT-OSS (`agy models`). Smoke-tested
  live end-to-end. **v0.11.0:** added `muse` (Meta's Muse Code CLI) as a fifth
  backend — no proxy, reuses the user's `muse login`; approval off, OS sandbox
  on; no usage data in its event stream (reports zeros). Smoke-tested live
  end-to-end. Grok + Kimi documented as opencode-backend routes (`xai/…` /
  `moonshotai/…` with a key) — no new code needed.
- **`/relay`** (`skills/relay`, `bin/window`) — read the 5-hour usage window via
  a zero-token OAuth probe and span the rate-limit gap.
- **`/scaffold`** (`skills/scaffold`, `bin/scaffold`) — stand up the project-memory
  system: the `CLAUDE.md` contract + four living docs — `HANDOFF.md` (baton),
  `STATUS.md` (board), `SPEC.md` (contract), `STRATEGY.md` (honest why).
- **`/handoff`** (`skills/handoff`) — resume a scaffolded project by reading its
  living docs, then continue.
- **`/wiki`** (`skills/wiki`, `bin/wiki`) — scaffold an LLM-wiki "second brain" for
  a folder of projects (or a single project) in one shot: vault skeleton + a note
  per project from its README/code + a graphify knowledge graph + the graphify MCP
  wired for cross-project recall. Auto-detects single vs folder mode; idempotent.
  **v0.8.2:** vaults now scaffold with `.graphifyignore` (nav pages excluded from
  the graph — they god-node everything) + `wiki/log.md`, and notes follow OKF v0.1
  (`type:` + `description:` frontmatter) — lessons from the laghari-vault rebuild.
- **`/launch`** (`skills/launch` — `SKILL.md` + `launch-workflow.js`) — product
  launch strategist. Fans out a multi-agent `Workflow` (cited competitor research →
  pricing + positioning + week-by-week playbook → adversarial feasibility/market
  critics → one compiled Product Success Overview, markdown + HTML). Fully
  `args`-parameterized so the one script serves any product. Born from a real
  Adversaria launch plan (~1.6M tokens, 20 agents); **validated end-to-end on a
  second product (MIQ-Agentic) — the smoke test caught + fixed an args-as-JSON-string bug (v0.8.1).**
- **Stop hook** (`hooks/handoff-guard.sh` + `hooks/hooks.json`) — in scaffolded
  projects only, nudges once if code changed but `HANDOFF.md`/`STATUS.md` didn't.
  **v0.9.1:** also flags a matching vault project page more than 7 days behind
  the latest commit, including on clean trees, throttled to once per day.
  Fails open; never touches non-scaffolded projects.

Docs: `README.md`, `docs/how-it-works.md`, landing page `docs/index.html`
(sections: how → results → relay → handoff → install). `install.sh` installs all
four skills + three `bin/` tools. Live on GitHub (`mhlaghari/stuntman`) + Pages.

## In progress

- **v2 = "Film Crew" — build started** (new repo `../film-crew/` with its own living docs; **scaffold +
  router v1 + SSE** shipped, router committed). A standalone multi-model agent crew
  (new repo; stuntman as a part): CEO = human → managers Opus[subscription] / DeepSeek Pro / GLM[API]
  → workers DeepSeek Flash[API] / Qwen[local]. Own two-bucket router (**no fcc dependency**); council
  debates a `spec.md` → CEO approves → workers build (visible) → elites verify + test. **Validated by a
  live bake-off** (`../film-crew-bench/RESULTS.md`): agentic harness beats one-shot truncation;
  verify→fix converges cheap workers; economics = free-gate-iterate + Opus-once, "pick the worker that
  lands close." Reuse `my-agents` (BYO-key server + SSE board). Build is now well advanced — 4-skill
  orchestrator + web board + BYO-key + render-gate — and **this session the `claude -p` process leak was
  fixed** via a new `anthropic-oauth` provider (Opus → OAuth token → Anthropic API, no CLI / MCP spawns;
  committed in film-crew `e1b9e8c`). See `../film-crew/STATUS.md` for the live board.

## Planned

- **`/floor` follow-ups:** real son/daughter Vexel rigs (user drives likeness;
  same rig format as `laghari-vexel/assets/avatar-rig`); optional server auto-start.
- **NEW build candidate — a `/launch`-adjacent ideation command** ("what should I make?"): propose
  buildable ideas grounded in the user's own projects (graphify vault / `my-agents` graph), each with a
  one-paragraph plan + an adversarial **"roast"** pass so only survivors surface. Bookends `/launch`
  (idea-in vs ship-out); reuses the proven multi-agent `Workflow`. Working name `/forge` / `/ideate`.
  Scope next session.
- Exercise `/relay` through a real capped → reset cycle (never run live end-to-end).
- Add CI for the offline Python test suite.
- The Stop hook ships with the plugin route only; the `install.sh` route doesn't
  wire it into `~/.claude/settings.json` yet.

## Blockers

- _(none)_

## Last updated

2026-12-14 — Stunterm window slice 2, task 6 in the working tree
(uncommitted): "+ New terminal" button (folder picker → `terminal.run`),
row labels fall back to program + address, `stunterm/README.md`.

2026-12-14 — Stunterm issues slice 1: move rules, SQLite store, project identity
and the `stunt issue` CLI committed on `feat/stunterm-issues` (tasks 1–4)
(`bin/stunt`/`stunt.cmd` routing, install.sh, docs).
Nothing pushed; `install.sh` not run. 23 tests pass on Windows. See HANDOFF.

2026-10-08 — Delegate skill gained the token-discipline rules; owner's default
workers are now a list (`STUNTMAN_WORKER_ORDER`). Released in 0.14.0.

2026-10-07 — Scaffold now writes a reply-style block and bounded-snapshot
rules for `HANDOFF.md` / `STATUS.md`. Released in 0.14.0.

2026-09-17 — Diagnostic session, no code changed. Traced why Codex ran out of
tokens while "only" planning and delegating: it was not the planning. The lead
emitted 327k output tokens and paid 67.7M input, because every turn resends the
whole context and orchestration is turn-heavy — 57 of its worker calls were
empty polls. Workers have the identical cost shape (Opus: 36.9M cache-read for
58.7k output in one call). Screenshots were ruled out as a cause: ~14k tokens
total, despite being 79% of the rollout by bytes. Two hand-opened Codex leads
were sharing one quota. Adversaria workers completed unsupervised and remain
unverified. Fix order: block instead of poll, gate instead of inspect, cap
worker turns, one lead per quota. See HANDOFF and STRATEGY.

2026-09-16 — Codex resumed the saved local harness experiment through the
installed delegate skill. Fresh Qwen run requested medium effort; first pass
passed the saved gate but failed host Retina checks. One same-session worker
correction fixed the coordinate bug; host verified both gates and the final
screenshot, with no implementation takeover. Total worker calls 18m 44s,
21,844 output tokens, $0 reported local inference. No medium-effort speedup
demonstrated. Swift model comparison and reusable engine are still pending;
see the newest HANDOFF entry and experiment report. No commit or release.

2026-09-16 — Harness test passed end to end: local `qwen3.8:27b-mlx` (64k
variant) built "Orbit Lab" through `stunt`→opencode→Ollama at $0, gated by a
headless render + physics-number + arc-pixel check; one worker feedback round
fixed 2/3 items and deflected on the third (unit bug), which the lead fixed in
one line. Route needs no new backend code; the `/harness` engine (gate runner,
bounded retries, escalation record) is the remaining work. Artifacts committed
under `experiments/harness/orbit-lab/`. Rebased onto the 09-14 Windows-session
release (v0.13.1) and bumped both manifests to **v0.13.2** so the scaffold
skill change reaches installs. Tomorrow: Hugging Face variant survey of the
candidate workers, worker A/B, more harness tasks. See HANDOFF.

2026-09-15 — Scaffold SKILL.md: infer and draft a README when a project has
none. Stop hook misfired on four read-only turns (reads whole-tree status, not
session delta) — detector fix proposed, not built. User set a tiered delegation
direction (leads plan-only; free workers first; paid Opus/Sol on gated failure)
and vault-as-#1; see HANDOFF. Re-found the `import fcntl` Windows crash on this
checkout (already fixed upstream in v0.13.1), weak spawn-time sub-agent events
(3 starts / 78 stops), and two installed-but-unwired CLIs (`gemini`, `cursor-agent`).

2026-09-14 — v0.13.1: the new Floor never reached installs because the manifest
version stayed 0.13.0, and today's `main` crashed on Windows (`import fcntl`; the
hook swallowed it silently). Cherry-picked the Windows floor fix onto `main`, made
roster writes keep CRLF line endings (two new tests), bumped both manifests.
Windows run: 29 passed, 2 skipped, 21 harness-only failures (was: collection error).

2026-09-14 — Removed Demo World; added independent status visibility toggles and
Show all reset alongside project filtering. One OpenCode/Muse review round fixed
project retention during empty snapshots. Host verification: 108 checks and Safari
interaction review passed. Project docs and screenshot captions reflect the change.

2026-09-14 — Approved Floor, scaffold roster, runtime review, and screenshot
published to main and the existing website. Delivery validation: 94 checks pass.
Delegation-policy documentation subsequently pushed as `16f32f1`; automatic
runtime routing remains planned. Post-push memory audit corrected this older
uncommitted-status entry and recorded the duplicate-file hook warning.

2026-09-05 — Combined Codex host support and the completed floor draft in v0.13.0.


2026-08-31 (night, round 2) — **the floor became interactive**: 💬 last-words on every card, click →
conversation drawer (transcript tail), prompt box that types into tmux-hosted sessions for real
(verified live: board → send-keys → TUI → reply back in the drawer). Vexel expressive v2 atlas
dropped in (guitar/rock animations, same geometry). Non-tmux sessions = view-only, said honestly.

2026-08-31 (night) — **v0.13.0 (uncommitted): `/floor`, the eighth command** — the agent floor:
every Claude Code session on the machine as a live Laghari Vexel avatar (working / thinking /
waving-needs-you / done / silent), rooms per project, Task sub-agents as son/daughter placeholders.
Hooks wired machine-wide (`floor --wire-hooks`, settings.json backed up), zero-token, view-only by
design. Inherits Munder Difflin's event-plane ideology; avoids its non-commercial LimeZu assets by
using the user's own Vexel rig. Smoke-tested live with real hooks + Playwright-verified rendering.

2026-08-29 (night, later) — README "What's what" section added (the moving-parts cast table) —
delegated to Gemini via the agy backend as a live dogfood of `/delegate` (verbatim insertion,
15+/0−, verification passed, zero iterations).

2026-08-29 (night) — **README + website revamp for v0.12.0 reality.** README: intro/diagram/table/
"The trick" now tell the five-backend story (incl. the vendor-CLI convergence trick), install.sh copy
list corrected, and `/usages` got its own section (sample board + freshness story + statusline).
Website (`docs/index.html`): hero + meta description mention Codex/Antigravity/Muse, step chips list
all five doubles, commands section is now "Seven commands, one crew" with a `/usages` card, and the
`/delegate` card names all five backends. `marketplace.json` description now covers all seven commands
(closes the long-standing Planned item).

2026-08-29 (evening) — **v0.12.0**: added `/usages`, the seventh command — one zero-token board for
every stunt double's usage + limits. `bin/usages`: Claude live (reuses `bin/window`), Codex from the
newest `rate_limits` snapshot in `~/.codex/sessions/` (primary=5h, secondary=weekly, plan type; windows
whose reset passed since the snapshot report ~0%), DeepSeek balance live via opencode's stored key,
agy + muse honestly n/a (Antigravity keeps quota server-side — verified `quota_manager` logs but no
local persistence; Muse's event stream carries no usage). Modes: pretty board / `--json` /
`--statusline` (compact `CX 23%/5h 4%/wk · DS $0.89` segment, 300s cache at
`~/.stuntman/usages-cache.txt`, prints nothing on failure). Wired into the user's
`~/.claude/statusline-command.sh` (🎬 segment appended via printf args — worker %s are data, not
format; original backed up as `.bak-pre-stuntman`). New `skills/usages/SKILL.md`; install.sh copies
both; README command table row. plugin.json 0.11.0→0.12.0.

2026-08-29 (later) — **v0.11.0**: `/delegate` gained a fifth backend, `muse` (Meta's Muse Code CLI).
`bin/stunt` dispatches to `muse exec --json --approval-mode never` (exec) / the same plus
`--session-id <id>` (resume — plain `muse resume` is TUI-only), normalizing the JSONL event stream
(session id from `stream{kind:"session"}`, result + error from the `run.terminal.*` event) to the
shared shape. Muse emits no token usage → zeros; `cost_usd` 0 (flat Meta-account billing). Approval
off but muse's OS sandbox stays ON (codex-style profile); writes land in the cwd with no extra flag.
Smoke-tested live end-to-end through `bin/stunt` (exec wrote a file; resume applied review feedback in
the same session). Grok/Kimi: no dedicated CLIs installed — documented as opencode-backend routes
(`xai/…` / `moonshotai/…` after `opencode auth login`). SKILL.md / README (Route E + Grok-Kimi note +
FAQ) / how-it-works updated. plugin.json 0.10.0→0.11.0 + muse/meta/grok/kimi keywords.

2026-08-29 — **v0.10.0**: `/delegate` gained a fourth backend, `agy` (Google's Antigravity CLI).
`bin/stunt` dispatches to `agy -p … --output-format json --dangerously-skip-permissions --add-dir
"$PWD" --print-timeout 30m` (exec) / the same plus `--conversation <id>` (resume), normalizing agy's
single-line JSON (`conversation_id`/`response`/`status`; `output_tokens` already includes thinking) to
the shared `{backend, session_id, result, is_error, usage, cost_usd}` shape — `cost_usd` is always `0`
(flat Antigravity subscription, like codex). Two gotchas baked into the wrapper: `--add-dir "$PWD"` is
load-bearing (agy otherwise edits `~/.gemini/antigravity-cli/scratch`, not the project) and the default
5m print timeout is lifted to 30m. Smoke-tested live end-to-end through `bin/stunt` (exec wrote a file
with model pin `gemini-3.7-flash-high`; resume applied review feedback in the same conversation).
`skills/delegate/SKILL.md`, `README.md`, `docs/how-it-works.md` updated. plugin.json 0.9.1→0.10.0.

2026-08-25 — **v0.9.1**: added the fail-open vault-staleness nudge to the Stop hook and `/handoff`
read-back; project pages over 7 days behind the latest commit now prompt a once-daily `/vault` refresh.

2026-08-11 — **v0.9.0**: `/delegate` gained a third backend, `codex` (OpenAI's Codex CLI). `bin/stunt`
now dispatches to `codex exec --json --skip-git-repo-check -s workspace-write` / `codex exec resume`,
normalizing its JSONL event stream (thread.started/item.completed/turn.completed) to the same
`{backend, session_id, result, is_error, usage, cost_usd}` shape as claude/opencode — `cost_usd` is
always `0` since Codex bills via flat ChatGPT/API subscription, not a metered rate. No isolated config
dir needed (unlike the `claude` backend's fcc-proxy identity): codex reuses the user's real `codex
login`. Smoke-tested live (not just syntax-checked) — exec wrote a file, resume with review feedback
correctly rewrote it, same session id both times. `skills/delegate/SKILL.md`, `README.md`,
`docs/how-it-works.md` updated to document the new route. plugin.json 0.8.2→0.9.0.

2026-07-03 — **v0.8.2**: `/wiki` graph-hygiene + OKF upgrade. `bin/wiki` scaffolds `.graphifyignore` (nav pages excluded from every graphify build — they god-node the graph into a hairball; lesson from the laghari-vault rebuild, Wiki Index alone had 52 edges) + `wiki/log.md` (OKF §7 history); embedded schema + SKILL.md now require OKF v0.1 frontmatter (`type:` + one-line `description:`) and kebab-case link targets (Title-Case links = ghost nodes). Smoke-tested (folder mode, idempotent). plugin.json 0.8.1→0.8.2.

2026-06-29 (night) — **Film Crew `claude -p` leak fixed** (new `anthropic-oauth` provider: Opus → OAuth token → Anthropic API, no CLI / MCP spawns; committed in film-crew `e1b9e8c`). **stuntman 6-vs-4 resolved → keep all 6.** New build candidate captured: a `/launch`-adjacent ideation/"roast" command (`/forge`). Session closed.

2026-06-29 (later) — **Film Crew build started**: scaffolded the new repo (`../film-crew/`, own living docs) + router v1 (OpenAI-compatible roster routing; Opus via `claude` CLI / others API/local; commits `f803933`, `a468c0f`) + SSE streaming (uncommitted). Tested end-to-end.

2026-06-29 (late) — **bake-off validated v2 / Film Crew** (`../film-crew-bench/RESULTS.md`): one-shot truncates on cheap models; agentic harness + verify→fix fixes it (Flash converged, local 35B oscillated); all 3 coded real physics; economics = free-gate-iterate + Opus-once + "pick the worker that lands close." Design principles locked; ready to scaffold film-crew.
2026-06-29 — repo audit + **v2 pivot decision** (standalone multi-model agent crew; reuse `my-agents`; council + cheap/local worker team; drop fcc dependency). No code shipped — 3 questions open before building. Added `.gitignore` (`.claude/` was tripping the Stop hook).

2026-06-27 — **v0.8.1**: smoke-tested `/launch` end-to-end on a second product (MIQ-Agentic) — and it caught a real bug. The Workflow runtime delivers `args` to the script as a **JSON string**, so `args.competitors` was `undefined`, the script fell back to defaults, and the brief-less agents grounded on the ambient repo → it produced an *Adversaria* plan in the wrong folder. Fixed in `launch-workflow.js`: `JSON.parse` args + a fail-fast guard if the brief is empty. Re-ran clean: 20 agents, a correct MIQ-Agentic plan written to the MIQ repo. plugin.json 0.8.0→0.8.1.

2026-06-27 — **v0.8.0**: added `/launch` (product-launch strategist — multi-agent competitor research + pricing + launch playbook → Product Success Overview). New `skills/launch/` (SKILL.md + parameterized `launch-workflow.js`, syntax-checked); `install.sh` copies the dir (first skill with a sidecar file); README command table + new "From a blank page to a launch plan" section; landing-page `#commands` now six cards ("Six commands, one crew"); plugin.json 0.7.0→0.8.0 + keywords.
2026-06-27 — added a **Commands overview** (README table + landing-page `#commands` section); all five slash commands now listed at a glance.
2026-06-26 — **v0.7.0**: added `/wiki` (LLM-wiki second brain + graphify + MCP); scaffolder smoke-tested (single/folder/idempotent); README / how-it-works / install.sh updated. Landing-page card pending.
2026-06-19 — shipped the living-document system + Stop hook (v0.6.0).
