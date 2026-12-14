# Board file and handoffs (agent pickup)

**Goal:** agents find their work and the last handoff inside the project folder.

**Owner decisions (14 Dec 2026):** the board is written into each project folder; it stays on this PC (not committed); agents may take only cards the owner put in Todo; only the owner marks Done.

**Changes (all in `bin/stuntman_issues.py` and `bin/stuntman_issue_rules.py`; the CLI stays the only writer):**

- After any change, write `<project root>/.stuntman/board.md` (In progress, Todo, In review, with each card's last handoff), plus `.stuntman/.gitignore` containing `*`. A write failure never fails the command.
- `next [--agent NAME]`: your own In progress card first (to resume), else the top Todo card that is unassigned or yours.
- `take ID [--agent NAME]`: Todo to In progress, atomically.
- `handoff [ID] -m TEXT`: a note for whoever continues.
- `setup`: owner only; a managed block in the project's `CLAUDE.md` and `AGENTS.md` telling agents the above.

**Review Focus:** two agents taking one card; a missing or read-only project folder; existing `CLAUDE.md` content and line endings kept; `setup` run twice; text with newlines or Arabic in a card.
