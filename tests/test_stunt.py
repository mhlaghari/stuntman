"""Tests for bin/stunt and bin/stuntman_guard.py."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
STUNT = ROOT / "bin" / "stunt"

FIXTURES = {
    "claude": '{"session_id":"c1","result":"ok","is_error":false,"usage":{"input_tokens":5,"output_tokens":2}}\n',
    "opencode": '{"sessionID":"o1","part":{"type":"text","text":"ok"}}\n{"sessionID":"o1","part":{"type":"step-finish","tokens":{"input":5,"output":2}}}\n',
    "codex": '{"type":"thread.started","thread_id":"x1"}\n{"type":"item.completed","item":{"type":"agent_message","text":"ok"}}\n{"type":"turn.completed","usage":{"input_tokens":5,"output_tokens":2}}\n',
    "agy": '{"conversation_id":"a1","status":"SUCCESS","response":"ok","usage":{"input_tokens":5,"output_tokens":2}}\n',
    "muse": '{"stream":{"kind":"session","id":"m1"}}\n{"payload_type":"run.terminal.completed","payload":{"terminal":"completed","text":"ok"}}\n',
}

EXPECTED_SIDS = {
    "claude": "c1",
    "opencode": "o1",
    "codex": "x1",
    "agy": "a1",
    "muse": "m1",
}

BACKENDS = ("claude", "opencode", "codex", "agy", "muse")

FAKE_BIN_SCRIPT = """#!/usr/bin/env python3
import json, os, sys, time
with open(os.environ["FAKE_ARGV_LOG"], "a") as f:
    f.write(json.dumps([os.path.basename(sys.argv[0])] + sys.argv[1:]) + "\\n")
time.sleep(float(os.environ.get("FAKE_SLEEP", "0")))
if os.environ.get("FAKE_OUT"):
    sys.stdout.write(open(os.environ["FAKE_OUT"]).read())
sys.exit(int(os.environ.get("FAKE_EXIT", "0")))
"""


class StuntTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="stuntman_test_")
        self.addCleanup(self.temp.cleanup)
        self.tmp_dir = Path(self.temp.name)
        self.home_dir = self.tmp_dir / "home"
        self.home_dir.mkdir()
        self.fakebin = self.tmp_dir / "fakebin"
        self.fakebin.mkdir()
        self.argv_log = self.tmp_dir / "argv.jsonl"

        for name in ("codex", "agy", "opencode", "muse", "fcc-claude"):
            bin_path = self.fakebin / name
            bin_path.write_text(FAKE_BIN_SCRIPT)
            bin_path.chmod(0o755)

        self.base_env = dict(os.environ)
        self.base_env["PATH"] = f"{self.fakebin}:{os.environ.get('PATH', '')}"
        self.base_env["HOME"] = str(self.home_dir)
        self.base_env["FAKE_ARGV_LOG"] = str(self.argv_log)
        for k in (
            "STUNTMAN_WORKER",
            "STUNTMAN_MODEL",
            "STUNTMAN_TIMEOUT",
            "STUNTMAN_GUARDED",
            "STUNTMAN_FLOOR_WRAPPED",
        ):
            self.base_env.pop(k, None)

    def run_stunt(self, backend, *args, out=None, exit=0, sleep=0, extra_env=None):
        env = dict(self.base_env)
        if backend is not None:
            env["STUNTMAN_WORKER"] = backend
        if out is not None:
            fixture_path = self.tmp_dir / f"fake_out_{time.time_ns()}.txt"
            fixture_path.write_text(out)
            env["FAKE_OUT"] = str(fixture_path)
        env["FAKE_EXIT"] = str(exit)
        env["FAKE_SLEEP"] = str(sleep)
        if extra_env:
            env.update(extra_env)
        return subprocess.run(
            [str(STUNT), *args],
            capture_output=True,
            text=True,
            timeout=60,
            cwd=str(self.tmp_dir),
            env=env,
        )

    def test_valid_output_is_one_json_line(self):
        for backend in BACKENDS:
            with self.subTest(backend=backend):
                res = self.run_stunt(backend, "exec", "x", out=FIXTURES[backend])
                self.assertEqual(res.returncode, 0)
                lines = [l for l in res.stdout.splitlines() if l.strip()]
                self.assertEqual(len(lines), 1)
                data = json.loads(lines[0])
                self.assertFalse(data["is_error"])
                self.assertEqual(data["result"].strip(), "ok")
                self.assertEqual(data["session_id"], EXPECTED_SIDS[backend])

    def test_empty_output_is_an_error_not_a_crash(self):
        for backend in BACKENDS:
            with self.subTest(backend=backend):
                res = self.run_stunt(backend, "exec", "x", out="")
                lines = [l for l in res.stdout.splitlines() if l.strip()]
                self.assertEqual(len(lines), 1)
                data = json.loads(lines[0])
                self.assertTrue(data["is_error"])
                self.assertNotIn("Traceback", res.stdout + res.stderr)
                self.assertNotEqual(res.returncode, 0)

    def test_garbage_output_is_an_error(self):
        for backend in BACKENDS:
            with self.subTest(backend=backend):
                res = self.run_stunt(backend, "exec", "x", out="Error: 401\n")
                lines = [l for l in res.stdout.splitlines() if l.strip()]
                self.assertEqual(len(lines), 1)
                data = json.loads(lines[0])
                self.assertTrue(data["is_error"])

    def test_nonzero_exit_is_an_error(self):
        for backend in BACKENDS:
            with self.subTest(backend=backend):
                res = self.run_stunt(backend, "exec", "x", out=FIXTURES[backend], exit=3)
                lines = [l for l in res.stdout.splitlines() if l.strip()]
                self.assertEqual(len(lines), 1)
                data = json.loads(lines[0])
                self.assertTrue(data["is_error"])

    def test_unknown_backend_is_rejected(self):
        res = self.run_stunt("codxe", "exec", "x")
        self.assertEqual(res.returncode, 2)
        lines = [l for l in res.stdout.splitlines() if l.strip()]
        self.assertEqual(len(lines), 1)
        data = json.loads(lines[0])
        self.assertTrue(data["is_error"])
        self.assertIn("codxe", data["result"])
        self.assertTrue(
            not self.argv_log.exists() or self.argv_log.read_text().strip() == ""
        )

    def test_timeout_kills_the_worker(self):
        t0 = time.time()
        res = self.run_stunt(
            "codex",
            "exec",
            "x",
            out=FIXTURES["codex"],
            sleep=30,
            extra_env={"STUNTMAN_TIMEOUT": "1"},
        )
        elapsed = time.time() - t0
        self.assertLess(elapsed, 15)
        lines = [l for l in res.stdout.splitlines() if l.strip()]
        self.assertEqual(len(lines), 1)
        data = json.loads(lines[0])
        self.assertTrue(data["is_error"])
        self.assertIn("timed out", data["result"])

    def test_ledger_records_each_call(self):
        res = self.run_stunt("codex", "exec", "x", out=FIXTURES["codex"])
        self.assertEqual(res.returncode, 0)
        ledger_path = self.home_dir / ".stuntman" / "ledger.jsonl"
        self.assertTrue(ledger_path.exists())
        lines = [l for l in ledger_path.read_text().splitlines() if l.strip()]
        self.assertEqual(len(lines), 1)
        entry = json.loads(lines[0])
        self.assertEqual(entry["backend"], "codex")
        self.assertEqual(entry["verb"], "exec")
        self.assertFalse(entry["is_error"])
        self.assertEqual(entry["exit"], 0)

    def test_scout_codex_is_read_only(self):
        res = self.run_stunt("codex", "scout", "q", out=FIXTURES["codex"])
        self.assertEqual(res.returncode, 0)
        self.assertTrue(self.argv_log.exists())
        codex_calls = [
            json.loads(line)
            for line in self.argv_log.read_text().splitlines()
            if line.strip() and json.loads(line)[0] == "codex"
        ]
        self.assertTrue(len(codex_calls) >= 1)
        argv = codex_calls[0]
        self.assertIn("-s", argv)
        s_idx = argv.index("-s")
        self.assertLess(s_idx + 1, len(argv))
        self.assertEqual(argv[s_idx + 1], "read-only")
        self.assertNotIn("workspace-write", argv)

    def test_scout_agy_uses_plan_mode(self):
        res = self.run_stunt("agy", "scout", "q", out=FIXTURES["agy"])
        self.assertEqual(res.returncode, 0)
        self.assertTrue(self.argv_log.exists())
        agy_calls = [
            json.loads(line)
            for line in self.argv_log.read_text().splitlines()
            if line.strip() and json.loads(line)[0] == "agy"
        ]
        self.assertTrue(len(agy_calls) >= 1)
        argv = agy_calls[0]
        self.assertIn("--mode", argv)
        mode_idx = argv.index("--mode")
        self.assertLess(mode_idx + 1, len(argv))
        self.assertEqual(argv[mode_idx + 1], "plan")
        self.assertIn("--settings", argv)
        self.assertNotIn("--dangerously-skip-permissions", argv)

    def test_scout_refuses_backends_without_read_only(self):
        res = self.run_stunt("opencode", "scout", "q")
        self.assertNotEqual(res.returncode, 0)
        lines = [l for l in res.stdout.splitlines() if l.strip()]
        self.assertEqual(len(lines), 1)
        data = json.loads(lines[0])
        self.assertTrue(data["is_error"])
        if self.argv_log.exists():
            opencode_calls = [
                json.loads(line)
                for line in self.argv_log.read_text().splitlines()
                if line.strip() and json.loads(line)[0] == "opencode"
            ]
            self.assertEqual(len(opencode_calls), 0)


if __name__ == "__main__":
    unittest.main()
