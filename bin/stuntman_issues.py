"""SQLite store and project identity for stunterm issues. Standard library only."""
import argparse
import contextlib
import dataclasses
import json
import os
import re
import sqlite3
import subprocess
import sys
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

import stuntman_issue_rules as rules
from stuntman_issue_rules import Refused

ASSIGNEE_RE = re.compile(r"^[A-Za-z0-9_.:-]+$")
_PRIORITY_ORDER = {name: rank for rank, name in
                   enumerate(("urgent", "high", "medium", "low", "none"))}

_SCHEMA = (
    """CREATE TABLE IF NOT EXISTS projects (
        key TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        root TEXT NOT NULL,
        match TEXT NOT NULL,
        next_number INTEGER NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS issues (
        id TEXT PRIMARY KEY,
        project TEXT NOT NULL,
        number INTEGER NOT NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        priority TEXT NOT NULL DEFAULT 'none',
        status TEXT NOT NULL DEFAULT 'backlog',
        assignee TEXT NOT NULL DEFAULT '',
        flag TEXT NOT NULL DEFAULT 'none',
        reason TEXT NOT NULL DEFAULT '',
        created_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )""",
    """CREATE TABLE IF NOT EXISTS activity (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        issue_id TEXT NOT NULL,
        time TEXT NOT NULL,
        by TEXT NOT NULL,
        kind TEXT NOT NULL,
        text TEXT NOT NULL
    )""",
    "CREATE INDEX IF NOT EXISTS issues_project ON issues(project)",
    "CREATE INDEX IF NOT EXISTS activity_issue ON activity(issue_id)",
)

_ISSUE_COLS = ("id, project, number, title, description, priority, status, "
               "assignee, flag, reason, created_by, created_at, updated_at")


@dataclass
class Project:
    key: str
    name: str
    root: str


@dataclass
class Issue:
    id: str
    project: str
    number: int
    title: str
    description: str
    priority: str
    status: str
    assignee: str
    flag: str
    reason: str
    created_by: str
    created_at: str
    updated_at: str


def home():
    override = os.environ.get("STUNTERM_HOME")
    if override:
        return Path(override)
    return Path.home() / ".stuntman" / "stunterm"


def open_db():
    folder = home()
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / "issues.db"
    conn = None
    try:
        conn = sqlite3.connect(str(path), isolation_level=None)
        conn.execute("PRAGMA busy_timeout=5000")
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("BEGIN IMMEDIATE")
        for statement in _SCHEMA:
            conn.execute(statement)
        conn.execute("COMMIT")
    except sqlite3.Error as error:
        if conn is not None:
            conn.close()
        raise Refused(f"cannot open {path}: {error}")
    return conn


@contextlib.contextmanager
def _tx(conn):
    conn.execute("BEGIN IMMEDIATE")
    try:
        yield
    except BaseException:
        try:
            conn.execute("ROLLBACK")
        except sqlite3.Error:
            pass
        raise
    else:
        conn.execute("COMMIT")


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")  # noqa: UP017 (Python < 3.11)


def _norm_id(issue_id):
    return issue_id.strip().upper()


def _is_home_or_root(path):
    return path == Path.home().resolve() or path == path.parent


def _git_common_dir(folder):
    try:
        proc = subprocess.run(
            ["git", "-C", str(folder), "rev-parse", "--path-format=absolute", "--git-common-dir"],
            capture_output=True, text=True, timeout=30, check=False)
    except (OSError, subprocess.SubprocessError, UnicodeDecodeError):
        return None
    if proc.returncode != 0:
        return None
    out = proc.stdout.strip()
    return Path(out) if out else None


def _git_toplevel(folder):
    try:
        proc = subprocess.run(
            ["git", "-C", str(folder), "rev-parse", "--show-toplevel"],
            capture_output=True, text=True, timeout=30, check=False)
    except (OSError, subprocess.SubprocessError, UnicodeDecodeError):
        return None
    if proc.returncode != 0:
        return None
    out = proc.stdout.strip()
    return Path(out) if out else None


def project_root(folder):
    path = Path(folder).resolve()
    if _is_home_or_root(path):
        return None
    common = _git_common_dir(path)
    if common is None:
        result = path
    elif common.name == ".git":
        result = common.parent
    else:
        # A submodule's common dir is <parent>/.git/modules/<name>; its parent
        # is not the project root, so ask git for the toplevel instead.
        result = _git_toplevel(path) or path
    if _is_home_or_root(result):
        return None
    return str(result)


def _match_key(root):
    real = os.path.realpath(root)
    try:
        insensitive = os.path.samefile(real, real.swapcase())
    except OSError:
        insensitive = False
    return real.casefold() if insensitive else real


def _base_key(name, key=None):
    if key and key.strip():
        return key.strip().upper()
    letters = [c for c in name if c.isascii() and c.isalnum()]
    base = "".join(letters[:4]).upper()
    return base or "PRJ"


def project_for(conn, folder, key=None):
    root = project_root(folder)
    if root is None:
        raise Refused("no project here; pass -p")
    match = _match_key(root)
    with _tx(conn):
        row = conn.execute(
            'SELECT key, name, root FROM projects WHERE match = ?', (match,)
        ).fetchone()
        if row is not None:
            return Project(row[0], row[1], row[2])
        name = Path(root).name
        base = _base_key(name, key)
        taken = {r[0] for r in conn.execute("SELECT key FROM projects")}
        candidate = base
        suffix = 2
        while candidate in taken:
            candidate = f"{base}{suffix}"
            suffix += 1
        conn.execute(
            'INSERT INTO projects(key, name, root, match, next_number) VALUES (?, ?, ?, ?, 1)',
            (candidate, name, root, match),
        )
    return Project(candidate, name, root)


def find_project(conn, key_or_name):
    needle = key_or_name.strip().casefold()
    rows = conn.execute("SELECT key, name, root FROM projects").fetchall()
    for key, name, root in rows:
        if key.casefold() == needle:
            return Project(key, name, root)
    for key, name, root in rows:
        if name.casefold() == needle:
            return Project(key, name, root)
    raise Refused(f"no project {key_or_name!r}")


def _check(priority, status, assignee):
    if priority not in rules.PRIORITIES:
        raise Refused(f"unknown priority {priority!r}")
    if status not in rules.STATUSES:
        raise Refused(f"unknown status {status!r}")
    if assignee and not ASSIGNEE_RE.match(assignee):
        raise Refused(f"bad assignee {assignee!r}")


def _log(conn, issue_id, now, by, kind, text):
    conn.execute(
        "INSERT INTO activity(issue_id, time, by, kind, text) VALUES (?, ?, ?, ?, ?)",
        (issue_id, now, by, kind, text),
    )


def add(conn, project, title, *, description="", priority="none", assignee="",
        status="backlog", by="owner"):
    title = title.strip()
    if not title:
        raise Refused("empty title")
    _check(priority, status, assignee)
    now = _now()
    with _tx(conn):
        row = conn.execute(
            "SELECT next_number FROM projects WHERE key = ?", (project.key,)
        ).fetchone()
        if row is None:
            raise Refused(f"no such project {project.key}")
        number = row[0]
        conn.execute(
            "UPDATE projects SET next_number = ? WHERE key = ?", (number + 1, project.key)
        )
        issue_id = f"{project.key}-{number}"
        conn.execute(
            "INSERT INTO issues (id, project, number, title, description, priority, status,"
            " assignee, flag, reason, created_by, created_at, updated_at)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'none', '', ?, ?, ?)",
            (issue_id, project.key, number, title, description, priority, status,
             assignee, by, now, now),
        )
        _log(conn, issue_id, now, by, "created", title)
    return get(conn, issue_id)


def get(conn, issue_id):
    row = conn.execute(
        f"SELECT {_ISSUE_COLS} FROM issues WHERE id = ?", (_norm_id(issue_id),)
    ).fetchone()
    if row is None:
        raise Refused(f"no such issue {issue_id!r}")
    return Issue(*row)


def list_issues(conn, project=None, status=None):
    sql = f"SELECT {_ISSUE_COLS} FROM issues"
    clauses, args = [], []
    if project is not None:
        clauses.append("project = ?")
        args.append(project.key if isinstance(project, Project) else str(project))
    if status is not None:
        clauses.append("status = ?")
        args.append(status)
    if clauses:
        sql += " WHERE " + " AND ".join(clauses)
    sql += " ORDER BY project, number"
    return [Issue(*row) for row in conn.execute(sql, args)]


def update(conn, issue_id, event, actor, value="", message="", by=""):
    key = _norm_id(issue_id)
    with _tx(conn):
        row = conn.execute(
            "SELECT status, flag, reason FROM issues WHERE id = ?", (key,)
        ).fetchone()
        if row is None:
            raise Refused(f"no such issue {issue_id!r}")
        card = rules.apply(rules.Card(row[0], row[1], row[2]), event, actor, value)
        now = _now()
        conn.execute(
            "UPDATE issues SET status = ?, flag = ?, reason = ?, updated_at = ? WHERE id = ?",
            (card.status, card.flag, card.reason, now, key),
        )
        _log(conn, key, now, by, "move", f"{row[0]} -> {card.status}")
        if message:
            _log(conn, key, now, by, "comment", message)
    return get(conn, key)


def edit(conn, issue_id, *, title=None, description=None, priority=None,
         assignee=None, by="owner"):
    key = _norm_id(issue_id)
    if title is not None:
        title = title.strip()
        if not title:
            raise Refused("empty title")
    if priority is not None and priority not in rules.PRIORITIES:
        raise Refused(f"unknown priority {priority!r}")
    if assignee is not None and assignee and not ASSIGNEE_RE.match(assignee):
        raise Refused(f"bad assignee {assignee!r}")
    now = _now()
    with _tx(conn):
        row = conn.execute(
            "SELECT title, description, priority, assignee FROM issues WHERE id = ?", (key,)
        ).fetchone()
        if row is None:
            raise Refused(f"no such issue {issue_id!r}")
        old_title, old_desc, old_priority, old_assignee = row
        new_title = old_title if title is None else title
        new_desc = old_desc if description is None else description
        new_priority = old_priority if priority is None else priority
        new_assignee = old_assignee if assignee is None else assignee
        changes = []
        if new_title != old_title:
            changes.append(f"title: {old_title} -> {new_title}")
        if new_desc != old_desc:
            changes.append("description changed")
        if new_priority != old_priority:
            changes.append(f"priority: {old_priority} -> {new_priority}")
        if new_assignee != old_assignee:
            changes.append(f"assignee: {old_assignee or 'none'} -> {new_assignee or 'none'}")
        conn.execute(
            "UPDATE issues SET title = ?, description = ?, priority = ?, assignee = ?,"
            " updated_at = ? WHERE id = ?",
            (new_title, new_desc, new_priority, new_assignee, now, key),
        )
        if changes:
            _log(conn, key, now, by, "edit", "; ".join(changes))
    return get(conn, key)


def comment(conn, issue_id, text, by):
    key = _norm_id(issue_id)
    with _tx(conn):
        if conn.execute("SELECT 1 FROM issues WHERE id = ?", (key,)).fetchone() is None:
            raise Refused(f"no such issue {issue_id!r}")
        _log(conn, key, _now(), by, "comment", text)


def delete(conn, issue_id):
    key = _norm_id(issue_id)
    with _tx(conn):
        if conn.execute("SELECT 1 FROM issues WHERE id = ?", (key,)).fetchone() is None:
            raise Refused(f"no such issue {issue_id!r}")
        conn.execute("DELETE FROM issues WHERE id = ?", (key,))
        conn.execute("DELETE FROM activity WHERE issue_id = ?", (key,))


def activity(conn, issue_id):
    return conn.execute(
        "SELECT time, by, kind, text FROM activity WHERE issue_id = ? ORDER BY id",
        (_norm_id(issue_id),),
    ).fetchall()


def take(conn, issue_id, actor, agent="", by=""):
    key = _norm_id(issue_id)
    if agent and not ASSIGNEE_RE.match(agent):
        raise Refused(f"bad assignee {agent!r}")
    with _tx(conn):
        row = conn.execute(
            "SELECT status, assignee FROM issues WHERE id = ?", (key,)
        ).fetchone()
        if row is None:
            raise Refused(f"no such issue {issue_id!r}")
        rules.apply(rules.Card(row[0]), "take", actor)
        if agent:
            if row[1] and row[1] != agent:
                raise Refused(f"{key} is assigned to {row[1]}")
        now = _now()
        conn.execute(
            "UPDATE issues SET status = 'in_progress', assignee = ?, updated_at = ?"
            " WHERE id = ?",
            (agent or row[1], now, key),
        )
        _log(conn, key, now, by, "take", f"{row[0]} -> in_progress")
    return get(conn, key)


def handoff(conn, issue_id, text, by=""):
    key = _norm_id(issue_id)
    with _tx(conn):
        row = conn.execute("SELECT status FROM issues WHERE id = ?", (key,)).fetchone()
        if row is None:
            raise Refused(f"no such issue {issue_id!r}")
        rules.apply(rules.Card(row[0]), "handoff", "agent")
        _log(conn, key, _now(), by, "handoff", text)


def last_handoff(conn, issue_id):
    row = conn.execute(
        "SELECT text FROM activity WHERE issue_id = ? AND kind = 'handoff'"
        " ORDER BY id DESC LIMIT 1",
        (_norm_id(issue_id),),
    ).fetchone()
    if row is not None:
        return row[0]
    row = conn.execute(
        "SELECT text FROM activity WHERE issue_id = ? AND kind = 'comment'"
        " ORDER BY id DESC LIMIT 1",
        (_norm_id(issue_id),),
    ).fetchone()
    return row[0] if row is not None else ""


def next_card(conn, project, agent=None):
    if agent:
        row = conn.execute(
            "SELECT id FROM issues WHERE project = ? AND status = 'in_progress'"
            " AND assignee = ? ORDER BY number LIMIT 1",
            (project.key if isinstance(project, Project) else str(project), agent),
        ).fetchone()
        if row is not None:
            return get(conn, row[0]), last_handoff(conn, row[0])
    if agent:
        assignee_clause, args = " AND (assignee = '' OR assignee = ?)", [
            project.key if isinstance(project, Project) else str(project), agent]
    else:
        assignee_clause, args = "", [project.key if isinstance(project, Project)
                                    else str(project)]
    rows = conn.execute(
        "SELECT id FROM issues WHERE project = ? AND status = 'todo'" + assignee_clause
        + " ORDER BY number",
        args,
    ).fetchall()
    candidates = sorted((get(conn, row[0]) for row in rows),
                        key=lambda issue: (_PRIORITY_ORDER.get(issue.priority, 99),
                                           issue.number))
    if not candidates:
        return None
    return candidates[0], last_handoff(conn, candidates[0].id)


KEY_RE = re.compile(r"^[A-Za-z0-9]{1,8}$")
OWNER_VERBS = ("move", "assign", "edit", "delete")

_BOARD_HEADER = "Written by Stunterm. Do not edit this file; use `stunt issue`."

_ISSUES_BLOCK = """## Issues (Stunterm)
- This project's board is in `.stuntman/board.md`. Read it before you start.
- Find work: `stunt issue next --agent <your tool name>`. Claim it: `stunt issue take <ID> --agent <your tool name>`. Take only cards from Todo.
- Before you stop with work unfinished: `stunt issue handoff <ID> -m "done so far; next step; traps"`.
- When finished: `stunt issue review <ID> -m "what you did and how you checked it"`. When stuck: `stunt issue block <ID> -m "why"`.
- Never mark a card Done. The owner does that."""

_ISSUE_MARKERS = re.compile(
    r"<!-- stunterm:issues:start -->[\s\S]*?<!-- stunterm:issues:end -->")


def _board_lines(text):
    return "\n".join("> " + line for line in text.split("\n"))


def _board_card(issue, handoff_text):
    lines = [f"### {issue.id} {_flat(issue.title)}"]
    parts = []
    if issue.priority != "none":
        parts.append(f"priority: {issue.priority}")
    if issue.assignee:
        parts.append(f"assignee: {issue.assignee}")
    if issue.flag != "none":
        flag = f"flag: {issue.flag}"
        if issue.reason:
            flag += f" ({issue.reason})"
        parts.append(flag)
    if parts:
        lines.append(" | ".join(parts))
    if issue.description:
        lines.append(_board_lines(issue.description))
    if handoff_text:
        lines.append("Handoff:")
        lines.append(_board_lines(handoff_text))
    return lines


def _board_sections(conn, project):
    lines = []
    for heading, status in (("## In progress", "in_progress"), ("## Todo", "todo"),
                            ("## In review", "in_review")):
        lines.append("")
        lines.append(heading)
        lines.append("")
        issues = list_issues(conn, project=project, status=status)
        issues.sort(key=lambda issue: (_PRIORITY_ORDER.get(issue.priority, 99),
                                       issue.number))
        if not issues:
            lines.append("(none)")
            continue
        for index, issue in enumerate(issues):
            if index:
                lines.append("")
            lines.extend(_board_card(issue, last_handoff(conn, issue.id)))
    return lines


def write_board(conn, project_key):
    project = find_project(conn, project_key)
    root = Path(project.root)
    if not root.is_dir():
        return
    lines = [f"# {project.name} board", _BOARD_HEADER]
    lines.extend(_board_sections(conn, project))
    folder = root / ".stuntman"
    try:
        folder.mkdir(exist_ok=True)
        gitignore = folder / ".gitignore"
        if not gitignore.exists():
            with open(gitignore, "w", encoding="utf-8", newline="\n") as handle:
                handle.write("*\n")
        temp = folder / f"board.md.{os.getpid()}.tmp"
        with open(temp, "w", encoding="utf-8", newline="\n") as handle:
            handle.write("\n".join(lines) + "\n")
        os.replace(temp, folder / "board.md")
    except OSError:
        pass


def setup(conn, folder):
    project = project_for(conn, folder)
    root = Path(project.root)
    contents = []
    for name in ("CLAUDE.md", "AGENTS.md"):
        path = root / name
        try:
            if path.exists():
                with open(path, "r", encoding="utf-8", newline="") as handle:
                    text = handle.read()
            else:
                text = ""
        except UnicodeDecodeError:
            raise Refused(f"cannot read {path}: not UTF-8")
        except OSError as error:
            raise Refused(f"cannot read {path}: {error}")
        contents.append((path, text))
    paths = []
    for path, text in contents:
        ending = "\r\n" if "\r\n" in text else "\n"
        block = _ISSUES_BLOCK.replace("\n", ending)
        marker = ("<!-- stunterm:issues:start -->" + ending + block
                  + ending + "<!-- stunterm:issues:end -->")
        if _ISSUE_MARKERS.search(text):
            text = _ISSUE_MARKERS.sub(lambda match: marker, text, count=1)
        else:
            if text and not text.endswith(("\n", "\r")):
                text += ending
            if text:
                text += ending
            text += marker + ending
        try:
            with open(path, "w", encoding="utf-8", newline="") as handle:
                handle.write(text)
        except OSError as error:
            raise Refused(f"cannot write {path}: {error}")
        paths.append(str(path))
    write_board(conn, project.key)
    return paths


def actor(env, interactive):
    if env.get("STUNTERM_ACTOR") == "owner":
        return "owner"
    if env.get("STUNTERM_ISSUE") or env.get("CLAUDECODE") or not interactive:
        return "agent"
    return "owner"


def _flat(text):
    return text.replace("\r\n", " ").replace("\n", " ").replace("\r", " ")


def _issue_id(given):
    if given and given.strip():
        return given
    from_env = os.environ.get("STUNTERM_ISSUE", "").strip()
    if from_env:
        return from_env
    raise Refused("no issue id; pass an ID or set STUNTERM_ISSUE")


def _build_parser():
    parser = argparse.ArgumentParser(prog="stunt issue", description="stunterm issue tracker")
    sub = parser.add_subparsers(dest="verb", metavar="VERB")

    p = sub.add_parser("add", prog="stunt issue add")
    p.add_argument("title")
    p.add_argument("-p", dest="project")
    p.add_argument("-d", dest="description", default="")
    p.add_argument("--priority", default="none")
    p.add_argument("--assign")
    p.add_argument("--status", choices=("backlog", "todo"))
    p.add_argument("--key")
    p.add_argument("--json", action="store_true")

    p = sub.add_parser("list", prog="stunt issue list")
    p.add_argument("-p", dest="project")
    p.add_argument("--status")
    p.add_argument("--all", action="store_true")
    p.add_argument("--json", action="store_true")

    p = sub.add_parser("projects", prog="stunt issue projects")
    p.add_argument("--json", action="store_true")

    p = sub.add_parser("show", prog="stunt issue show")
    p.add_argument("id", nargs="?")
    p.add_argument("--json", action="store_true")

    for verb in ("comment", "review", "block"):
        p = sub.add_parser(verb, prog="stunt issue " + verb)
        p.add_argument("id", nargs="?")
        p.add_argument("-m", "--message", required=True)

    p = sub.add_parser("take", prog="stunt issue take")
    p.add_argument("id", nargs="?")
    p.add_argument("--agent", default="")

    p = sub.add_parser("handoff", prog="stunt issue handoff")
    p.add_argument("id", nargs="?")
    p.add_argument("-m", "--message", required=True)

    p = sub.add_parser("next", prog="stunt issue next")
    p.add_argument("-p", dest="project")
    p.add_argument("--agent", default="")
    p.add_argument("--json", action="store_true")

    sub.add_parser("setup", prog="stunt issue setup")

    p = sub.add_parser("move", prog="stunt issue move")
    p.add_argument("id")
    p.add_argument("status")

    p = sub.add_parser("assign", prog="stunt issue assign")
    p.add_argument("id")
    p.add_argument("agent")

    p = sub.add_parser("edit", prog="stunt issue edit")
    p.add_argument("id")
    p.add_argument("--title")
    p.add_argument("-d", dest="description")
    p.add_argument("--priority")

    p = sub.add_parser("delete", prog="stunt issue delete")
    p.add_argument("id")

    return parser


def _cmd_add(conn, args, who, by):
    if args.key and not KEY_RE.match(args.key):
        raise Refused(f"bad key {args.key!r}; use 1-8 letters or digits")
    if args.project:
        project = find_project(conn, args.project)
    else:
        project = project_for(conn, os.getcwd(), key=args.key)
    if who == "agent":
        if args.assign or args.status:
            option = "--assign" if args.assign else "--status"
            raise Refused(
                f"only the owner can set {option} on add. "
                "Run it yourself at an interactive prompt.")
        status = "backlog"
    else:
        status = args.status or "backlog"
    made = add(conn, project, args.title, description=args.description,
               priority=args.priority, assignee=args.assign or "", status=status, by=by)
    if args.json:
        print(json.dumps(dataclasses.asdict(made), ensure_ascii=False))
    else:
        print(f"{made.id}  {_flat(made.title)}")
    return project.key


def _cmd_list(conn, args):
    project = find_project(conn, args.project) if args.project else None
    if args.status:
        if args.status not in rules.STATUSES:
            raise Refused(f"unknown status {args.status!r}")
        issues = list_issues(conn, project=project, status=args.status)
    elif args.all:
        issues = list_issues(conn, project=project)
    else:
        issues = [issue for issue in list_issues(conn, project=project)
                  if issue.status not in ("done", "cancelled")]
    if args.json:
        print(json.dumps([dataclasses.asdict(issue) for issue in issues], ensure_ascii=False))
    else:
        for issue in issues:
            flag = f"  {issue.flag}" if issue.flag != "none" else ""
            print(f"{issue.id}  {issue.status}  {issue.priority}  "
                  f"{issue.assignee or '-'}{flag}  {_flat(issue.title)}")
    return 0


def _cmd_projects(conn, args):
    rows = conn.execute("SELECT key, name, root FROM projects ORDER BY name").fetchall()
    if args.json:
        print(json.dumps([{"key": row[0], "name": row[1], "root": row[2]} for row in rows],
                         ensure_ascii=False))
    else:
        for row in rows:
            print(f"{row[0]}  {row[1]}  {row[2]}")
    return 0


def _cmd_show(conn, args):
    issue = get(conn, _issue_id(args.id))
    rows = activity(conn, issue.id)
    if args.json:
        data = dataclasses.asdict(issue)
        data["activity"] = [
            {"time": row[0], "by": row[1], "kind": row[2], "text": row[3]} for row in rows
        ]
        print(json.dumps(data, ensure_ascii=False))
    else:
        lines = [
            f"{issue.id}  {_flat(issue.title)}",
            f"status: {issue.status}",
            f"priority: {issue.priority}",
            f"assignee: {issue.assignee or '-'}",
        ]
        if issue.flag != "none":
            detail = f" ({issue.reason})" if issue.reason else ""
            lines.append(f"flag: {issue.flag}{detail}")
        lines.append(f"created: {issue.created_at} by {issue.created_by}")
        lines.append(f"updated: {issue.updated_at}")
        if issue.description:
            lines.append("")
            lines.append(issue.description)
        if rows:
            lines.append("")
            for row in rows:
                lines.append(f"{row[0]}  {row[1]}  {row[2]}  {row[3]}")
        print("\n".join(lines))
    return 0


def _cmd_message(conn, args, who, by):
    issue_id = _issue_id(args.id)
    text = args.message
    if args.verb == "comment":
        comment(conn, issue_id, text, by)
        return get(conn, issue_id).project
    if args.verb == "review":
        made = update(conn, issue_id, "review", who, message=text, by=by)
    else:
        made = update(conn, issue_id, "block", who, value=text, message=text, by=by)
    print(f"{made.id}  {made.status}")
    return made.project


def _cmd_take(conn, args, who, by):
    if who == "agent" and not args.agent:
        raise Refused("agents must pass --agent <your tool name>")
    made = take(conn, _issue_id(args.id), who, agent=args.agent, by=by)
    print(f"{made.id}  {made.status}")
    return made.project


def _cmd_handoff(conn, args, who, by):
    issue_id = _issue_id(args.id)
    handoff(conn, issue_id, args.message, by=by)
    issue = get(conn, issue_id)
    print(f"{issue.id}  handoff")
    return issue.project


def _cmd_next(conn, args):
    if args.project:
        project = find_project(conn, args.project)
    else:
        project = project_for(conn, os.getcwd())
    found = next_card(conn, project, agent=args.agent or None)
    if found is None:
        print(f"stunt issue: nothing to take in {project.name}", file=sys.stderr)
        return 1
    issue, handoff_text = found
    if args.json:
        data = dataclasses.asdict(issue)
        data["handoff"] = handoff_text
        data["take_command"] = (f"stunt issue take {issue.id} --agent NAME"
                                if issue.status == "todo" else None)
        print(json.dumps(data, ensure_ascii=False))
    else:
        lines = [
            f"{issue.id}  {_flat(issue.title)}",
            f"status: {issue.status}",
            f"priority: {issue.priority}",
        ]
        if issue.description:
            lines.append("")
            lines.append(issue.description)
        if handoff_text:
            lines.append("")
            lines.append("Handoff:")
            lines.append(handoff_text)
        if issue.status == "todo":
            lines.append("")
            lines.append(f"claim: stunt issue take {issue.id} --agent "
                         f"{args.agent or 'NAME'}")
        print("\n".join(lines))
    return 0


def _cmd_setup(conn, args):
    for path in setup(conn, os.getcwd()):
        print(path)


def _cmd_owner(conn, args, by):
    if args.verb == "move":
        made = update(conn, args.id, "move", "owner", value=args.status)
        print(f"{made.id}  {made.status}")
        return made.project
    elif args.verb == "assign":
        assignee = "" if args.agent == "none" else args.agent
        made = edit(conn, args.id, assignee=assignee, by=by)
        print(f"{made.id}  {made.status}")
        return made.project
    elif args.verb == "edit":
        made = edit(conn, args.id, title=args.title, description=args.description,
                    priority=args.priority, by=by)
        print(f"{made.id}  {made.status}")
        return made.project
    elif args.verb == "delete":
        project_key = get(conn, args.id).project
        delete(conn, args.id)
        return project_key
    return None


def _dispatch(args, who):
    by = (os.environ.get("HC_TERMINAL_ID") or "agent") if who == "agent" else "owner"
    if who == "agent" and args.verb in OWNER_VERBS:
        raise Refused(
            f"only the owner can {args.verb}. Run it yourself at an interactive prompt.")
    if args.verb == "setup" and who != "owner":
        raise Refused("only the owner can setup. Run it yourself at an interactive prompt.")
    conn = open_db()
    try:
        if args.verb == "next":
            return _cmd_next(conn, args)
        if args.verb == "add":
            project_key = _cmd_add(conn, args, who, by)
        elif args.verb == "list":
            _cmd_list(conn, args)
            project_key = None
        elif args.verb == "projects":
            _cmd_projects(conn, args)
            project_key = None
        elif args.verb == "show":
            _cmd_show(conn, args)
            project_key = None
        elif args.verb in ("comment", "review", "block"):
            project_key = _cmd_message(conn, args, who, by)
        elif args.verb == "take":
            project_key = _cmd_take(conn, args, who, by)
        elif args.verb == "handoff":
            project_key = _cmd_handoff(conn, args, who, by)
        elif args.verb == "setup":
            _cmd_setup(conn, args)
            project_key = None
        else:
            project_key = _cmd_owner(conn, args, by)
        if project_key is not None:
            write_board(conn, project_key)
        return 0
    finally:
        conn.close()


def main(argv):
    if argv and argv[0] == "issue":
        argv = argv[1:]
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8", errors="replace")
            except (ValueError, OSError):
                pass
    parser = _build_parser()
    args = parser.parse_args(argv)
    if args.verb is None:
        parser.print_usage(sys.stderr)
        return 2
    try:
        interactive = sys.stdin.isatty()
    except (AttributeError, ValueError):
        interactive = False
    who = actor(os.environ, interactive)
    try:
        return _dispatch(args, who)
    except Refused as error:
        print(f"stunt issue: {error}", file=sys.stderr)
        return 1
    except sqlite3.Error as error:
        print(f"stunt issue: database error: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))