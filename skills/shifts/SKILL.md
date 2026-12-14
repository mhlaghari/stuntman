---
name: shifts
description: Run a big task as a relay. Split it into small tasks; a fresh worker with no memory does each one, reads the handoff the last one left, and writes one for the next. Use for long builds that overflow one session, or when the user asks for shifts, a looped build, or step-by-step handoffs between workers.
---

# Stuntman shifts

One worker works the day, the next works the night. Between them: a written brief
of what is done and what is left. No shift needs the earlier conversation.

Read [host setup](../runtime.md). The runner is `"$STUNTMAN_ROOT/bin/shifts"`.

## Files in the work folder

| File | Written by | Holds |
|---|---|---|
| `BRIEF.md` | you (host) | the goal, the rules, the quality bar |
| `tasks.json` | planning shift, you review | small ordered tasks: `id`, `title`, `do`, `done_when` |
| `HANDOFF.md` | each shift, rewritten | what exists, what to keep, what is next, traps (under 8 KB) |
| `SHIFTS.md` | the host runner | which task passed or failed, and why |

## Steps

1. Make a work folder (a copy, never a live tree) and write `BRIEF.md`.
2. `shifts plan <folder>`. Read `tasks.json` and fix weak tasks: each needs a
   "done when" you could check yourself.
3. Write a check script **outside** the folder, so a worker cannot edit it.
   `--check` runs after every shift and must accept half-built work (syntax,
   banned code, tests that already exist). `--final-check` is the strict one.
4. `shifts run <folder> --check "<cmd>" --final-check "<cmd>"` in the background.
5. When it stops, read `SHIFTS.md`, then review the result yourself. Running the
   same command again continues at the first task that has not passed.

## Rules

- Each shift is a new session. Never add `--continue` to the worker.
- A shift passes only when it exits cleanly, the host check passes and
  `HANDOFF.md` changed. A worker saying "done" counts for nothing.
- The default worker is `llh worker -p`. `--worker "<command>"` takes any CLI that
  accepts the prompt as its last argument. The worker's own sandbox still applies.
- If a task fails every try, split it into smaller tasks; do not just raise `--tries`.
  After changing `tasks.json`, delete `.stuntman/shifts.json` to reload it.
