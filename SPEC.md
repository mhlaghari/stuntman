# SPEC

_The product contract — a **living doc**. What stuntman is and where it's going
(`CLAUDE.md` covers the current code; this covers the destination). Every session
reads this first; keep it current._

## Vision

A Claude Code and Codex plugin that lets long, autonomous work survive the three boundaries
that normally kill it — **cost**, the **rate limit**, and **context** — by
splitting each so the orchestrator model in the current host does only what
needs intelligence and cheap or automatic mechanisms carry the rest.

## Principles (load-bearing — do not violate)

1. **The host plans and reviews; a selected worker executes.** Never spend subscription
   tokens on mechanical typing — that's the worker's job (`/delegate`).
2. **Specs leave the worker zero decisions.** Weak models executing great
   instructions beat strong models executing vague ones.
3. **The host trusts nothing it didn't verify.** Review reads the diff and re-runs
   the verification itself.
4. **Read your own meter, spend nothing doing it.** `/relay`'s probe hits the same
   endpoint `/usage` uses in Claude Code, or reads local Codex quota snapshots.
   Never represent a snapshot as live quota or promise a reset gives fresh capacity.
5. **The project carries its own memory.** `/scaffold` + `/handoff` make the docs
   the source of truth across sessions; a session resumes from `HANDOFF.md`, not chat.
6. **Idempotent, never-clobber, fail-open.** Setup tools and hooks must be safe to
   re-run and must never trap the user or destroy their files.

## Scope

- **In:** eight skills (`delegate`, `relay`, `scaffold`, `handoff`, `wiki`,
  `launch`, `usages`, `floor`), shared `bin/` helpers, both plugin manifests, the optional
  Stop hook, lifecycle recording and the local floor board, the docs + site. `AGENTS.md` is the Codex memory contract; `CLAUDE.md`
  remains the Claude Code contract. The worker backend is independent of the host.
  Stunterm (the desktop app, Windows and macOS) is in scope; its first piece is
  the `stunt issue` tracker (2026-12-14).
- **Out (for now):** hosting the worker proxy itself; non-macOS credential paths
  beyond the `~/.claude/.credentials.json` fallback.

## Floor experience

The local Floor groups real sessions by project in a pixel Dubai rooftop studio.
Retain the user's preferred detailed skyscraper panorama and rooftop bays, with
a single Laghari Labs lightning logo in the header and lagharilabs.com branding.
The header provides project filtering plus status visibility filters (Working
covers running and thinking; plus Needs you, Done, Failed, Idle, Silent, Left,
Other) with a Show all reset and a Showing N of M counter. The board is
live-only with no demo mode. Expressive
Vexels use guitar, rock-sign headbanging, rage, and completion celebrations.
Animation must preserve the agent's actual status. Sound is opt-in, initial and
reconnect snapshots are silent, and motion respects pause/reduced-motion settings.
Conversation viewing and prompting retain the existing local trust boundaries.

## Agent roles and portable memory

Scaffolded host instructions include a managed roster of all five worker backends
and bounded model discovery. Fable and GPT/Astra are preferred spec writers and
reviewers; other models execute. User overrides win. A catalog is a snapshot,
not an entitlement or price promise, and scaffold must never switch the active
host or silently choose a paid fallback. Refresh only Stuntman's own roster block;
preserve user instructions and memory documents.

**Planned execution policy:** one Fable/Astra lead plans, writes acceptance
criteria, and reviews; workers handle routine exploration, implementation, tests,
and documentation. Add worker selection, bounded retries, approved fallback
choices, and explicit escalation reasons within Stuntman's execution path.
Lead-model implementation is reserved for exceptionally hard work. `bin/stunt`
now enforces a per-run timeout, one JSON line per call, backend validation, a
cost ledger and a read-only `scout` verb (2026-11-15), and refuses a worker whose
model would run on this computer while it is on battery (2026-11-30). Worker selection, retry
counts and escalation are still skill text, not runner code.

Wiki maintenance is agent-driven. Markdown changes require Markdown-aware
extraction and a rebuilt graph, not Graphify's code-only update. Full semantic
extraction adds inferred relationships; a custom vault helper can refresh explicit
frontmatter/wikilink relationships mechanically. The Stop hook reminds;
it does not synchronize vault contents. macOS is verified; native Windows support
and full WSL validation are outside the current delivery.

## Open decisions

- Whether `/scaffold`'s doc set should be tiered (minimal vs full) by project size
  — currently always the full SPEC / STRATEGY / STATUS / HANDOFF set.
- Whether to ship the Stop hook for the non-plugin (`install.sh`) route too.
- Whether scaffold should version its managed blocks and migrate old ones, so
  already-scaffolded projects receive contract fixes — currently an existing
  contract block is left untouched forever.

## v2 direction — "Film Crew" (validated 2026-06-29)

The destination is a **standalone multi-model agent crew** (see `STRATEGY.md`, `HANDOFF.md`, and
`../film-crew-bench/RESULTS.md`), validated by a live bake-off. Load-bearing v2 principles: the worker
self-iterates against a **free deterministic gate** (render + console errors); **Opus enters once** for
judgment + a surgical fix; **pick the cheapest worker that lands _close_**; verify must actually render
(never "tags present"); feedback style scales with worker tier; own the cost accounting (provider rates).

## Changelog

- 2026-12-14 — Stunterm issues slice 2: agent pickup. `stunt issue take/handoff/next` plus owner-only `setup`; every change rewrites `<project root>/.stuntman/board.md` (In progress, Todo, In review, each card's last handoff) so agents find work inside the project folder; a managed block in the project's CLAUDE.md and AGENTS.md tells them how. Only the owner marks Done.
- 2026-12-14 — Stunterm issues slice 1: `stunt issue` — a Linear-style tracker (pure move rules, SQLite store, project identity, CLI) routed from `bin/stunt` (before any backend check) and from the new `bin/stunt.cmd`; `install.sh` ships the helpers. Stunterm (desktop app, Windows and macOS) moves into scope; "a desktop agent launcher" leaves *Out (for now)*.
- 2026-12-11 — `free` worker: rotates free models on OpenCode, Kilo, NVIDIA and OpenRouter through `opencode`, resting a limit until it resets; never selects a paid model; `/free` lists what is free and new.
- 2026-12-02 — Project memory gains `CAPABILITIES.md` (what exists, one row per capability with proof): scaffold writes a stub and a separate capabilities block in the instruction file, `bin/capcheck` checks it, a SessionStart hook prints it, the Stop guard runs capcheck. Reason: an agent skimmed a 97 KB HANDOFF.md and called built features missing. Version 0.18.0.
- 2026-11-30 — `bin/stunt` refuses, at the start of a run, a `claude` or `opencode` worker whose model runs on this computer while macOS reports battery power (`bin/stuntman_power.py`; `STUNTMAN_ON_BATTERY=allow` turns it off). Models on another machine are never refused. Released in 0.17.0.
- 2026-10-20 — `/dispatch`: one dispatcher session prompts each project's agent through new floor verbs (`who`, `send`, `wait`, `spawn`). Sending reuses the floor's tmux guard unchanged. New `dispatch-band` mod: pixel crab crew above the prompt and `@project` routing without a model call.
- 2026-11-15 — 0.16.0: `bin/stunt` gains a guard (`bin/stuntman_guard.py`: timeout, always one JSON line, `~/.stuntman/ledger.jsonl`), backend validation and a read-only `scout` verb. `usages` reads Codex through `codex-window` and shows a passed reset as unknown, not 0% (principle 4). worker-meter finds `usages` on plugin installs. The floor drops any session silent for 6 h. Offline CI added. From the three-model review in `docs/review-2026-11-15.md`.
- 2026-11-15 — 0.16.0, Stuntman TV: `bin/floor-tv on|off` (`/floor tv on|off`), an always-on-top 280x176 Tk window of who needs you (oldest first) and who is working, all projects, from `floor --json` every 3 s. No model calls, no board server, Python + Tk only (GIF sprite strips so Tk 8.5 works). macOS and Windows.
- 2026-10-08 — `/delegate` gains an optional read-only scout step, a quota probe, wait-don't-poll, gate-then-look review, a worker loop cap and a 10-line reply cap. These are the 2026-09-17 delegation-economics fixes, now written into the skill. New `STUNTMAN_WORKER_ORDER` lists several workers so `/delegate` spreads work across them and tries the next worker before the host takes over. It is read by the skill only; no runner code changed.
- 2026-10-07 — Scaffold adds a write-once reply-style block (plain, short answers) and makes `HANDOFF.md` / `STATUS.md` bounded snapshots (80 / 120 lines, older entries archived). The `SPEC.md` stub gains Commands, Boundaries (always / ask first / never) and Success criteria, and the `HANDOFF.md` stub gains Verified — structure borrowed from `spec-driven-development` and `context-engineering` in addyosmani/agent-skills. Existing contract blocks and docs are not migrated.
- 2026-09-16 — Planned execution policy confirmed as a three-tier ladder (leads → free workers → paid second-best); `/harness` planned as a local-worker, full-autonomy profile of the same engine. Scaffold now drafts a README for README-less projects. Harness experiment recorded under `experiments/harness/`.
- 2026-09-14 — Floor is live-only with status/project filters, Show all, and retained sound/animation; demo mode and pose previews removed.
- 2026-09-14 — Recorded the user's delegation-by-default direction and marked runtime routing/retry/escalation controls as planned.
- 2026-09-14 — Clarified custom Markdown-aware vault refresh versus full semantic extraction after syncing the existing personal vault.
- 2026-09-14 — Added scaffolded agent roles/catalog snapshots, clarified wiki graph maintenance and Windows support, and published the approved Floor screenshot in repo/site.
- 2026-09-14 — Recorded the preferred Floor composition, expressive animations, and opt-in sound/demo behavior.
- 2026-09-05 — Added Codex as an orchestrator host; shared skills and independent worker selection, explicit quota/scheduling limits, dual memory contracts.
- 2026-06-29 — v2 "Film Crew" direction validated via the Milky Way bake-off; design principles locked.
- 2026-06-19 — created. The v0.6 four-command shape + load-bearing principles.
- 2026-12-12 — Released 0.19.0: the free worker and the 0.18.0 capabilities file.
- 2026-12-12 — 0.19.1: what the user names (worker or model) beats the default worker and the order; `free` honours `STUNTMAN_MODEL`.
