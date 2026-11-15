#!/usr/bin/env python3
"""Enforce stunt's output contract: a timeout, exactly one JSON line, a ledger entry."""
import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

ZERO_USAGE = {"input_tokens": 0, "output_tokens": 0, "cache_read_tokens": 0, "cache_write_tokens": 0}
REQUIRED = ("backend", "session_id", "result", "is_error")
DEFAULT_TIMEOUT_S = 3600


def timeout_s():
    val = os.environ.get("STUNTMAN_TIMEOUT")
    if val is None:
        return DEFAULT_TIMEOUT_S
    try:
        n = int(val)
        if n < 0:
            return DEFAULT_TIMEOUT_S
        return n
    except ValueError:
        return DEFAULT_TIMEOUT_S


def error(backend, message):
    return {
        "backend": backend,
        "session_id": None,
        "result": message,
        "is_error": True,
        "usage": dict(ZERO_USAGE),
        "cost_usd": 0,
    }


def parse(stdout_bytes):
    text = stdout_bytes.decode("utf-8", errors="replace")
    lines = [l for l in text.splitlines() if l.strip()]
    if not lines:
        return None
    try:
        d = json.loads(lines[-1])
        if isinstance(d, dict) and all(k in d for k in REQUIRED):
            return d
    except (ValueError, TypeError):
        pass
    return None


def kill_group(proc):
    if os.name == 'nt':
        subprocess.run(['taskkill', '/T', '/F', '/PID', str(proc.pid)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        proc.wait()
        return
    try:
        os.killpg(proc.pid, signal.SIGTERM)
    except OSError:
        return
    try:
        proc.wait(5)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except OSError:
            pass
        try:
            proc.wait()
        except OSError:
            pass


def ledger(entry):
    try:
        path = Path.home() / ".stuntman" / "ledger.jsonl"
        path.parent.mkdir(parents=True, exist_ok=True)
        with open(path, "a", encoding="utf-8") as f:
            f.write(json.dumps(entry) + "\n")
    except OSError:
        pass


def main():
    stunt, backend, verb, *rest = sys.argv[1:]
    limit = timeout_s()
    started = time.time()
    proc = subprocess.Popen(
        [stunt, verb, *rest],
        env=os.environ | {"STUNTMAN_GUARDED": "1"},
        stdout=subprocess.PIPE,
        start_new_session=True,
    )

    def _term_handler(signum, frame):
        kill_group(proc)
        sys.exit(143)

    signal.signal(signal.SIGTERM, _term_handler)

    try:
        out, _ = proc.communicate(timeout=limit or None)
        code = proc.returncode
        result = parse(out)
        if result is None:
            tail = out.decode("utf-8", "replace").strip()[-300:]
            result = error(
                backend,
                f"stunt: {backend} returned no JSON (exit {code})"
                + (f": {tail}" if tail else ""),
            )
        else:
            # Nothing came back (no session, no text): opencode reports that as success, so treat it as an error.
            if code != 0 or (result.get("session_id") is None and not result.get("result")):
                result["is_error"] = True
    except subprocess.TimeoutExpired:
        kill_group(proc)
        code = 124
        result = error(
            backend,
            f"stunt: {backend} timed out after {limit} s (STUNTMAN_TIMEOUT)",
        )
    except KeyboardInterrupt:
        kill_group(proc)
        raise

    print(json.dumps(result), flush=True)
    ledger({
        "ts": round(started, 3),
        "cwd": os.getcwd(),
        "backend": backend,
        "model": os.environ.get("STUNTMAN_MODEL") or None,
        "verb": verb,
        "session_id": result.get("session_id"),
        "is_error": bool(result.get("is_error")),
        "exit": code,
        "duration_s": round(time.time() - started, 1),
        "usage": result.get("usage") or dict(ZERO_USAGE),
        "cost_usd": result.get("cost_usd", 0),
    })
    return 1 if result.get("is_error") else 0


if __name__ == "__main__":
    sys.exit(main())
