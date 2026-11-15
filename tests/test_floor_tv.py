"""Tests for Stuntman TV (bin/floor-tv)."""
import contextlib
import importlib.machinery
import importlib.util
import io
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]

loader = importlib.machinery.SourceFileLoader("floor_tv_under_test", str(ROOT / "bin/floor-tv"))
spec = importlib.util.spec_from_loader(loader.name, loader)
tv = importlib.util.module_from_spec(spec)
loader.exec_module(tv)


def agent(state, age=10, host="claude", worker=False, project="p"):
    return {
        "state": state,
        "age_s": age,
        "host": host,
        "worker": worker,
        "project": project,
    }


class FloorTVTests(unittest.TestCase):
    def test_short_age(self):
        self.assertEqual(tv.short_age(30), "now")
        self.assertEqual(tv.short_age(125), "2m")
        self.assertEqual(tv.short_age(7300), "2h")
        self.assertEqual(tv.short_age(59.9), "now")

    def test_clip(self):
        cleaned = tv.clip("  hello   **bold**   and   `code`  text   ", 50)
        self.assertEqual(cleaned, "hello bold and code text")
        long_text = "a" * 50
        clipped = tv.clip(long_text, 18)
        self.assertEqual(len(clipped), 18)
        self.assertTrue(clipped.endswith("…"))
        self.assertEqual(clipped, "a" * 17 + "…")

    def test_flatten(self):
        feed = {
            "rooms": [
                {
                    "name": "alpha",
                    "agents": [
                        {"id": "a1", "host": "claude"},
                        {"id": "a2", "host": "codex"},
                    ],
                },
                {
                    "name": "beta",
                    "agents": [
                        {"id": "b1", "host": "agy"},
                    ],
                },
            ]
        }
        flat = tv.flatten(feed)
        self.assertEqual(len(flat), 3)
        self.assertEqual(flat[0]["project"], "alpha")
        self.assertEqual(flat[1]["project"], "alpha")
        self.assertEqual(flat[2]["project"], "beta")
        self.assertEqual(tv.flatten({}), [])

    def test_needs(self):
        agents = [
            agent("needs_input", age=10, project="p1"),
            agent("needs_input", age=500, project="p2"),
            agent("needs_input", age=90, project="p3"),
            agent("needs_input", age=3000, project="p4"),
            agent("needs_input", age=20, project="p5"),
        ]
        res = tv.layout(agents)
        self.assertEqual([n["age"] for n in res["needs"]], ["50m", "8m", "1m"])
        self.assertEqual(res["needs_total"], 5)
        self.assertEqual(res["needs_more"], 2)

    def test_working_groups(self):
        agents = [
            agent("thinking", host="claude", worker=False, project="a"),
            agent("running", host="agy", worker=True, project="a"),
            agent("thinking", host="claude", worker=False, project="b"),
        ]
        res = tv.layout(agents)
        self.assertEqual(res["working_total"], 3)
        self.assertEqual(len(res["working"]), 2)
        self.assertEqual(res["working"][0]["project"], "a")
        self.assertEqual(res["working"][0]["skins"], ["claude", "gemini"])
        self.assertEqual(res["working"][0]["anim"], "riff")
        self.assertEqual(res["working"][1]["project"], "b")
        self.assertEqual(res["working"][1]["skins"], ["claude"])
        self.assertEqual(res["working"][1]["anim"], "horns")

    def test_orphan_worker(self):
        agents = [
            agent("running", host="opencode", worker=True, project="x"),
        ]
        res = tv.layout(agents)
        self.assertEqual(len(res["working"]), 1)
        self.assertEqual(res["working"][0]["project"], "x")
        self.assertEqual(res["working"][0]["skins"], ["deepseek"])
        self.assertEqual(res["working"][0]["anim"], "riff")

    def test_skins_capped_at_three(self):
        agents = [
            agent("running", host="claude", worker=False, project="proj"),
            agent("running", host="codex", worker=True, project="proj"),
            agent("running", host="agy", worker=True, project="proj"),
            agent("running", host="opencode", worker=True, project="proj"),
        ]
        res = tv.layout(agents)
        self.assertEqual(len(res["working"]), 1)
        self.assertEqual(res["working"][0]["skins"], ["claude", "codex", "gemini"])

    def test_slots(self):
        agents_5 = [agent("running", project=f"p{i}") for i in range(5)]
        res0 = tv.layout(agents_5)
        self.assertEqual(len(res0["working"]), 3)
        self.assertEqual(res0["working_more"], 2)

        needs_3 = [agent("needs_input", age=i * 10, project=f"need{i}") for i in range(3)]
        res3 = tv.layout(needs_3 + agents_5)
        self.assertEqual(len(res3["working"]), 1)
        self.assertEqual(res3["working_more"], 4)

    def test_failed_and_ignored_states(self):
        agents = [
            agent("failed", age=100),
            agent("failed", age=3599),
            agent("failed", age=3600),
            agent("failed", age=5000),
            agent("done", age=10),
            agent("ended", age=10),
            agent("ghost", age=10),
            agent("idle", age=10),
            agent("silent", age=10),
        ]
        res = tv.layout(agents)
        self.assertEqual(res["failed"], 2)
        self.assertEqual(res["needs_total"], 0)
        self.assertEqual(res["working_total"], 0)

    def test_skin_for(self):
        self.assertEqual(tv.skin_for("unknown"), "laghari")
        self.assertEqual(tv.skin_for("agy"), "gemini")

    def test_tv_off_no_pid(self):
        with tempfile.TemporaryDirectory() as td:
            fake_pid = Path(td) / "tv.pid"
            with patch.object(tv, "PID_FILE", fake_pid):
                buf = io.StringIO()
                with contextlib.redirect_stdout(buf):
                    ret = tv.tv_off()
                self.assertEqual(ret, 0)
                self.assertIn("Stuntman TV is not on.", buf.getvalue())

    def test_tv_off_stale_pid(self):
        with tempfile.TemporaryDirectory() as td:
            fake_pid = Path(td) / "tv.pid"
            proc = subprocess.Popen([sys.executable, "-c", "pass"])
            proc.wait()
            fake_pid.write_text(str(proc.pid), encoding="utf-8")
            self.assertTrue(fake_pid.is_file())
            with patch.object(tv, "PID_FILE", fake_pid):
                buf = io.StringIO()
                with contextlib.redirect_stdout(buf):
                    ret = tv.tv_off()
                self.assertEqual(ret, 0)
                self.assertIn("Stuntman TV is not on.", buf.getvalue())
                self.assertFalse(fake_pid.exists())

    def test_sprite_strips(self):
        assets_dir = ROOT / "skills/floor/board/assets"
        for skin in ("claude", "codex", "gemini", "deepseek", "laghari"):
            path = assets_dir / f"tv-{skin}.gif"
            self.assertTrue(path.is_file(), f"{path} missing")
            data = path.read_bytes()
            self.assertTrue(data.startswith(b"GIF8"), f"{path} header is not GIF8")
            w = int.from_bytes(data[6:8], "little")
            h = int.from_bytes(data[8:10], "little")
            self.assertEqual(w, 330, f"{path} width != 330")
            self.assertEqual(h, 24, f"{path} height != 24")


if __name__ == "__main__":
    unittest.main()
