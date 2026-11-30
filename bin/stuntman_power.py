#!/usr/bin/env python3
"""Refuse a worker whose model runs on this computer while it is on battery.

Usage: stuntman_power.py <backend> [verb]. Exit 3 = refused. exec, resume and scout get stunt's
one JSON line on stdout; manual use gets the message on stderr. A model on another machine
(a GPU box, a cloud API) is never refused. STUNTMAN_ON_BATTERY=allow turns this off.
"""
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlparse

from stuntman_guard import error

# Model servers people run on their own machine -> free-claude-code's base URL setting.
RUNNERS = {"ollama": "OLLAMA_BASE_URL", "lmstudio": "LM_STUDIO_BASE_URL", "llamacpp": "LLAMACPP_BASE_URL", "llama.cpp": ""}
RUNNER_PORTS = (11434, 1234, 8080)
GATEWAY_PREFIXES = ("anthropic", "claude-3-freecc-no-thinking")


def on_battery():
    try:
        out = subprocess.run(["pmset", "-g", "batt"], capture_output=True, text=True, timeout=5).stdout
    except (OSError, subprocess.TimeoutExpired):
        return False  # no pmset: not a Mac
    return "Battery Power" in out


def on_this_computer(url):
    return urlparse(url).hostname in ("localhost", "127.0.0.1", "::1", "0.0.0.0")


def fcc_settings():
    settings = {}
    for path in (Path.home() / ".fcc" / ".env", Path(os.environ.get("FCC_ENV_FILE") or os.devnull)):
        try:
            lines = path.read_text(encoding="utf-8").splitlines()
        except OSError:
            continue
        for line in lines:
            key, sep, value = line.partition("=")
            if sep:
                settings[key.strip()] = value.strip().strip("\"'").strip()
    return settings


def claude_model():
    if not shutil.which("fcc-claude"):
        # A proxy on this computer can send the work anywhere; a model server cannot.
        url = os.environ.get("STUNTMAN_BASE_URL", "")
        return url if on_this_computer(url) and urlparse(url).port in RUNNER_PORTS else None
    settings = fcc_settings()
    prefix, _, ref = os.environ.get("STUNTMAN_MODEL", "").partition("/")
    # Without an explicit model Claude Code uses several tiers, so any local one counts.
    refs = [ref] if prefix in GATEWAY_PREFIXES else [settings.get(k, "") for k in ("MODEL", "MODEL_OPUS", "MODEL_SONNET", "MODEL_HAIKU")]
    for ref in refs:
        key = RUNNERS.get(ref.partition("/")[0])
        if key and on_this_computer(settings.get(key) or "http://localhost"):
            return ref
    return None


def opencode_model():
    model, url = os.environ.get("STUNTMAN_MODEL", ""), None
    configs = []
    for path in (Path.home() / ".config/opencode/opencode.json", Path(os.environ.get("OPENCODE_CONFIG") or os.devnull), Path("opencode.json")):
        try:
            config = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if isinstance(config, dict):
            configs.append(config)
    if not model:
        model = next((c["model"] for c in reversed(configs) if c.get("model")), "")
    provider = model.partition("/")[0]
    for config in configs:
        url = ((config.get("provider") or {}).get(provider) or {}).get("options", {}).get("baseURL") or url
    local = on_this_computer(url) if url else provider in RUNNERS
    return model if local else None


def local_model(backend):
    model = {"claude": claude_model, "opencode": opencode_model}.get(backend, lambda: None)()
    # Ollama's cloud models (…:cloud, …-cloud) do not run here.
    return None if not model or model.endswith("cloud") else model


def main():
    backend, verb = sys.argv[1], (sys.argv[2:] or [""])[0]
    if os.environ.get("STUNTMAN_ON_BATTERY") == "allow":
        return 0
    model = local_model(backend)
    if not model or not on_battery():
        return 0
    message = (f"stunt: on battery, and the {backend} worker would run {model} on this computer. Plug in the charger, "
               "choose a worker that runs elsewhere (STUNTMAN_WORKER=codex), or set STUNTMAN_ON_BATTERY=allow")
    if verb in ("exec", "resume", "scout"):
        print(json.dumps(error(backend, message)))
    else:
        print(message, file=sys.stderr)
    return 3


if __name__ == "__main__":
    sys.exit(main())
