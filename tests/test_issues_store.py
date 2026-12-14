import os
import subprocess
import sys
import tempfile
import textwrap
import unittest
from pathlib import Path

BIN = str(Path(__file__).resolve().parents[1] / "bin")
if BIN not in sys.path:
    sys.path.insert(0, BIN)

from stuntman_issue_rules import Refused
from stuntman_issues import (
    activity,
    add,
    comment,
    delete,
    edit,
    find_project,
    get,
    home,
    list_issues,
    open_db,
    project_for,
    project_root,
    update,
)

WORKER = textwrap.dedent("""
    import sys
    sys.path.insert(0, {bin!r})
    import stuntman_issues as store
    conn = store.open_db()
    proj = store.find_project(conn, "CHIT")
    for i in range(25):
        store.add(conn, proj, "issue %d" % i, by="agent")
    conn.close()
""")


class TestIssueStore(unittest.TestCase):
    def setUp(self):
        self._saved_home = os.environ.get("STUNTERM_HOME")
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        os.environ["STUNTERM_HOME"] = str(self.tmp)
        self.db = open_db()

    def tearDown(self):
        self.db.close()
        if self._saved_home is None:
            os.environ.pop("STUNTERM_HOME", None)
        else:
            os.environ["STUNTERM_HOME"] = self._saved_home
        self._tmp.cleanup()

    def project(self, name):
        folder = self.tmp / name
        folder.mkdir()
        return project_for(self.db, str(folder))

    def git(self, *args, cwd=None):
        proc = subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, check=False)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        return proc.stdout.strip()

    def make_repo(self):
        self.repo = self.tmp / "repo"
        self.repo.mkdir()
        self.git("init", cwd=self.repo)
        (self.repo / "src").mkdir()
        (self.repo / "f.txt").write_text("x")
        self.git("add", "f.txt", cwd=self.repo)
        self.git("-c", "user.name=t", "-c", "user.email=t@example.invalid",
                 "commit", "-m", "one", cwd=self.repo)
        self.worktree = self.tmp / "worktree"
        self.git("worktree", "add", str(self.worktree), cwd=self.repo)

    def test_submodule_folder_is_its_own_project(self):
        self.make_repo()
        origin = self.tmp / "origin"
        origin.mkdir()
        self.git("init", cwd=origin)
        (origin / "a.txt").write_text("a")
        self.git("add", "a.txt", cwd=origin)
        self.git("-c", "user.name=t", "-c", "user.email=t@example.invalid",
                 "commit", "-m", "one", cwd=origin)
        self.git("-c", "protocol.file.allow=always", "submodule", "add",
                 str(origin), "sub", cwd=self.repo)
        sub = self.repo / "sub"
        self.assertTrue((sub / "a.txt").exists())
        self.assertEqual(project_root(str(sub)), str(sub.resolve()))

    def test_subfolder_and_worktree_are_one_project(self):
        self.make_repo()
        a = project_for(self.db, str(self.repo))
        self.assertEqual(project_for(self.db, str(self.repo / "src")).key, a.key)
        self.assertEqual(project_for(self.db, str(self.worktree)).key, a.key)

    def test_odd_names_and_case(self):
        d = self.tmp / "ERDC%20- Phase 2"
        d.mkdir()
        a = project_for(self.db, str(d))
        self.assertEqual(a.name, "ERDC%20- Phase 2")
        self.assertEqual(a.key, "ERDC")
        try:
            insensitive = os.path.samefile(str(d), str(d).upper())
        except OSError:
            insensitive = False
        if insensitive:
            self.assertEqual(project_for(self.db, str(d).upper()).key, a.key)

    def test_keys_collide_and_numbers_are_never_reused(self):
        one, two = self.project("chit-api"), self.project("chit-web")
        self.assertEqual((one.key, two.key), ("CHIT", "CHIT2"))
        first = add(self.db, one, "a")
        delete(self.db, first.id)
        self.assertEqual(add(self.db, one, "b").id, "CHIT-2")

    def test_home_and_missing_project(self):
        self.assertIsNone(project_root(str(Path.home())))
        self.assertIsNone(project_root(Path.home().anchor))
        with self.assertRaises(Refused):
            project_for(self.db, str(Path.home()))

    def test_update_records_activity(self):
        i = add(self.db, self.project("chit"), "a", status="todo")
        update(self.db, i.id, "review", "agent", message="done it", by="t7")
        self.assertEqual(get(self.db, i.id).status, "in_review")
        self.assertIn("done it", [row[3] for row in activity(self.db, i.id)])

    def test_parallel_writers_lose_nothing(self):
        self.project("chit")
        script = WORKER.format(bin=BIN)
        env = dict(os.environ)
        env["STUNTERM_HOME"] = str(self.tmp)
        procs = [subprocess.Popen([sys.executable, "-c", script], env=env)
                 for _ in range(2)]
        for proc in procs:
            _, err = proc.communicate(timeout=120)
            self.assertEqual(proc.returncode, 0, err)
        self.assertEqual(sorted(i.number for i in list_issues(self.db)), list(range(1, 51)))

    def test_corrupt_database_is_left_alone(self):
        self.db.close()
        path = home() / "issues.db"
        path.write_bytes(b"not a database" * 100)
        with self.assertRaises(Refused):
            open_db()
        self.assertEqual(path.read_bytes(), b"not a database" * 100)

    def test_ids_accept_case_and_spaces(self):
        proj = self.project("chit")
        made = add(self.db, proj, "a")
        self.assertEqual(get(self.db, " chit-1 ").id, made.id)
        for bad in ("CHIT-999", "1", "nonsense", ""):
            with self.assertRaises(Refused):
                get(self.db, bad)

    def test_validation_refusals(self):
        proj = self.project("chit")
        for kwargs in ({"title": "  "}, {"title": "a", "priority": "huge"},
                       {"title": "a", "status": "shipped"},
                       {"title": "a", "assignee": "has space"}):
            with self.assertRaises(Refused):
                add(self.db, proj, **kwargs)
        ok = add(self.db, proj, "a", assignee="a.b_c:d-e", priority="low")
        self.assertEqual(ok.assignee, "a.b_c:d-e")

    def test_edit_comment_delete(self):
        i = add(self.db, self.project("chit"), "old", by="owner")
        edit(self.db, " chit-1 ", title="new", priority="high", by="t7")
        got = get(self.db, i.id)
        self.assertEqual((got.title, got.priority), ("new", "high"))
        comment(self.db, i.id, "looks good", by="t7")
        kinds = [(row[2], row[3]) for row in activity(self.db, i.id)]
        self.assertIn(("created", "old"), kinds)
        self.assertIn(("edit", "title: old -> new; priority: none -> high"), kinds)
        self.assertIn(("comment", "looks good"), kinds)
        delete(self.db, " CHIT-1 ")
        with self.assertRaises(Refused):
            get(self.db, i.id)
        self.assertEqual(activity(self.db, i.id), [])

    def test_find_project_by_key_and_name(self):
        proj = self.project("chit-api")
        self.assertEqual(find_project(self.db, "chit").key, proj.key)
        self.assertEqual(find_project(self.db, "CHIT-API").key, proj.key)
        with self.assertRaises(Refused):
            find_project(self.db, "nope")

    def test_db_survives_reopen(self):
        proj = self.project("chit")
        add(self.db, proj, "a")
        self.db.close()
        self.db = open_db()
        again = project_for(self.db, str(self.tmp / "chit"))
        self.assertEqual(again.key, proj.key)
        self.assertEqual([i.id for i in list_issues(self.db)], ["CHIT-1"])


if __name__ == "__main__":
    unittest.main()