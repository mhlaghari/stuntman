---
name: scaffold
description: Set up Stuntman project memory in AGENTS.md for Codex, CLAUDE.md for Claude Code, or both. Create and populate HANDOFF, STATUS, SPEC, and STRATEGY without clobbering existing content. Use when asked to scaffold project memory or set up handoff/status docs.
---

# stuntman: scaffold — stand up the project-memory system

`/delegate` saves cost, `/relay` survives the rate limit; `scaffold` + `handoff`
make a project **document and resume itself** across sessions. This command is
the one-time **setup**; `/handoff` is the per-session **resume**.

## The scaffolder

Read [host and tool setup](../runtime.md). Set `STUNTMAN_HOST` to `codex` in
Codex or `claude` in Claude Code; use `both` when the user requests both hosts.

```bash
SCAFFOLD="$STUNTMAN_ROOT/bin/scaffold"
"$SCAFFOLD" --host "$STUNTMAN_HOST"
```

Idempotent and non-destructive. It:
- writes a contract block (`<!-- stuntman:scaffold:start … end -->`) into
  the host's instruction file (`AGENTS.md`, `CLAUDE.md`, or both) — created if absent, appended if present, skipped if already there
  (recognizes the pre-0.5 `stuntman:handoff` marker too). Never rewrites
  existing memory or user-owned content.
- appends a reply-style block (`<!-- stuntman:style:start … end -->`) to the
  same instruction file(s) — plain, short answers: answer first, five short
  sentences or fewer, one next step. Written once, so edits inside the block
  persist. To opt out, empty the block but keep its markers.
- creates the living docs it references — `HANDOFF.md` (the session baton),
  `STATUS.md` (the board), `SPEC.md` (the contract), `STRATEGY.md` (the honest
  why) — each only if missing. Each self-declares as a living doc. `HANDOFF.md`
  and `STATUS.md` are snapshots, not logs: each session rewrites them (under 80
  and 120 lines) and moves anything older to `docs/handoff-archive.md`.
- writes a capabilities block (`<!-- stuntman:capabilities:start … end -->`) to
  the same instruction file(s), once, and creates `CAPABILITIES.md` if missing:
  a table of what the project can already do (capability, app, state, proof
  path, blocked on, checked date). The block tells every session to read a row
  and grep its paths before saying something is missing. It is a separate block
  so projects scaffolded earlier gain it on a rerun.
- appends or refreshes a managed agent roster block
  (`<!-- stuntman:agents:start … end -->`) in the same instruction file(s) —
  one full inventory snapshot shared by every selected host. Rerunning
  refreshes only that block; memory content is untouched, and user overrides
  persist outside the block. The roster states role preferences — Fable in
  Claude Code and Astra/GPT in Codex for spec writing and review, everything
  else executing through `stunt` — which are preferences, not availability or
  login proof. Installed means the CLI is on `PATH`, not that it is
  authenticated. Discovery runs `opencode models` / `agy models` with a short
  timeout and reads the local Codex model cache; it makes no model inference
  calls. Refreshing the snapshot never installs or configures models.

## What to do

1. **Confirm the project root** — run from the repo root (git root:
   `git rev-parse --show-toplevel`).
2. **Run the scaffolder** and show the user its output.
3. **Populate the docs from reality.** The stubs are living-doc skeletons — fill
   them in now so the system is useful immediately, by examining the project (its
   `README.md`, structure, recent `git log`):
   - **`SPEC.md`** — the contract: a one-paragraph **Vision**, the load-bearing
     **Principles**, **Scope** (in / out), **Commands** (exact build / test / run
     commands — run them or read them from the project's scripts, never guess),
     **Boundaries** (always / ask first / never), **Success criteria** (conditions
     a command or a person can check), **Open decisions**. Draft from what the
     project clearly is; flag guesses for the user.
   - **`STRATEGY.md`** — the honest **Bottom line**, **Assessment**, **Direction**.
     The critical version, not a pitch. If you can't assess honestly yet, say what
     you'd need to.
   - **`STATUS.md`** — the board: **Built** / **In progress** / **Planned** / **Blockers**.
   - **`CAPABILITIES.md`** — one row per capability: integrations, engines,
     tools, screens, apps. State is one of `live`, `built`, `partial`, `spec`,
     `none`, `off`. Every row needs a proof path that exists (grep for it, never
     guess) and a `Checked` date. At most 60 rows; no history or plans. Then run
     `python3 "${CLAUDE_PLUGIN_ROOT}/bin/capcheck"` and fix what it reports.
   - **`HANDOFF.md`** — the baton: **What changed this session**, **Verified**
     (commands run and their results, what is unverified, committed or not), the
     **Next step**, **Gotchas**, dated.
   Write all of them for a reader with **zero memory** of this session, and set
   each doc's date / changelog. `README.md` is maintained too (refresh when the
   surface changes). Scaffold doesn't *create* one, so if it's missing — a
   brand-new project — infer what's being built from the code, structure, and any
   notes, then draft a README that states the purpose, how to run it, and the
   conventions the project should follow (best practices for its stack). Flag
   guesses for the user.
4. **Report**: the system is active. Every future session now reads
   `HANDOFF.md` / `STATUS.md` first (the instruction lives in the host's instruction file, which
   auto-loads) and updates them before stopping. To resume any time, the user
   runs **`/handoff`** or says **"execute handoff"**.

## Notes

- The contract is **instruction-driven** (the host's instruction file auto-loads, so read-first /
  update-before-stop is always in context), and a **Stop hook** (ships with the
  plugin) backs it up: in scaffolded projects only, if the session changed code
  but didn't update `HANDOFF.md` / `STATUS.md`, it nudges once before the turn
  ends. It fails open and never touches non-scaffolded projects. Codex only runs
  the hook after the user trusts it; the memory workflow does not require it.
- **Self-contained**: no dependency on an external `/checkpoint` skill or memory
  system — just the host's instruction file + the living docs. (If the user already runs a
  `/checkpoint` that maintains `STATUS.md`, it stays compatible — same file.)
- Pairs with `/relay`: when a long run pauses at the 5-hour cap, `HANDOFF.md` is
  the human-readable state the next session resumes from.
