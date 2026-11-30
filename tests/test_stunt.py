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

        pmset = self.fakebin / "pmset"
        pmset.write_text("#!/bin/sh\necho \"Now drawing from '${FAKE_POWER:-AC Power}'\"\n")
        pmset.chmod(0o755)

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
            "STUNTMAN_ON_BATTERY",
            "STUNTMAN_BASE_URL",
            "FCC_ENV_FILE",
            "OPENCODE_CONFIG",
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

    def fcc(self, text):
        (self.home_dir / ".fcc").mkdir(exist_ok=True)
        (self.home_dir / ".fcc" / ".env").write_text(text)

    def opencode_config(self, config):
        path = self.home_dir / ".config" / "opencode" / "opencode.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(config))

    def worker_calls(self):
        if not self.argv_log.exists():
            return 0
        return len(self.argv_log.read_text().splitlines())

    def assert_refused(self, res, calls_before=0):
        self.assertEqual(res.returncode, 2, res.stdout + res.stderr)
        lines = [l for l in res.stdout.splitlines() if l.strip()]
        self.assertEqual(len(lines), 1)
        data = json.loads(lines[0])
        self.assertTrue(data["is_error"])
        self.assertIn("battery", data["result"])
        self.assertEqual(self.worker_calls(), calls_before)

    BATTERY = {"FAKE_POWER": "Battery Power"}
    LOCAL_FCC = 'MODEL="ollama/qwen3.8:27b-mlx "\nMODEL_OPUS=\nOLLAMA_BASE_URL=http://localhost:11434\n'

    def test_battery_refuses_the_claude_worker_on_a_local_model(self):
        self.fcc(self.LOCAL_FCC)
        for args in (("exec", "x"), ("resume", "sid", "x")):
            with self.subTest(args=args):
                self.assert_refused(self.run_stunt("claude", *args, out=FIXTURES["claude"], extra_env=self.BATTERY))

    def test_battery_refuses_manual_use_too(self):
        self.fcc(self.LOCAL_FCC)
        res = self.run_stunt("claude", "-p", "x", out=FIXTURES["claude"], extra_env=self.BATTERY)
        self.assertEqual(res.returncode, 2)
        self.assertIn("battery", res.stderr)
        self.assertEqual(self.worker_calls(), 0)

    def test_battery_refuses_a_local_gateway_model_id(self):
        self.fcc("MODEL=deepseek/deepseek-flash\n")
        for model in ("anthropic/ollama/qwen", "claude-3-freecc-no-thinking/lmstudio/qwen"):
            with self.subTest(model=model):
                self.assert_refused(self.run_stunt("claude", "exec", "x", out=FIXTURES["claude"], extra_env=self.BATTERY | {"STUNTMAN_MODEL": model}))

    def test_battery_refuses_opencode_on_a_local_model(self):
        self.opencode_config({"model": "mac/qwen", "provider": {"mac": {"options": {"baseURL": "http://127.0.0.1:8000/v1"}}}})
        for model in (None, "ollama/qwen3.8:27b-mlx", "lmstudio/x", "mac/qwen"):
            with self.subTest(model=model):
                env = self.BATTERY | ({"STUNTMAN_MODEL": model} if model else {})
                self.assert_refused(self.run_stunt("opencode", "exec", "x", out=FIXTURES["opencode"], extra_env=env))

    def test_battery_allows_remote_models(self):
        self.opencode_config({"provider": {
            "dgx": {"options": {"baseURL": "http://192.0.2.10:4000/v1"}},
            "ollama": {"options": {"baseURL": "http://192.0.2.10:11434/v1"}},
        }})
        self.fcc("MODEL=ollama/qwen\nOLLAMA_BASE_URL=http://192.0.2.10:11434\n")
        cases = [("claude", None), ("claude", "anthropic/deepseek/deepseek-flash"), ("codex", None), ("agy", None), ("muse", None),
                 ("opencode", "dgx/deepseek"), ("opencode", "ollama/qwen"), ("opencode", "deepseek/deepseek-flash"), ("opencode", None)]
        for backend, model in cases:
            with self.subTest(backend=backend, model=model):
                env = self.BATTERY | ({"STUNTMAN_MODEL": model} if model else {})
                res = self.run_stunt(backend, "exec", "x", out=FIXTURES[backend], extra_env=env)
                self.assertEqual(res.returncode, 0, res.stdout + res.stderr)

    def test_battery_allows_ollama_cloud_models(self):
        res = self.run_stunt("opencode", "exec", "x", out=FIXTURES["opencode"], extra_env=self.BATTERY | {"STUNTMAN_MODEL": "ollama/qwen3-coder:480b-cloud"})
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)

    def test_on_the_charger_local_models_run(self):
        self.fcc(self.LOCAL_FCC)
        res = self.run_stunt("claude", "exec", "x", out=FIXTURES["claude"])
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)

    def test_battery_refusal_can_be_overridden(self):
        self.fcc(self.LOCAL_FCC)
        res = self.run_stunt("claude", "exec", "x", out=FIXTURES["claude"], extra_env=self.BATTERY | {"STUNTMAN_ON_BATTERY": "allow"})
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)

    def test_unreadable_config_does_not_block_a_worker(self):
        path = self.home_dir / ".config" / "opencode" / "opencode.json"
        path.parent.mkdir(parents=True)
        path.write_text("{ // not plain JSON")
        res = self.run_stunt("opencode", "exec", "x", out=FIXTURES["opencode"], extra_env=self.BATTERY | {"STUNTMAN_MODEL": "deepseek/x"})
        self.assertEqual(res.returncode, 0, res.stdout + res.stderr)


if __name__ == "__main__":
    unittest.main()
