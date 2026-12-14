# Stunterm Issue Board (slice 4, first part) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** A board in the Stunterm window showing the owner's `stunt issue` items as columns, with create, move, edit, comment and delete.

**Architecture:** `bin/stuntman_issues.py` stays the only writer. The main process runs it with `execFile` (never a shell) as the owner and reads its `--json`. The sandboxed renderer sends structured requests; main validates them.

**Spec:** `docs/superpowers/specs/2026-12-14-agent-cockpit-design.md` sections 6 and 7. Starting an agent from an issue is a later plan; show no Start button.

## Global Constraints

- Branch `feat/stunterm-issues`. Commit only with the owner's authorization.
- Implementers never run `hc`, and never start the app without `STUNTERM_FAKE=1` and a temporary `STUNTERM_HOME`: the owner's real issues and terminals must not change.
- No new dependencies. Renderer: `textContent` only, existing CSP, existing theme variables.
- Colours, sandbox settings and the terminal view stay as they are.

## Review Focus

1. A title or comment that starts with `-`, or has quotes, newlines or Arabic, must be saved exactly (Task 1).
2. Python missing or the database unreadable: the board shows the one-line reason; terminals keep working (Task 1, 2).
3. A change made from a terminal appears on the board without reload (Task 2).
4. An update arriving while the owner types or drags must not throw the input or the drag away (Task 2).
5. Delete always asks first (Task 2).

### Task 1: Issue bridge

**Files:** Modify `bin/stuntman_issues.py`, `tests/test_issues_cli.py`; create `stunterm/src/main/issues.js`, `stunterm/test/issues.test.js`.

**Interfaces — Produces:**
- CLI verb `projects [--json]` (agents may use it): each project `{key, name, root}`.
- `issues.js`: `class Issues { constructor({python, script, env}); list() -> Promise<Issue[]>` (all, including done and cancelled); `projects()`; `show(id) -> Issue & {activity}`; `add({title, project?, folder?, priority, description, assignee, status})`; `move(id, status)`; `edit(id, {title?, description?, priority?, assignee?})`; `comment(id, text)`; `remove(id) }`, plus `pythonCommand(env, platform)`: `STUNTERM_PYTHON`, else `python` on win32, `python3` elsewhere.
- Every call sets `STUNTERM_ACTOR=owner`. A failure rejects with the CLI's one stderr line.
- Values that may start with `-` are passed as `--title=VALUE`, `--message=VALUE`, `-dVALUE`, and the `add` title after `--`.

### Task 2: Board view

**Files:** Create `stunterm/src/renderer/board.js`, `stunterm/src/main/board-model.js`, `stunterm/test/board-model.test.js`; modify `app.js`, `preload.js`, `index.html`, `renderer.js`, `style.css`, `stunterm/README.md`, `HANDOFF.md`, `STATUS.md`.

**Interfaces — Produces:** `columns(issues, projectKey) -> [{status, title, cards[]}]` for Backlog, Todo, In progress, In review, Done (cancelled hidden); within a column: flagged first, then priority urgent, high, medium, low, none, then number.

Screen: the red rail has two buttons, Terminals (`>_`) and Issues (`▦`). Issues hides the terminal sidebar and pane (the terminal stays attached) and shows: a bar with a project filter and `+ New issue`; five columns; cards with id, title, priority, assignee, flag. Drag a card to another column to move it. Right-click a card: Move to ▸, Priority ▸, Assign ▸ (Nobody, claude, codex, opencode, agy), Delete… . Click a card: a right-side panel with editable title and description (saved on blur), the activity list and a comment box; Esc closes it. `+ New issue` opens a form in the panel: title, project (existing issue projects plus the folders of open terminals), priority, assignee; Enter creates.

Refresh: `fs.watch` on the tracker folder, debounced 200 ms, and on switching to Issues.
