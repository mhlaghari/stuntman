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


def run(*args, owner=False, env=None):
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
        cwd=str(_CWD),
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

    def test_agent_cannot_edit(self):
        made = json.loads(run("add", "x", "--json").stdout)
        r = run("edit", made["id"], "--title", "y")
        self.assertEqual(r.returncode, 1)
        self.assertIn("only the owner", r.stderr)
        self.assertNotIn("Traceback", r.stderr)
        self.assertEqual(run("edit", made["id"], "--title", "y", owner=True).returncode, 0)


if __name__ == "__main__":
    unittest.main()