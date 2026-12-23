# Callsheet v1: Architecture, Security, Cockpit & Build Cards (Repaired 2026-12-18)

Status: Repaired against `SR1-neon-spec-review.md` and `research-brief.llh.md`.
Owner decisions locked 2026-12-18:
- Build our own (T3 Code not adopted).
- Full v1 scope: Callsheet + Stunterm unified desktop cockpit (Mac & Windows) + iPhone 17 PWA over Tailscale Serve.
- Visual system: **Arcade Pop + Cream** (`#F2EBDA` ground, `#FFFBF2` cards, `2px solid #0E0E12`, `4px 4px 0 #0E0E12` pop shadows; dark mode deferred).
- **Away Mode** included with full untruncated command display and loopback/local security lockdown.
- All 5 agent harnesses included: Claude Code, Codex, Antigravity (`agy`), OpenCode, and LLH.
- Built-in Split Browser (`WebContentsView` in Electron 45) + `stunt browser` CLI + all 7 cmux-inspired cockpit features (Diff pane, Click-to-Grab DOM element, Auto-detected dev ports, Live Markdown viewer, Quota/Cost/Gate telemetry strip, `Cmd+K` past-session & Vault search/resume, Snapshot & Clip capture).

## A. Architecture & Security Invariants

### A1. Symmetric Per-Machine Node Daemon
- One headless Node.js process per machine (`stunterm/src/node/main.js serve`), zero new npm dependencies, bound strictly to `127.0.0.1:4600`.
- State directory: `env.CS_HOME` else `~/.stuntman/callsheet` (`store.js`, `0o700` dir, `0o600` files, best-effort owner-only NTFS ACL via `icacls` on `win32`).
- Token files `local.token` and `hook.token` are stored as **raw unquoted 64-hex UTF-8 text** (`store.readText` / `store.writeText`), never JSON-quoted strings.
- Append-only `audit.jsonl` records every pairing, revocation, remote send, remote approval, and session start/resume.
- Remote access strictly through `tailscale serve --bg 4600` (tailnet HTTPS only; never Funnel, never `0.0.0.0`).

### A2. Hardened Auth & Loopback Isolation
- Roles: `public`, `device` (paired phone/browser, 30-day TTL), `peer` (linked node), `hook` (`hook.token`), `local` (`local.token`).
- **Loopback isolation:** Routes requiring `local` or `hook` role are strictly refused (`403 loopback_only`) unless `Host` is direct `127.0.0.1:<port>` or `localhost:<port>` with **zero** forwarding headers (`x-forwarded-for`, `x-forwarded-proto`, `tailscale-user-login`). Tailscale Serve can never reach `/v1/hook`, `/v1/pair/start`, `/v1/devices`, `/v1/connect`, `POST /v1/sessions/resume`, or `POST /v1/browser/command`.
- **Tailscale identity check:** When `config.tailscaleUser` is configured and traffic arrives via `.ts.net` / proxy headers, `Tailscale-User-Login` must match `config.tailscaleUser`.
- **Pairing:** Target role (`device` or `peer`) is bound at `POST /v1/pair/start {role?}` (never accepted from public `POST /v1/pair/claim`). Single-use 8-char code, 5-min TTL, locks after 5 wrong tries. `Set-Cookie` adds `Secure` when `x-forwarded-proto === 'https'` or `.ts.net` Host; `POST /v1/logout` clears with `Path=/; HttpOnly; SameSite=Strict; Max-Age=0`.
- **No remote shell RCE:** `vendor: 'shell'` is forbidden in `registry.startSession` (`ALLOWED_START_VENDORS = ['claude', 'codex', 'opencode', 'agy', 'llh']`). `POST /v1/sessions` needs `device` role; any caller other than `local` may start agents only in registered project folders (`403 unknown_folder`). Changed 2026-12-23 at the owner's request to control the Mac from the phone; it was `local` only.
- **Keys (2026-12-23):** `POST /v1/sessions/:id/key` (`device`) sends one key from a fixed list, and only while the terminal shows the screen the caller saw (`409 screen_changed`).
- **Body limits:** `POST /v1/hook` allows up to `1 MiB` (`1048576` bytes); all other routes cap at `64 KiB` (`65536` bytes).

### A3. All 5 Agent Harnesses & 3 Carriers
| Adapter / Carrier | list | read | send | approve | start | Mechanism |
|---|---|---|---|---|---|---|
| `fake` | yes | yes | yes | yes | yes | Scripted 5-harness fake (`CS_FAKE=1`) |
| `hc` | yes | screen | yes | no | yes | `herdr-core` JSON-RPC (`describe()` `!shell` check, `path.win32.join`, refuses `send` when `blocked`, never calls `terminal.attach`) |
| `hooks` | yes | yes | carrier | yes (Away ON) | no | Cross-platform `callsheet-hook.js` -> `POST /v1/hook` (1 MiB) |
| `claude-agents` | yes | no | carrier | no | no | `claude agents --json` discovery for pre-hook running sessions |
| `tmux` (carrier) | no | pane | yes | no | no | `tmux capture-pane` + `tmux send-keys -l` + `Enter` (`\r\n` collapsed; Unix) |
| `cmux` (carrier) | no | no | yes | no | no | `cmux send-panel` + `send-key-panel enter` with socket password env; maps dialog guard to `409 dialog_open` (macOS) |
| `llh` | yes | SSE tail | yes | no | no | `~/.pi/agent/llh-phone-token` + `127.0.0.1:8787` `/api/sessions`, `/api/s/<id>/events`, `/api/s/<id>/send` |
| `opencode` | yes | yes | yes | yes | no | `opencode api` CLI (auto-auth) or configured URL: `/api/session`, messages, prompt, permission reply |
| `agy` | yes | yes | yes | yes | no | `agy acp` stdio JSON-RPC (`initialize`, `session/list`, `session/load`, `session/prompt`, `session/request_permission`) |

### A4. Away Mode & "Needs You" Semantics
- `Notification` `idle_prompt` is **excluded** from `needs_you` (prevents 60s flood); `permission_prompt`, `elicitation_dialog`, and `agent_needs_input` trigger `needs_you`.
- Subagent `PreToolUse`/`PostToolUse` (`payload.agent_id`) never clears parent `needs_you`.
- `PermissionRequest` captures `summary` (<=240 chars) AND **full untruncated `fullCommand`** (up to 16 KiB) rendered completely before Allow/Deny.
- Interactive tools requiring `updatedInput` (`AskUserQuestion`, `ExitPlanMode`, `ask_user`) immediately resolve `{decision: null}` so the terminal handles them natively.
- Pending holds are stored per `requestId` in a `Map` and cancelled immediately on HTTP socket abort/close (`req.raw.on('close')`).
- `PUT /v1/away {on: boolean}` defaults to `local` role (or `device` only when `config.allowDeviceAway === true`). Per-node `away` status is included in `GET /v1/sessions` `nodes[]`.

### A5. Unified Stunterm Cockpit, Split Browser & Features #1–#7
- **Arcade Pop + Cream UI (`stunterm/src/web/`):** Served by Node at `/` for both iPhone 17 PWA and desktop cockpit. `#cs-composer` lives outside `#cs-main` so SSE updates never wipe typed text or dismiss the iOS keyboard.
- **Built-in Split Browser (`stunterm/src/main/browser-pane.js`):** Electron 45 `WebContentsView` docked inside Stunterm with console/error ring buffer, `snapshot`, `click`/`fill`/`press`, **Click-to-Grab (#2)** DOM picker injecting element info into the active reply composer, and PNG preview served via `GET /v1/browser/preview` to iPhone 17. Driven from agents via `stunt browser <subcommand>` (`stunterm/tools/cs-browser.js` + `bin/stunt`).
- **Feature #1 (Diff):** `GET /v1/diff` (`unstaged | staged | branch | last-turn`) parsed hunks on Desktop & iPhone + quote-to-composer.
- **Feature #3 (Dev Ports):** `ports.js` (`lsof` / `netstat -ano`) attaches listening localhost ports to sessions/projects with one-click Desktop Browser / iPhone Preview pills.
- **Feature #4 (Live Markdown):** `markdown.js` (`GET /v1/docs`) with `realpath` prefix guard, safe zero-XSS `markdown-view.js`, and `fs.watch` SSE `doc.changed` live reload.
- **Feature #5 (Telemetry Strip):** `telemetry.js` (`GET /v1/telemetry`) aggregating `~/.stuntman/ledger.jsonl`, cached `bin/usages`, and battery state.
- **Feature #6 (Search & Resume):** `search.js` (`GET /v1/search`, `POST /v1/sessions/resume`) read-only search across Claude/Codex/AGY/LLH histories + `laghari-vault/wiki/` via `Cmd+K` palette.
- **Feature #7 (Capture):** `capture.js` (`shot` PNG & `ClipRecorder` frame burst + `clip.json` / optional `ffmpeg` MP4) saved to `~/.stuntman/callsheet/captures/`.

## B. Wave Plan (Delegated via `bin/stunt` to Gemini 4 Hydrogen / Carbon)
- **W0:** `W0.1` (`cs-check.js`), `W0.2` (`store.js`), `W0.3` (`adapter-contract.js` + `adapters/fake.js`), `W0.4` (`fake-hc.js`)
- **W1:** `W1.1` (`auth.js`), `W1.2` (`server.js`), `W1.3` (`registry.js`), `W1.4` (`routes/sessions.js` + `routes/pairing.js`)
- **W2:** `W2.1` (`projects.js` + `routes/projects.js`), `W2.2` (`peers.js`), `W2.3` (`config.js` + `main.js`)
- **W3:** `W3.1` (`adapters/hc.js`), `W3.2` (`hooks/callsheet-hook.js` + `adapters/hooks.js` + `routes/hook.js`), `W3.3` (`adapters/claude-agents.js` + `tmux.js` + `cmux.js`), `W3.4` (`adapters/llh.js`), `W3.5` (`adapters/opencode.js` + `adapters/agy.js`)
- **W4:** `W4.1` (`diff.js` + `markdown.js`), `W4.2` (`ports.js` + `telemetry.js`), `W4.3` (`search.js` + `routes/inspect.js` + `main.js`)
- **W5:** `W5.1` (`web/index.html` + `style.css` + `manifest.webmanifest`), `W5.2` (`web/markdown-view.js` + `api.js`), `W5.3` (`web/view.js`), `W5.4` (`web/app.js`)
- **W6:** `W6.1` (`main/browser-pane.js` + `main/capture.js`), `W6.2` (`routes/browser.js` + `tools/cs-browser.js` + `bin/stunt`), `W6.3` (`main/callsheet.js` + `app.js` + `preload.js` + `renderer.js` + `style.css`)
- **W7:** `W7.1` (`tools/cs-wire-hooks.js` + `tools/cs-service.js`)
- **W8:** `W8.1` (`test/cs-e2e.test.js` + `test/cs-e2e-hook.test.js`)
