# Codex-led local Qwen harness trial — 2026-09-16

**Result: passed after one worker review round; no lead implementation edits.**
The user asked to try the harness from Codex and recalled Qwen 27B / Swift.
The harness remains an experimental profile of the existing delegate workflow;
this run does not add a shipped `harness` skill or an automatic harness engine.

## Setup

- Host: Codex, planning, acceptance checks, and review.
- Installed Stuntman bundle: `0.13.2+codex.20260916005800`.
- Worker: OpenCode `1.18.3` → local Ollama → `qwen27-64k`
  (based on `qwen3.8:27b-mlx`, 64K context, 32K configured output limit).
- Model option: `reasoningEffort: medium`, verified in OpenCode's resolved
  configuration. Effective runtime reasoning behavior was not instrumented.
  Both main and small models were pinned to Ollama, the only enabled provider.
- Fresh directory: `~/.stuntman/harness-test/orbit-lab-qwen-medium-20260916T151555Z/`.
- OpenCode session: `ses_f5535b8b1ffeufLP2P5ZrfNICM`.
- Task: rebuild Orbit Lab from the unchanged saved `orbit-lab/SPEC.md`.
  The saved `gate.mjs` and Modelfile were also preserved unchanged. The worker
  was explicitly instructed to run the supplied gate and not read prior builds.

## Measured results

| Phase | Wall time | Input tokens | Output tokens | Cache-read tokens | Outcome |
| --- | ---: | ---: | ---: | ---: | --- |
| Initial build | 994.11 s (16m 34s) | 60,499 | 19,852 | 295,474 | Saved gate passed; host Retina checks failed. |
| Same-session review correction | 130.27 s (2m 10s) | 2,293 | 1,992 | 145,146 | Saved gate and added UI checks passed. |
| Total worker calls | 1,124.38 s (18m 44s) | 62,792 | 21,844 | 440,620 | One feedback round; no implementation takeover. |

Worker accounting: **525,256 tokens including cache reads, $0.00 reported**.
The model ran locally; this is not a measurement of electricity/hardware cost
or Codex host usage. Host token usage was not measured. Wall time includes
loading, tool execution, verification, and a context-compaction step; it is not
a generation-throughput measurement.

The previous build was recorded as 12m 21s and 14,192 output tokens before its
review round. This repeat does **not** demonstrate a medium-effort speedup.
It is not a controlled A/B: the previous effort setting was not recorded,
the worker instructions now explicitly include gate execution, and the host
performed additional browser checks while the worker was active.

## Review and verification

The unchanged gate passed both before and after review: required elements,
painted canvas and transfer arc, Plan/Space interaction, eight planets, zero
browser errors, and Earth-to-Mars transfer values of 5.595735 km/s, 258.932814
days, and 44.310732 degrees.

Host review found a separate DPR bug: the renderer scaled distances and sizes
to backing pixels but used CSS-pixel center coordinates. At DPR 2 the Sun was
at the canvas's quarter point, and expected Earth selection and resize
centering failed. The host added `review-ui.mjs` in the experiment directory
and reproduced those three failures at DPR 2 while DPR 1 passed.

One feedback message gave the worker the measured pixels and precise change:
use `canvas.width/2` and `canvas.height/2` for the centers in `toScreen()` and
`drawSun()`, preserving the existing scaling elsewhere. Qwen made the change
and ran both checks. The host independently reran them and inspected the final
screenshot. All seven UI checks passed at both DPR 1 and 2: Sun centering,
eight-option selects, reset, all four warp keys, Earth selection, resize
centering, and backing-canvas dimensions. No console/page errors occurred.

The host compared the final file hash after the worker exited; it matched the
independently verified file:
`56cf1b54f71d2ab28a585e113e3851e84460befc3381f9d4eeadc5dffddd2404`.

## Artifacts and next step

The run directory contains `orbit-lab.html`, `final.png`, `round0.html`,
`run-metadata.json`, both normalized worker result JSON files, the review
feedback, the unchanged saved gate, and host/worker verification JSON. Run:

```bash
node gate.mjs orbit-lab.html checked.png
node review-ui.mjs checked-ui.json
```

The gates currently depend on the existing local Film Crew Playwright module
and cached macOS Chromium. They are experiment tools, not a portable release.

Swift-Qwen was not installed or tested. The named candidate is
[ukisai/Swift-Qwen3.8-27b](https://huggingface.co/ukisai/Swift-Qwen3.8-27b).
Next model comparison: choose/install a compatible local Swift quantization,
then reuse the same build prompt and both gates in another fresh directory.
Retain the observed Retina failure as a regression check in the eventual
harness engine. The saved Hugging Face variant survey and engine work remain
pending; no model download or plugin release was performed in this trial.

Configuration references: [OpenCode model options](https://opencode.ai/docs/models/)
and [Ollama reasoning controls](https://docs.ollama.com/api/openai-compatibility).
