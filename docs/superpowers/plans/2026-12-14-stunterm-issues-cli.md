# Stunterm Issues (slice 1: core and CLI) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Linear-style issue tracker usable from any terminal as `stunt issue ...`, which agents can write to and only the owner can close.

**Architecture:** A pure rules module decides every card move. A store module over one SQLite file is the only writer. A thin CLI sits on top; the later Electron app writes through the same CLI.

**Tech Stack:** Python 3 standard library only (`sqlite3`, `argparse`, `unittest`). No new packages, no executable.

**Spec:** `docs/superpowers/specs/2026-12-14-agent-cockpit-design.md`, section 6 and slice 1 of section 12. Later slices get their own plans.

## Global Constraints

- Work in `C:\Users\m.laghari\Documents\Projects\stuntman-fresh`. Never touch the damaged `stuntman` folder.
- Branch `feat/stunterm-issues`. **Commit only with the owner's authorization** (`CLAUDE.md`).
- Tests use `unittest`, not pytest: CI runs `python3 -m unittest -v tests/test_*.py` on macOS. Tests must pass on macOS and Windows.
- Run tests on Windows with `python`; `py -3` finds no runtime on this PC.
- Data lives in `~/.stuntman/stunterm/issues.db`. `STUNTERM_HOME` overrides the folder; every test sets it to a temp folder.
- Statuses: Backlog, Todo, In progress, In review, Done, Cancelled. Priorities: None, Urgent, High, Medium, Low. Flags: none, needs-you, failed. Stored lower-case with underscores (`in_progress`), except the flag `needs-you`.
- Ids are `KEY-n`; a number is never reused.
- No network access anywhere. Never delete, recreate or "repair" an existing database.
- Never mark an issue Done or Cancelled for the owner.

**One change to the spec (decide before Task 3).** The spec treats any shell with `HC_TERMINAL_ID` as an agent. Every terminal you open in herdr or Stunterm has it, so you could not close your own issues. This plan instead uses `actor()` in Task 3: you are the owner when you type at an interactive prompt.

## Review Focus

1. A command run from a subfolder or a worktree must reach the same project (Task 2).
2. Folder names with spaces, `%20`, or different letter case must not create a second project (Task 2).
3. Titles with quotes, newlines, Arabic or emoji must store and print on a Windows cp1252 console (Task 3).
4. `chit-12`, ` CHIT-12 `, `CHIT-999` and `12` must be accepted or refused with one clear line, never a traceback (Task 3).
5. A corrupt or locked database must give one clear line and leave the file as it was (Task 2).

## Files

| File | Responsibility |
|---|---|
| `bin/stuntman_issue_rules.py` | Pure move rules. No I/O. |
| `bin/stuntman_issues.py` | SQLite store, project identity, CLI. |
| `bin/stunt` | Routes `stunt issue ...` to the CLI. |
| `bin/stunt.cmd` | The same, from PowerShell and cmd on Windows. |
| `tests/test_issue_rules.py`, `tests/test_issues_store.py`, `tests/test_issues_cli.py` | Tests. |

---

### Task 1: Branch, line endings and move rules

**Files:**
- Create: `.gitattributes`, `bin/stuntman_issue_rules.py`, `tests/test_issue_rules.py`

**Interfaces:**
- Produces: `STATUSES`, `PRIORITIES` (tuples of str); `class Refused(Exception)`; `@dataclass(frozen=True) class Card(status: str, flag: str = "none", reason: str = "")`; `apply(card: Card, event: str, actor: str, value: str = "") -> Card`, `actor` in `owner|agent|system`, events `start, working, blocked, turn_end, failed, review, block, move`. `value` is the target status for `move`, otherwise the reason.

- [ ] **Step 1:** `git switch -c feat/stunterm-issues`. Add `.gitattributes` with `bin/* text eol=lf` and `*.cmd text eol=crlf`. Then `rm bin/stunt && git checkout -- bin/stunt`. Verify: `file bin/stunt` no longer says CRLF (this clone has `core.autocrlf=true`, which breaks bash scripts).

- [ ] **Step 2: Write the failing tests** in `tests/test_issue_rules.py` (load modules by adding `bin/` to `sys.path`):

```python
def go(status, event, actor, value="", flag="none"):
    c = apply(Card(status, flag), event, actor, value)
    return (c.status, c.flag)

def test_move_table(self):
    for start in ("backlog", "todo", "in_progress", "in_review"):
        self.assertEqual(go(start, "start", "owner"), ("in_progress", "none"))
    self.assertEqual(go("in_review", "working", "system"), ("in_progress", "none"))
    self.assertEqual(go("in_progress", "working", "system", flag="needs-you"), ("in_progress", "none"))
    self.assertEqual(go("in_progress", "blocked", "system", "permission"), ("in_progress", "needs-you"))
    self.assertEqual(go("in_progress", "turn_end", "system"), ("in_review", "none"))
    self.assertEqual(go("in_progress", "failed", "system", "exit 3"), ("in_progress", "failed"))
    self.assertEqual(go("todo", "review", "agent"), ("in_review", "none"))
    self.assertEqual(go("backlog", "block", "agent", "need a key"), ("in_progress", "needs-you"))
    self.assertEqual(go("in_review", "move", "owner", "done"), ("done", "none"))
    self.assertEqual(go("done", "move", "owner", "todo"), ("todo", "none"))

def test_terminal_events_leave_resting_cards_alone(self):
    for status in ("backlog", "todo", "done", "cancelled"):
        for event in ("working", "blocked", "turn_end", "failed"):
            self.assertEqual(go(status, event, "system"), (status, "none"))

def test_refusals(self):
    for status, event, actor, value in [
        ("in_review", "move", "agent", "done"), ("todo", "start", "agent", ""),
        ("in_review", "move", "system", "done"), ("done", "review", "agent", ""),
        ("cancelled", "block", "agent", ""), ("done", "start", "owner", ""),
        ("todo", "move", "owner", "shipped"), ("todo", "explode", "owner", ""),
    ]:
        with self.assertRaises(Refused):
            apply(Card(status), event, actor, value)
```

- [ ] **Step 3:** Run `python -m unittest -v tests/test_issue_rules.py`. Expected: FAIL, module not found.
- [ ] **Step 4:** Implement `apply` in `bin/stuntman_issue_rules.py`. `working`, `blocked`, `turn_end`, `failed` are `system` only; they act on `in_progress` (`working` and `blocked` also on `in_review`) and otherwise return the card unchanged. `start` and `move` are `owner` only. `review` and `block` take `owner` or `agent`.
- [ ] **Step 5:** Run the tests. Expected: PASS.
- [ ] **Step 6: Commit** `.gitattributes`, both new files, the spec and this plan: `feat: stunterm issue move rules`.

---

### Task 2: Store and project identity

**Files:**
- Create: `bin/stuntman_issues.py`, `tests/test_issues_store.py`

**Interfaces:**
- Consumes: Task 1.
- Produces:
  - `home() -> Path`, `open_db() -> sqlite3.Connection`
  - `@dataclass Project(key: str, name: str, root: str)`
  - `@dataclass Issue(id, project, number, title, description, priority, status, assignee, flag, reason, created_by, created_at, updated_at)`
  - `project_root(folder: str) -> str | None`
  - `project_for(conn, folder: str, key: str | None = None) -> Project`, `find_project(conn, key_or_name: str) -> Project`
  - `add(conn, project, title, *, description="", priority="none", assignee="", status="backlog", by="owner") -> Issue`
  - `get(conn, issue_id: str) -> Issue`, `list_issues(conn, project=None, status=None) -> list[Issue]`
  - `update(conn, issue_id, event, actor, value="", message="", by="") -> Issue`
  - `edit(conn, issue_id, *, title=None, description=None, priority=None, assignee=None, by="owner") -> Issue`
  - `comment(conn, issue_id, text, by)`, `delete(conn, issue_id)`, `activity(conn, issue_id) -> list[tuple[str, str, str, str]]` (time, by, kind, text)

- [ ] **Step 1: Write the failing tests** (each uses a temp `STUNTERM_HOME`; git tests make a temp repo and a worktree):

```python
def test_subfolder_and_worktree_are_one_project(self):
    a = project_for(self.db, str(self.repo))
    self.assertEqual(project_for(self.db, str(self.repo / "src")).key, a.key)
    self.assertEqual(project_for(self.db, str(self.worktree)).key, a.key)

def test_odd_names_and_case(self):
    d = self.tmp / "ERDC%20- Phase 2"; d.mkdir()
    a = project_for(self.db, str(d))
    self.assertEqual(a.name, "ERDC%20- Phase 2")
    self.assertEqual(a.key, "ERDC")
    self.assertEqual(project_for(self.db, str(d).upper()).key, a.key)  # skip where the filesystem is case-sensitive

def test_keys_collide_and_numbers_are_never_reused(self):
    one, two = self.project("chit-api"), self.project("chit-web")
    self.assertEqual((one.key, two.key), ("CHIT", "CHIT2"))
    first = add(self.db, one, "a"); delete(self.db, first.id)
    self.assertEqual(add(self.db, one, "b").id, "CHIT-2")

def test_home_and_missing_project(self):
    self.assertIsNone(project_root(str(Path.home())))
    with self.assertRaises(Refused):
        project_for(self.db, str(Path.home()))

def test_update_records_activity(self):
    i = add(self.db, self.project("chit"), "a", status="todo")
    update(self.db, i.id, "review", "agent", message="done it", by="t7")
    self.assertEqual(get(self.db, i.id).status, "in_review")
    self.assertIn("done it", [row[3] for row in activity(self.db, i.id)])

def test_parallel_writers_lose_nothing(self):
    # two subprocesses each add 25 issues to one project
    self.assertEqual(sorted(i.number for i in list_issues(self.db)), list(range(1, 51)))

def test_corrupt_database_is_left_alone(self):
    path = home() / "issues.db"; path.write_bytes(b"not a database" * 100)
    with self.assertRaises(Refused):
        open_db()
    self.assertEqual(path.read_bytes(), b"not a database" * 100)
```

- [ ] **Step 2:** Run `python -m unittest -v tests/test_issues_store.py`. Expected: FAIL.
- [ ] **Step 3:** Implement the store. WAL mode, `busy_timeout` 5000 ms, every write inside `BEGIN IMMEDIATE`. Tables `projects(key, name, root, match, next_number)`, `issues`, `activity`. `match` is `os.path.realpath(root).casefold()` only when the filesystem ignores case (`os.path.samefile` of the path and its swapped-case form), else the realpath. `project_root` uses `git -C <folder> rev-parse --path-format=absolute --git-common-dir` and takes its parent; outside git it returns the folder; home and drive roots return `None`. Key: first four ASCII letters or digits of the folder name, upper-case, `PRJ` if none; append 2, 3, ... on collision. `sqlite3.DatabaseError` becomes `Refused("cannot open <path>: <reason>")`.
- [ ] **Step 4:** Run the tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat: stunterm issue store`.

---

### Task 3: CLI and caller rule

**Files:**
- Modify: `bin/stuntman_issues.py`
- Create: `tests/test_issues_cli.py`

**Interfaces:**
- Consumes: Task 2.
- Produces: `actor(env: Mapping[str, str], interactive: bool) -> str`; `main(argv: list[str]) -> int`. Exit 0 ok, 1 refused (one line on stderr, `stunt issue: <why>`), 2 usage.

Verbs:

```
add TITLE [-p PROJ] [-d TEXT] [--priority P] [--assign A] [--status backlog|todo] [--key KEY] [--json]
list [-p PROJ] [--status S] [--all] [--json]          hides done and cancelled unless --all or --status
show [ID] [--json]
comment [ID] -m TEXT     review [ID] -m TEXT     block [ID] -m TEXT
move ID STATUS           assign ID AGENT|none    edit ID [--title T] [-d TEXT] [--priority P]    delete ID
```

A missing `ID` comes from `STUNTERM_ISSUE`. An agent may use `add, list, show, comment, review, block`; its `add` is always Backlog and refuses `--assign` and `--status`. `AGENT` matches `^[A-Za-z0-9_.:-]+$`.

- [ ] **Step 1: Write the failing tests.** `run(*args, owner=False, env={})` starts the script in a subprocess inside a temp project folder; stdin is a pipe, and `owner=True` sets `STUNTERM_ACTOR=owner`.

```python
def test_actor(self):
    self.assertEqual(actor({}, True), "owner")
    self.assertEqual(actor({"HC_TERMINAL_ID": "t7"}, True), "owner")
    self.assertEqual(actor({}, False), "agent")
    self.assertEqual(actor({"CLAUDECODE": "1"}, True), "agent")
    self.assertEqual(actor({"STUNTERM_ISSUE": "CHIT-1"}, True), "agent")
    self.assertEqual(actor({"STUNTERM_ACTOR": "owner"}, False), "owner")

def test_agent_files_but_cannot_close(self):
    made = json.loads(run("add", "Fix login test", "--json").stdout)
    self.assertEqual(made["status"], "backlog")
    for args in (("move", made["id"], "done"), ("assign", made["id"], "codex"),
                 ("delete", made["id"]), ("add", "x", "--assign", "claude")):
        self.assertEqual(run(*args).returncode, 1)
    self.assertEqual(run("review", "-m", "ok", env={"STUNTERM_ISSUE": made["id"]}).returncode, 0)
    self.assertEqual(run("move", made["id"], "done", owner=True).returncode, 0)

def test_awkward_text_prints_on_cp1252(self):
    title = 'He said "go"\nمرحبا 🎬'
    env = {"PYTHONIOENCODING": "cp1252"}
    self.assertEqual(run("add", title, env=env).returncode, 0)
    self.assertEqual(run("list", env=env).returncode, 0)

def test_ids(self):
    run("add", "a")
    self.assertEqual(run("show", " " + self.key.lower() + "-1 ").returncode, 0)
    for bad in (self.key + "-999", "1", "nonsense"):
        r = run("show", bad)
        self.assertEqual(r.returncode, 1)
        self.assertNotIn("Traceback", r.stderr)
```

- [ ] **Step 2:** Run `python -m unittest -v tests/test_issues_cli.py`. Expected: FAIL.
- [ ] **Step 3:** Implement. `actor`: `STUNTERM_ACTOR=owner` wins; else `agent` if `STUNTERM_ISSUE` or `CLAUDECODE` is set or stdin is not interactive; else `owner`. This stops accidents; it is not a security wall. Reconfigure stdout and stderr to UTF-8 with `errors="replace"`. A refusal to an owner-only verb says "Run it yourself at an interactive prompt." `by` is `HC_TERMINAL_ID` or `agent` for agents, `owner` otherwise.
- [ ] **Step 4:** Run all three test files. Expected: PASS.
- [ ] **Step 5: Commit** `feat: stunt issue command`.

---

### Task 4: `stunt issue` on both shells, install list, docs

**Files:**
- Modify: `bin/stunt` (before the backend selection), `install.sh` (helper list), `tests/test_issues_cli.py`, `README.md`, `SPEC.md`, `STATUS.md`, `HANDOFF.md`
- Create: `bin/stunt.cmd`

**Interfaces:**
- Consumes: `main` from Task 3.

- [ ] **Step 1: Write the failing test:** `bash bin/stunt issue list` exits 0 with `STUNTMAN_WORKER=nonsense` set (issues must not depend on a worker backend); on Windows also `cmd /c bin\stunt.cmd issue list`. Find bash with `shutil.which("bash")`.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** In `bin/stunt`, handle `issue` first: resolve the script's own folder as the file already does, then `exec python3 "<dir>/stuntman_issues.py" "${@:2}"`. `bin/stunt.cmd` runs `python "%~dp0stuntman_issues.py"` for `issue` with the remaining arguments, and for any other verb prints `stunt.cmd: only "issue"; run other verbs from Git Bash.` and exits 2. Add `stuntman_issue_rules.py`, `stuntman_issues.py`, `stunt.cmd` to the helper loop in `install.sh`.
- [ ] **Step 4:** Run `for t in tests/test_*.py; do python -m unittest "$t"; done`. Expected: the new tests pass. Record any older failures; they must match a run on `main` (STATUS.md notes Windows-only ones).
- [ ] **Step 5:** Docs: a short `stunt issue` section in `README.md`; in `SPEC.md` move "a desktop agent launcher" out of *Out (for now)* and note native Windows is now in scope; a dated entry in `STATUS.md` and `HANDOFF.md`.
- [ ] **Step 6: Commit** `feat: stunt issue on bash and Windows, docs`.

Running `install.sh` changes the installed skills and helpers on this PC. Ask the owner first.
