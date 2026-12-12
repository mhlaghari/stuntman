"""Tests for the free worker (bin/free-models), with a fake opencode. No network."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
STUNT = ROOT / "bin" / "stunt"
FREE = ROOT / "bin" / "free-models"

MODELS = ["opencode/big-pickle", "opencode/iceman-free", "opencode/muse-ember-1.1-free",
          "openrouter/meta/muse-ember-1.1:free"]

# FAKE_BEHAVIOUR maps a model to free-limit or retry-429; everything else succeeds.
# The events copy what opencode 2.4.3 printed against a server that returned 429.
FAKE_OPENCODE = """#!/usr/bin/env python3
import json, os, sys, time
args = sys.argv[1:]
if args == ["models"]:
    print("\\n".join(json.loads(os.environ["FAKE_MODELS"])))
    sys.exit()
with open(os.environ["FAKE_ARGV_LOG"], "a") as f:
    f.write(json.dumps(args) + "\\n")
model = args[args.index("--model") + 1]
sid = args[args.index("--session") + 1] if "--session" in args else "s-" + model.split("/")[-1]
def say(event):
    print(json.dumps(dict(event, sessionID=sid)), flush=True)
behaviour = json.loads(os.environ.get("FAKE_BEHAVIOUR", "{}")).get(model)
if behaviour == "free-limit":
    say({"type": "error", "error": {"type": "provider.free-limit", "status": 429, "retryAfterMs": 70000000}})
    sys.exit(1)
if behaviour == "retry-429":
    say({"type": "tool_use", "part": {"type": "tool"}})
    for n in (2, 3):
        say({"type": "retry", "attempt": n, "error": {"type": "provider.rate-limit", "status": 429}})
    time.sleep(60)
say({"type": "text", "part": {"type": "text", "text": "ok"}})
say({"type": "step_finish", "part": {"type": "step-finish", "tokens": {"input": 5, "output": 2}}})
"""


class FreeWorkerTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="stuntman_free_")
        self.addCleanup(temp.cleanup)
        self.tmp = Path(temp.name)
        fakebin = self.tmp / "fakebin"
        fakebin.mkdir()
        (fakebin / "opencode").write_text(FAKE_OPENCODE)
        (fakebin / "opencode").chmod(0o755)
        self.home = self.tmp / "home"
        (self.home / ".stuntman").mkdir(parents=True)
        free = {"cost": {"input": 0, "output": 0}, "tool_call": True, "release_date": "2020-01-01"}
        catalog = {}
        for ref in MODELS + ["kilo/stealth/glyph-cluster"]:
            service, name = ref.split("/", 1)
            catalog.setdefault(service, {"models": {}})["models"][name] = free
        catalog["opencode"]["models"]["paid"] = dict(free, cost={"input": 1, "output": 2})
        catalog["kilo"]["models"]["openrouter/auto"] = free
        self.catalog = self.home / ".stuntman" / "models.json"
        self.catalog.write_text(json.dumps(catalog))
        self.argv_log = self.tmp / "argv.jsonl"
        self.env = {k: v for k, v in os.environ.items() if not k.startswith("STUNTMAN_")}
        self.env.update(PATH=f"{fakebin}:{os.environ['PATH']}", HOME=str(self.home),
                        FAKE_ARGV_LOG=str(self.argv_log), FAKE_MODELS=json.dumps(MODELS))

    def stunt(self, *args, behaviour=None):
        env = dict(self.env, STUNTMAN_WORKER="free", FAKE_BEHAVIOUR=json.dumps(behaviour or {}))
        done = subprocess.run([str(STUNT), *args], capture_output=True, text=True,
                              env=env, cwd=self.tmp, timeout=40)
        lines = done.stdout.strip().splitlines()
        self.assertEqual(len(lines), 1, done.stdout + done.stderr)
        return json.loads(lines[0])

    def runs(self):
        return [json.loads(line) for line in self.argv_log.read_text().splitlines()]

    def test_success_reports_the_model_used(self):
        out = self.stunt("exec", "x")
        self.assertFalse(out["is_error"])
        self.assertEqual(out["result"], "ok")
        self.assertIn(out["model"], MODELS)
        self.assertEqual(out["usage"]["input_tokens"], 5)

    def test_consecutive_tasks_spread_across_limits(self):
        used = [self.stunt("exec", "x")["model"] for _ in range(3)]
        # Muse Ember on OpenCode, the OpenCode shared pool and OpenRouter are three limits.
        self.assertEqual(sorted(used), sorted(["opencode/muse-ember-1.1-free", "opencode/big-pickle",
                                               "openrouter/meta/muse-ember-1.1:free"]))

    def test_free_limit_rests_the_whole_shared_pool(self):
        limited = {"opencode/big-pickle": "free-limit", "opencode/muse-ember-1.1-free": "free-limit",
                   "openrouter/meta/muse-ember-1.1:free": "free-limit"}
        out = self.stunt("exec", "x", behaviour=limited)
        self.assertTrue(out["is_error"])
        # iceman shares big-pickle's limit, so it is never tried.
        self.assertNotIn("opencode/iceman-free", out["tried"])
        self.assertEqual(len(out["tried"]), 3)
        again = self.stunt("exec", "x")
        self.assertTrue(again["is_error"])
        self.assertIn("resting", again["result"])

    def test_retry_loop_is_cut_off_and_the_session_carries_on(self):
        limited = {"opencode/muse-ember-1.1-free": "retry-429"}
        out = self.stunt("exec", "build it", behaviour=limited)
        self.assertFalse(out["is_error"])
        self.assertEqual(out["tried"][0], "opencode/muse-ember-1.1-free")
        second = self.runs()[1]
        self.assertEqual(second[second.index("--session") + 1], "s-muse-ember-1.1-free")
        self.assertIn("stopped partway", second[1])
        self.assertIn("build it", second[1])

    def test_resume_returns_to_the_same_model(self):
        first = self.stunt("exec", "x")
        self.stunt("exec", "y")
        out = self.stunt("resume", first["session_id"], "fix it")
        self.assertEqual(out["model"], first["model"])
        self.assertEqual(out["session_id"], first["session_id"])

    def test_named_models_are_the_only_ones_used(self):
        self.env["STUNTMAN_MODEL"] = "iceman,openrouter/meta/muse-ember"
        used = [self.stunt("exec", "x")["model"] for _ in range(3)]
        self.assertEqual(set(used), {"opencode/iceman-free", "openrouter/meta/muse-ember-1.1:free"})

    def test_a_named_model_that_is_not_free_is_reported(self):
        self.env["STUNTMAN_MODEL"] = "opencode/paid"
        out = self.stunt("exec", "x")
        self.assertTrue(out["is_error"])
        self.assertIn("no free model matches", out["result"])
        self.assertFalse(self.argv_log.exists())

    def test_scout_is_refused(self):
        out = self.stunt("scout", "q")
        self.assertTrue(out["is_error"])
        self.assertFalse(self.argv_log.exists())

    def listing(self):
        done = subprocess.run([str(FREE)], capture_output=True, text=True, env=self.env, timeout=40)
        self.assertEqual(done.returncode, 0, done.stderr)
        return done.stdout

    def test_list_marks_new_models_and_unconnected_services(self):
        first = self.listing()
        self.assertIn("opencode auth login kilo", first)
        self.assertNotIn("NEW", first)
        self.assertNotIn("paid", first)
        self.assertNotIn("openrouter/auto", first)
        data = json.loads(self.catalog.read_text())
        data["opencode"]["models"]["fresh-stealth-free"] = data["opencode"]["models"]["big-pickle"]
        self.catalog.write_text(json.dumps(data))
        self.assertIn("NEW fresh-stealth-free", self.listing())


if __name__ == "__main__":
    unittest.main()
