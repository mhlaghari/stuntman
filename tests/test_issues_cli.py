import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
BIN = REPO / "bin"
if str(BIN) not in sys.path:
    sys.path.insert(0, str(BIN))

SCRIPT = BIN / "stuntman_issues.py"

from stuntman_issues import actor

_CWD = None
_HOME = None


def run(*args, owner=False, env=None, cwd=None):
    environ = dict(os.environ)
    for name in ("CLAUDECODE", "STUNTERM_ISSUE", "STUNTERM_ACTOR", "HC_TERMINAL_ID"):
        environ.pop(name, None)
    environ["STUNTERM_HOME"] = str(_HOME)
    if owner:
        environ["STUNTERM_ACTOR"] = "owner"
    if env:
        environ.update(env)
    return subprocess.run(
        [sys.executable, str(SCRIPT), *args],
        cwd=str(cwd) if cwd else str(_CWD),
        check=False,
        stdin=subprocess.PIPE,
        capture_output=True,
        encoding="utf-8",
        errors="replace",
        env=environ,
        timeout=120,
    )


class TestIssueCli(unittest.TestCase):
    def setUp(self):
        global _CWD, _HOME
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.proj = self.tmp / "proj"
        self.proj.mkdir()
        _CWD = self.proj
        _HOME = self.tmp / "home"
        made = run("add", "seed", "--json")
        self.assertEqual(made.returncode, 0, made.stderr)
        self.key = json.loads(made.stdout)["project"]

    def tearDown(self):
        global _CWD, _HOME
        _CWD = None
        _HOME = None
        self._tmp.cleanup()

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

    def test_stunt_routes_issue_without_a_worker(self):
        bash = shutil.which("bash")
        self.assertIsNotNone(bash, "bash not found")
        environ = dict(os.environ)
        for name in ("CLAUDECODE", "STUNTERM_ISSUE", "STUNTERM_ACTOR", "HC_TERMINAL_ID"):
            environ.pop(name, None)
        environ["STUNTMAN_WORKER"] = "nonsense"
        environ["STUNTERM_HOME"] = str(self.tmp / "bash-home")
        result = subprocess.run(
            [bash, "bin/stunt", "issue", "list"],
            cwd=str(REPO),
            check=False,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            encoding="utf-8",
            errors="replace",
            env=environ,
            timeout=120,
        )
        self.assertEqual(result.returncode, 0, result.stderr)

    @unittest.skipIf(os.name != "nt", "stunt.cmd is Windows-only")
    def test_stunt_cmd_issue(self):
        cmd = str(BIN / "stunt.cmd")
        proj = self.tmp / "cmd-proj"
        proj.mkdir()
        environ = dict(os.environ)
        for name in ("CLAUDECODE", "STUNTERM_ISSUE", "STUNTERM_ACTOR", "HC_TERMINAL_ID"):
            environ.pop(name, None)
        environ["STUNTERM_HOME"] = str(self.tmp / "cmd-home")

        def run_cmd(*args):
            return subprocess.run(
                ["cmd", "/c", cmd, *args],
                cwd=str(proj),
                check=False,
                stdin=subprocess.DEVNULL,
                capture_output=True,
                encoding="utf-8",
                errors="replace",
                env=environ,
                timeout=120,
            )

        made = run_cmd("issue", "add", "two words")
        self.assertEqual(made.returncode, 0, made.stderr)
        listed = run_cmd("issue", "list")
        self.assertEqual(listed.returncode, 0, listed.stderr)
        self.assertIn("two words", listed.stdout)
        refused = run_cmd("exec", "x")
        self.assertEqual(refused.returncode, 2)

    def test_projects(self):
        global _CWD
        other = self.tmp / "alpha"
        other.mkdir()
        _CWD = other
        made = run("add", "beta", "--json")
        self.assertEqual(made.returncode, 0, made.stderr)
        self.assertEqual(json.loads(made.stdout)["project"], "ALPH")
        _CWD = self.proj
        listed = run("projects", "--json")
        self.assertEqual(listed.returncode, 0, listed.stderr)
        projects = json.loads(listed.stdout)
        self.assertEqual([p["name"] for p in projects], ["alpha", "proj"])
        self.assertEqual([p["key"] for p in projects], ["ALPH", self.key])
        for entry in projects:
            self.assertEqual(set(entry), {"key", "name", "root"})
            self.assertTrue(entry["root"])
        plain = run("projects")
        self.assertEqual(plain.returncode, 0, plain.stderr)
        self.assertEqual(
            plain.stdout.strip().splitlines(),
            [f"{p['key']}  {p['name']}  {p['root']}" for p in projects],
        )

    def test_next_take_handoff_flow(self):
        run("add", "first", "--status", "todo", "--priority", "urgent", owner=True)
        run("add", "second", "--status", "todo", owner=True)
        got = run("next")
        self.assertEqual(got.returncode, 0, got.stderr)
        self.assertIn("PROJ-2", got.stdout)
        self.assertIn("stunt issue take PROJ-2 --agent", got.stdout)
        taken = run("take", "PROJ-2", "--agent", "codex")
        self.assertEqual(taken.returncode, 0, taken.stderr)
        self.assertIn("in_progress", taken.stdout)
        again = run("next")
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertIn("PROJ-3", again.stdout)
        handoffed = run("handoff", "PROJ-2", "-m", "halfway; next step")
        self.assertEqual(handoffed.returncode, 0, handoffed.stderr)
        self.assertIn("halfway; next step", run("show", "PROJ-2").stdout)
        resumed = run("next", "--agent", "codex")
        self.assertEqual(resumed.returncode, 0, resumed.stderr)
        self.assertIn("PROJ-2", resumed.stdout)
        self.assertIn("halfway; next step", resumed.stdout)

    def test_take_refusals_and_no_agent(self):
        run("add", "b", owner=True)
        got = run("take", "PROJ-2", "--agent", "codex")
        self.assertEqual(got.returncode, 1)
        self.assertIn("backlog cards cannot be taken; only Todo", got.stderr)
        run("add", "t", "--status", "todo", owner=True)
        run("assign", "PROJ-3", "other", owner=True)
        got = run("take", "PROJ-3", "--agent", "codex")
        self.assertEqual(got.returncode, 1)
        self.assertIn("status: todo", run("show", "PROJ-3").stdout)
        run("add", "t2", "--status", "todo", owner=True)
        self.assertEqual(run("take", "PROJ-4", owner=True).returncode, 0)
        shown = run("show", "PROJ-4")
        self.assertIn("status: in_progress", shown.stdout)
        self.assertIn("assignee: -", shown.stdout)

    def test_agent_take_requires_agent_name(self):
        run("add", "t", "--status", "todo", owner=True)
        got = run("take", "PROJ-2")
        self.assertEqual(got.returncode, 1)
        self.assertIn("agents must pass --agent <your tool name>", got.stderr)
        self.assertIn("status: todo", run("show", "PROJ-2").stdout)
        self.assertEqual(run("take", "PROJ-2", owner=True).returncode, 0)

    def test_handoff_refused_on_done(self):
        run("add", "d", "--status", "todo", owner=True)
        run("move", "PROJ-2", "done", owner=True)
        got = run("handoff", "PROJ-2", "-m", "x")
        self.assertEqual(got.returncode, 1)
        self.assertNotIn("Traceback", got.stderr)

    def test_agents_may_run_next_take_handoff(self):
        run("add", "t", "--status", "todo", owner=True)
        self.assertEqual(run("next").returncode, 0)
        self.assertEqual(run("take", "PROJ-2", "--agent", "codex").returncode, 0)
        self.assertEqual(run("handoff", "PROJ-2", "-m", "note").returncode, 0)

    def test_next_json_and_nothing(self):
        run("add", "j", "--status", "todo", owner=True)
        got = run("next", "--json")
        self.assertEqual(got.returncode, 0, got.stderr)
        data = json.loads(got.stdout)
        self.assertEqual(data["id"], "PROJ-2")
        self.assertEqual(data["status"], "todo")
        self.assertEqual(data["take_command"], "stunt issue take PROJ-2 --agent NAME")
        self.assertEqual(data["handoff"], "")
        run("take", "PROJ-2", "--agent", "codex")
        run("handoff", "PROJ-2", "-m", "done so far")
        got = run("next", "--json", "--agent", "codex")
        data = json.loads(got.stdout)
        self.assertEqual(data["id"], "PROJ-2")
        self.assertEqual(data["handoff"], "done so far")
        self.assertIsNone(data["take_command"])

    def test_next_nothing_to_take(self):
        got = run("next")
        self.assertEqual(got.returncode, 1)
        self.assertIn("nothing to take", got.stderr)
        self.assertIn("proj", got.stderr)
        self.assertNotIn("Traceback", got.stderr)

    def test_next_project_option(self):
        other = self.tmp / "other"
        other.mkdir()
        run("add", "seed2", cwd=other)
        run("add", "elsewhere", "--status", "todo", owner=True, cwd=other)
        got = run("next", "-p", "OTHE")
        self.assertEqual(got.returncode, 0, got.stderr)
        self.assertIn("OTHE-2", got.stdout)

    def test_setup_is_owner_only(self):
        got = run("setup")
        self.assertEqual(got.returncode, 1)
        self.assertIn("only the owner", got.stderr)
        self.assertNotIn("Traceback", got.stderr)
        self.assertFalse((self.proj / "CLAUDE.md").exists())
        self.assertFalse((self.proj / "AGENTS.md").exists())

    def test_setup_writes_claude_and_agents_md(self):
        (self.proj / "CLAUDE.md").write_text("existing\nbody\n")
        got = run("setup", owner=True)
        self.assertEqual(got.returncode, 0, got.stderr)
        self.assertIn("CLAUDE.md", got.stdout)
        self.assertIn("AGENTS.md", got.stdout)
        claude = (self.proj / "CLAUDE.md").read_text()
        self.assertTrue(claude.startswith("existing\nbody\n"))
        self.assertIn("<!-- stunterm:issues:start -->", claude)
        self.assertIn("<!-- stunterm:issues:end -->", claude)
        self.assertIn("## Issues (Stunterm)", claude)
        self.assertIn("stunt issue next --agent <your tool name>", claude)
        self.assertIn("stunt issue handoff", claude)
        agents = (self.proj / "AGENTS.md").read_text()
        self.assertIn("## Issues (Stunterm)", agents)
        before = (self.proj / "CLAUDE.md").read_bytes()
        agents_before = (self.proj / "AGENTS.md").read_bytes()
        again = run("setup", owner=True)
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertEqual((self.proj / "CLAUDE.md").read_bytes(), before)
        self.assertEqual((self.proj / "AGENTS.md").read_bytes(), agents_before)

    def test_setup_replaces_existing_block_and_keeps_endings(self):
        (self.proj / "CLAUDE.md").write_bytes(
            b"head\r\n<!-- stunterm:issues:start -->\r\nold block\r\n"
            b"<!-- stunterm:issues:end -->\r\ntail\r\n")
        self.assertEqual(run("setup", owner=True).returncode, 0)
        data = (self.proj / "CLAUDE.md").read_bytes()
        self.assertTrue(data.startswith(b"head\r\n"))
        self.assertTrue(data.endswith(b"tail\r\n"))
        self.assertNotIn(b"old block", data)
        self.assertEqual(data.count(b"<!-- stunterm:issues:start -->"), 1)
        self.assertIn(b"## Issues (Stunterm)", data)

    def test_board_file_written_after_changes(self):
        run("add", "boarded", "--status", "todo", owner=True)
        board = self.proj / ".stuntman" / "board.md"
        self.assertTrue(board.exists())
        text = board.read_text(encoding="utf-8")
        self.assertIn("# proj board", text)
        self.assertIn("### PROJ-2 boarded", text)
        self.assertIn("## Todo", text)
        self.assertEqual((self.proj / ".stuntman" / ".gitignore").read_text(), "*\n")

    def test_setup_block_uses_the_file_line_ending(self):
        (self.proj / "CLAUDE.md").write_bytes(b"existing\r\nbody\r\n")
        (self.proj / "AGENTS.md").write_bytes(b"agents\r\n")
        self.assertEqual(run("setup", owner=True).returncode, 0)
        for name in ("CLAUDE.md", "AGENTS.md"):
            data = (self.proj / name).read_bytes()
            self.assertNotIn(b"\n", data.replace(b"\r\n", b""))
            self.assertEqual(run("setup", owner=True).returncode, 0)
            self.assertEqual((self.proj / name).read_bytes(), data)

    def test_setup_rejects_non_utf8_and_writes_nothing(self):
        claude = "keep me\r\n".encode("utf-8")
        bad = b"\xff\xfe not utf-8 \x81"
        (self.proj / "CLAUDE.md").write_bytes(claude)
        (self.proj / "AGENTS.md").write_bytes(bad)
        got = run("setup", owner=True)
        self.assertEqual(got.returncode, 1)
        self.assertIn("not UTF-8", got.stderr)
        self.assertNotIn("Traceback", got.stderr)
        self.assertEqual((self.proj / "CLAUDE.md").read_bytes(), claude)
        self.assertEqual((self.proj / "AGENTS.md").read_bytes(), bad)

    def test_agent_cannot_edit(self):
        made = json.loads(run("add", "x", "--json").stdout)
        r = run("edit", made["id"], "--title", "y")
        self.assertEqual(r.returncode, 1)
        self.assertIn("only the owner", r.stderr)
        self.assertNotIn("Traceback", r.stderr)
        self.assertEqual(run("edit", made["id"], "--title", "y", owner=True).returncode, 0)


if __name__ == "__main__":
    unittest.main()