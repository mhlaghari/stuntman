# STRATEGY

_A **living doc** — the honest version on purpose, not a pitch. Maintain it;
revisit before any big direction call._

## Bottom line (read this first)

- stuntman's real story isn't "use a cheap model" — it's **"make long autonomous
  work survive the boundaries that kill it"** (cost / rate-limit / context). That
  framing is the differentiator; the individual commands are the proof.
- The **moat is harness discipline**, not any single trick: zero-decision specs,
  trust-nothing review, zero-token metering, idempotent never-clobber setup.
- Biggest risk: **scope sprawl** — four commands + a hook + a doc system is a lot
  of surface for a plugin. Each addition must earn the boundary it removes.
- **Corrected 2026-09-17 — the tier ladder priced the wrong thing.** It optimises
  *which* model does the work. The bill is set by `turns x context`, which the
  ladder does not touch and delegation actively worsens: waiting and verifying
  both generate turns, and worker evidence inflates the lead's context. Measured
  on the Adversaria build: 159.9M input tokens against 808k output across lead
  and workers, a 198:1 ratio, with the Codex lead's *own writing* accounting for
  327k of it. A free worker on a 36.9M-token self-testing loop is not free —
  Opus reported $59.86 doing exactly that. **Cheapest-worker-that-lands-close is
  necessary but not sufficient; fewest-turns-smallest-context is the other half,
  and it is the half that ran out.**

## Honest assessment

- **Works, shipped, documented, live** (GitHub + Pages). The `/delegate` benchmark
  (Opus DIY vs the stunt double) is real and favourable.
- **Unproven in the wild:** `/relay` has never run a real capped → reset cycle
  end-to-end; the living-doc system is brand new (v0.6). No external users or tests.
- **macOS-first** assumptions (Keychain for the OAuth token) limit reach; Linux is
  only a fallback path.

## Direction

- Keep strong planners separate from interchangeable executors. Scaffold records
  Fable/GPT-Astra roles and actual CLI catalogs; direct free OpenCode delegation
  works without adding another router. Evaluate OmniRoute only when provider
  failover justifies its configuration and verification cost.
- Next, make worker selection, bounded retries, and explicit escalation part of
  execution. Use one lead per task and send it focused diffs/check results.
  Evaluate a small backup worker pool before expanding provider infrastructure;
  role instructions alone do not enforce the delegation policy.
- Make portability and memory claims precise: vault notes are agent-maintained,
  graph refresh must handle Markdown, and WSL needs a real end-to-end validation before
  declaring Windows support. See `docs/runtime-review.md`.

- Keep `/floor` useful for supervising real work: clear project grouping, visible
  attention states, expressive Vexels, optional sound cues, and status visibility
  filters with Show all for hiding/restoring Done, Working, and other groups.
  The September 14 visual review favored the earlier detailed Dubai skyline and
  rooftop layout; preserve that choice in future polish. The board is live-only
  with no demo mode.

- Support Claude Code and Codex through the same eight skills and worker wrapper.
  Host-specific memory files and quota/scheduling capabilities are explicit;
  avoid duplicating the product into separate implementations.

- **v2 = "Film Crew"** (validated 2026-06-29 via the `../film-crew-bench` bake-off): a standalone
  multi-model agent crew, fcc-independent. The moat shifts from "use a cheap model" to **"a free
  deterministic gate does the iteration; Opus does judgment once"** — and *pick the cheapest worker
  that lands close*, not the cheapest worker. See `../film-crew-bench/RESULTS.md`.
- **Turn discipline is now a first-class harness rule (2026-09-17).** Leads block
  on worker PIDs instead of polling; gates return a verdict plus numbers and the
  lead opens artifacts only on failure; worker iteration counts are bounded and
  verification is external to the worker; one lead per quota. The Orbit Lab run
  ($0, gate-verified) and the Adversaria build (quota exhaustion, no UI gate) are
  the same engine differing only on this — it is the variable that decides
  whether delegation pays for itself.
- **Tier ladder (confirmed 2026-09-16, amended 2026-09-17):** Fable/Astra plan, spec, debate,
  spawn, review; free workers (local models, opencode free routes, gemini,
  agy, muse, non-Astra codex) implement first; paid second-best (Opus/Sonnet,
  Sol/Terra/Luna) only after bounded, gated failure with a recorded reason.
  `/harness` = the same engine with a local worker pinned and full autonomy —
  a profile, not a new engine. First proof: a local 27B built a gated,
  physics-correct app for $0 with one lead fix (`experiments/harness/`).
- Prove the loops on real work before adding a fifth command — depth over breadth.
- Lean into the "survives every boundary" narrative across the README + site.
- Add a smoke-test CI before the surface grows further.

## Open questions / to revisit

- Who is the user — solo builders running long autonomous sessions, or teams?
- Is the Stop-hook nudge the right default, or too opinionated for some projects?
- Does the doc system want a tiered (minimal / full) mode for tiny repos?

## Changelog
- 2026-11-15 — A three-model review (Fable, Astra, Argon) agreed the turn-discipline rules lived only in skill text. First enforcement moved into the runner (timeout, one-JSON contract, ledger, read-only scout) and smoke-test CI was added. Next direction candidate: Stuntman TV, an always-on-top window showing who needs you across projects.
- 2026-09-17 — Amended the tier ladder: model choice is only half the cost model. `turns x context` governs leads and workers alike, and delegation raises it. Added turn discipline (block don't poll, gate don't inspect, cap worker turns, one lead per quota) as a direction item after Codex exhausted its weekly quota mid-build.
- 2026-09-16 — Confirmed the tier ladder (leads plan-only, free workers first, paid on gated failure); `/harness` framed as a profile of the delegate engine; first local-27B harness run passed its gate at $0.
- 2026-09-14 — Floor is live-only: demo mode removed, status/project filters with Show all retained alongside sound and animation.
- 2026-09-14 — Recommended runtime delegation policy as the next development task; direct OpenCode first, OmniRoute conditional on a provider-failover need.
- 2026-09-14 — Personal-vault sync confirmed that custom mechanical Markdown graph refresh can coexist with semantic extraction; scheduled automation needs separate health verification.
- 2026-09-14 — Runtime review implemented managed scaffold rosters, exercised a free OpenCode worker, corrected wiki refresh instructions, and documented optional OmniRoute/WSL follow-ups.
- 2026-09-14 — Floor polish validated through delegated implementation, host review, and user visual feedback; retained the preferred rooftop composition.
- 2026-09-05 — Added Codex host compatibility while retaining Claude Code support; shared workflows with capability-aware execution.
- 2026-06-29 — v2 "Film Crew" direction validated via the bake-off; "free gate iterates, Opus judges once" is the new moat.
- 2026-06-19 — created. Honest read at v0.6 (four commands + the living-doc system).
