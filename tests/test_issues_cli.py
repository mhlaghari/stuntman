import json
import os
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

    def test_agent_cannot_edit(self):
        made = json.loads(run("add", "x", "--json").stdout)
        r = run("edit", made["id"], "--title", "y")
        self.assertEqual(r.returncode, 1)
        self.assertIn("only the owner", r.stderr)
        self.assertNotIn("Traceback", r.stderr)
        self.assertEqual(run("edit", made["id"], "--title", "y", owner=True).returncode, 0)


if __name__ == "__main__":
    unittest.main()