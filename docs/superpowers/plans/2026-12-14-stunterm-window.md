# Stunterm Window (slice 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A desktop window that lists your herdr-core terminals by project with their status, shows one of them live, and starts new ones.

**Architecture:** The Electron main process runs `hc connect` and speaks its framed protocol. A pure model turns events into the sidebar state. The sandboxed renderer draws the sidebar and one xterm.js pane, and can only ask for a short list of things.

**Tech Stack:** Electron 45.7.0, `@xterm/xterm` 6.0.0, `@xterm/addon-fit` 0.11.0 (pin exactly). Plain CommonJS JavaScript, no bundler, no UI framework. Tests: `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-14-agent-cockpit-design.md` (sections 5, 7 and slice 2 of section 12). Protocol: `herdr-core` v0.1.23 (vendor API README; the working probe is `stunterm/tools/attach-probe.mjs` after Task 1).

## Global Constraints

- Work in `C:\Users\m.laghari\Documents\Projects\stuntman-fresh`, branch `feat/stunterm-issues`. All new code is under `stunterm/`. Commit only with the owner's authorization.
- **The owner has live agents in herdr-core.** Implementers never run `hc`, never run the app against the real `hc`, and never run `tools/attach-probe.mjs`. Every test uses `test/fake-hc.js`.
- Windows 11 and macOS. No native Node modules. No global installs.
- Wire format: `[channel u32 LE][kind u8][len u32 LE][payload]`; channel 0 is JSON-RPC; kinds `0 DATA, 1 CREDIT (u32 LE bytes consumed), 2 CLOSE, 3 RESIZE (u16 cols, u16 rows), 4 FOCUS (1 or 0)`; a payload is at most 16 MiB. Line mode until the reply to `hello {framed: true}`.
- Terminal output stays **bytes** from socket to xterm.js. Never decode it to a string on the way.
- Renderer: `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, CSP `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'`. No remote content, no network.
- Only these hc methods are ever called: `hello`, `events.subscribe`, `terminal.attach`, `terminal.run`. Nothing that kills, removes, writes files or stops the server.
- Nothing is attached until the owner clicks it (attaching resizes the program's screen).

## Review Focus

1. `hc` missing, stopped or dying: the window says so and reconnects; it never crashes or shows stale status as live (Tasks 2, 4).
2. Frames split or joined across reads, and UTF-8 characters split between frames (Arabic, box drawing) (Tasks 1, 2).
3. Clicking terminals quickly: exactly one attach stays open, and a late reply for an old click is closed (Task 5).
4. A program that floods output: credit is returned only after xterm.js has written it, and the window stays usable (Tasks 2, 5).
5. Ctrl+C with a selection copies and without one interrupts; a multi-line paste arrives as one paste (Task 5).

## Files (all under `stunterm/`)

| File | Responsibility |
|---|---|
| `package.json`, `.gitignore` | Pinned versions; `npm test`, `npm start`. |
| `src/main/frames.js` | Encode frames; decode a byte stream into frames. |
| `src/main/hc.js` | `hc connect` client: calls, events, attach streams, reconnect. |
| `src/main/model.js` | Pure: snapshot and events to sidebar state. |
| `src/main/app.js`, `src/preload.js` | Window, IPC, call list. |
| `src/renderer/{index.html,renderer.js,style.css}` | Sidebar and pane. |
| `test/fake-hc.js`, `test/*.test.js` | Stand-in runtime and tests. |

---

### Task 1: Project skeleton and frame codec

**Files:** Create `stunterm/package.json`, `stunterm/.gitignore` (`node_modules/`), `stunterm/src/main/frames.js`, `stunterm/test/frames.test.js`

**Interfaces — Produces:** `KIND = {DATA:0, CREDIT:1, CLOSE:2, RESIZE:3, FOCUS:4}`; `encode(channel, kind, payload = Buffer.alloc(0)) -> Buffer`; `class FrameDecoder { push(chunk: Buffer) -> Array<{channel, kind, payload: Buffer}> }`.

`package.json`: name `stunterm`, private, `main: "src/main/app.js"`, scripts `test: "node --test test/"`, `start: "electron ."`. No dependencies yet.

- [ ] **Step 1: Failing tests**

```js
test('round trip', () => {
  const [f] = new FrameDecoder().push(encode(7, KIND.DATA, Buffer.from('hi')));
  assert.deepEqual([f.channel, f.kind, f.payload.toString()], [7, 0, 'hi']);
});
test('header layout', () => {
  assert.deepEqual([...encode(2, KIND.CLOSE)], [2,0,0,0, 2, 0,0,0,0]);
});
test('byte by byte and two at once', () => {
  const two = Buffer.concat([encode(1, 0, Buffer.from('مرحبا')), encode(3, 2)]);
  const d = new FrameDecoder(), one = [];
  for (const b of two) one.push(...d.push(Buffer.from([b])));
  assert.equal(one.length, 2);
  assert.equal(one[0].payload.toString(), 'مرحبا');
  assert.equal(new FrameDecoder().push(two).length, 2);
});
test('an oversized length is an error', () => {
  const h = Buffer.alloc(9); h.writeUInt32LE(16 * 1024 * 1024 + 1, 5);
  assert.throws(() => new FrameDecoder().push(h), /frame too large/);
});
```

- [ ] **Step 2:** `npm test` in `stunterm/`. Expected: FAIL, module not found.
- [ ] **Step 3:** Implement `frames.js`. Returned payloads are copies, not views of the read buffer.
- [ ] **Step 4:** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: stunterm frame codec`.

(The controller, not the implementer, also copies the probe script to `stunterm/tools/attach-probe.mjs` and its capture to `stunterm/test/fixtures/capture-observer.bin`.)

---

### Task 2: hc client and fake hc

**Files:** Create `stunterm/src/main/hc.js`, `stunterm/test/fake-hc.js`, `stunterm/test/hc.test.js`

**Interfaces**
- Consumes: Task 1.
- Produces:
  - `hcCommand(env, platform) -> {file, args, env}`: `STUNTERM_FAKE=1` → `process.execPath`, `[test/fake-hc.js]`, `ELECTRON_RUN_AS_NODE=1`; else `STUNTERM_HC` if set; else on Windows `%LOCALAPPDATA%\Programs\herdr-core\hc.exe`, elsewhere `hc`; args `['connect']`.
  - `class HcClient extends EventEmitter` — `new HcClient({command, spawnFn = child_process.spawn, retryMs = 1000, deadMs = 35000})`; `start()`, `stop()`; `call(method, params) -> Promise<result>`; `attach(terminal, cols, rows) -> Promise<Stream>`.
  - Events: `'snapshot'(terminals[])`, `'event'({seq, type, terminal, data})`, `'down'(reason: string)`.
  - `Stream`: EventEmitter with `'data'(Buffer)`, `'close'(reason: object|null)`; `write(Buffer)`, `ack(n)`, `resize(cols, rows)`, `focus(bool)`, `close()`.

Protocol: `hello` is `{"jsonrpc":"2.0","id":0,"method":"hello","params":{"framed":true}}` as one line. Then `events.subscribe` → `{seq, terminals, channel}`; notifications `event`, `heartbeat`, `missed` (`params.seq`, `params.terminals`) arrive as JSON on channel 0 or on the subscription channel: accept both. `terminal.attach` params `{terminal, cols, rows, observe: false}` → `{channel}`. CLOSE from the core carries `{"reason","exit_code","signal"}` JSON, or nothing when it answers our CLOSE.

`fake-hc.js` speaks the same protocol on stdio. Its snapshot has two terminals: `t1` (`cwd` = its own working folder, `foreground.name` `codex.exe`, `status {state:'working', app:'codex'}`) and `t2` (a `powershell.exe` shell, no status). Attach sends `"fake screen مرحبا\r\n"` as DATA, echoes input back, and answers CLOSE with an empty CLOSE. `terminal.run` adds `t3` and emits `created`. Env `FAKE_HC_DIE_MS` makes it exit after that many ms; `FAKE_HC_SPLIT=1` writes every byte separately.

- [ ] **Step 1: Failing tests** (each uses the real `fake-hc.js` through `hcCommand({STUNTERM_FAKE:'1'}, process.platform)`):

```js
test('snapshot, then attach, type and close', ...)   // snapshot has t1,t2; data includes 'مرحبا'; write 'x' comes back; close() yields a 'close' with null reason
test('split bytes still work', ...)                  // FAKE_HC_SPLIT=1, same assertions
test('credit is sent only on ack', ...)              // spy on child.stdin.write: no CREDIT frame after data until ack(n); then one with u32 n
test('a dead child is reported and reconnected', ...) // FAKE_HC_DIE_MS=300, retryMs 50: 'down' fires, then a second 'snapshot'; pending calls reject
test('stale events are dropped', ...)                // after 'missed' with seq 10, an event with seq 9 does not emit
test('a missing program reports down, not a crash', ...) // command {file:'/no/such/hc'}: 'down' fires, process stays alive
```

- [ ] **Step 2:** `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement. Declare the child dead after `deadMs` without any message (heartbeats come every 15 s). On down: reject pending calls, emit `'close'` on every stream, retry after `retryMs`, doubling to 10 s. Frames for a channel that has no Stream yet are held until `attach` resolves.
- [ ] **Step 4:** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat: stunterm hc client`.

---

### Task 3: Sidebar state

**Files:** Create `stunterm/src/main/model.js`, `stunterm/test/model.test.js`

**Interfaces — Produces:**
- `applyEvent(terminals: Map, event) -> Map` (new map, input unchanged) for every type in the vendor table: `created, lost, restarted, finished, removed, status, turn, title, labels, size, foreground, keep`.
- `describe(terminal) -> {address, label, agent, state, note, folder}`
- `projectRoot(folder, {home, gitCommonDir}) -> string|null` and `groupByProject(terminals: Map, rootOf: (folder) => string|null) -> [{id, name, terminals: describe[]}]`

Rules: folder = `foreground.cwd || cwd`, used literally (never URL-decoded). A shell is `powershell|pwsh|cmd|bash|zsh|sh|nu` (`.exe` ignored). `agent` = `status.app`, else the foreground name without `.exe` unless it is a shell, else `''`. `label` = `name || agent || foreground name || argv[0]`'s base name. If the foreground is a shell, ignore any status (it is stale on Windows): `state: ''`. Otherwise `state` = `status.state || ''`; for `blocked`, `note` = `'needs you: ' + (status.kind || 'input')`. Finished terminals are left out. Project rules as in `bin/stuntman_issues.py`: git common dir named `.git` → its parent; home or a root → `null`, grouped as `No project`; projects sorted by name, terminals by address number.

- [ ] **Step 1: Failing tests**

```js
test('shell status is ignored', ...)     // foreground powershell.exe with status working -> state ''
test('blocked says why', ...)            // {state:'blocked', kind:'permission'} -> note 'needs you: permission'
test('events do not mutate', ...)        // status, foreground, removed, lost each return a new map; old one unchanged
test('literal folder names', ...)        // 'C:\\p\\ERDC%20-%20Phase%202' keeps its %20 in name
test('worktree and subfolder group together', ...) // fake gitCommonDir returns the same .git for both
test('home is No project', ...)
```

- [ ] **Step 2:** `npm test`. Expected: FAIL.  **Step 3:** Implement.  **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat: stunterm sidebar model`.

---

### Task 4: Window and sidebar

**Files:** Create `src/main/app.js`, `src/preload.js`, `src/renderer/index.html`, `src/renderer/renderer.js`, `src/renderer/style.css`, `test/app.test.js`; modify `package.json`.

**Interfaces**
- Consumes: Tasks 2, 3.
- Produces: `window.stunterm.onState(cb)`; state `{connected: boolean, error: string, projects: [...] }`. `src/main/app.js` keeps Electron-free helpers in an exported `buildState(client-state) -> state` in `model.js` so it is testable.

`npm install --save-exact electron@45.7.0 @xterm/xterm@6.0.0 @xterm/addon-fit@0.11.0`. If Windows security blocks or removes anything, stop and report it; do not retry under another name or folder.

Window: 1200×760, title `Stunterm`, menu hidden. Left sidebar 260 px: one block per project (name), one row per terminal (`label`, state word; `blocked` rows marked and showing `note`). Right: the text `Pick a terminal`. When disconnected, a bar across the top shows `herdr is not connected: <error>` and rows are greyed. Single instance (`app.requestSingleInstanceLock`). Text from terminals is set with `textContent`, never `innerHTML`.

Smoke mode: env `STUNTERM_SMOKE=<png path>` → 2 s after the first state with a project, `webContents.capturePage()`, write the PNG, quit 0; quit 1 after 20 s without one.

- [ ] **Step 1: Failing tests** for `buildState`: connected with two projects; after `down`, `connected:false`, the error text, and every terminal `state: ''`. And a source check: `app.js` contains `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`, and `index.html` contains the CSP line from Global Constraints.
- [ ] **Step 2:** `npm test`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** `npm test` passes; then `STUNTERM_FAKE=1 STUNTERM_SMOKE=<tmp>/s.png npm start` exits 0 and writes the PNG.
- [ ] **Step 5: Commit** `feat: stunterm window and sidebar`.

---

### Task 5: The live pane

**Files:** Modify `app.js`, `preload.js`, `renderer.js`, `style.css`, `index.html`; create `src/main/panes.js`, `test/panes.test.js`.

**Interfaces**
- Produces (preload): `attach(address, cols, rows) -> {id} | {error}`, `onData(cb(id, Uint8Array))`, `onClosed(cb(id, text))`, `ack(id, n)`, `input(id, string)`, `resize(id, cols, rows)`, `focus(id, bool)`, `detach(id)`.
- `class Panes { constructor(client); open(address, cols, rows) -> Promise<{id, stream} | null>; get(id); close(id) }`: at most one open pane; `open` closes the previous one; a reply that arrives after a newer `open` is closed and resolves `null`.

The pane loads `node_modules/@xterm/xterm/lib/xterm.js`, its CSS and `@xterm/addon-fit/lib/addon-fit.js` with `<script>` and `<link>` tags. `new Terminal({windowsPty: {backend: 'conpty'}})` on Windows only. Output: `term.write(bytes, () => ack(id, bytes.length))`. Input: `onData` and `onBinary`. Resize: `FitAddon.fit()` on window resize, then `resize`. Focus and blur send `focus`. Keys: Ctrl+C with a selection copies it, otherwise passes through; Ctrl+V and Ctrl+Shift+V call `term.paste(text)`; on macOS use Cmd. Closing the window or switching terminals detaches; the program keeps running. A closed stream writes `[closed: <reason>]` into the pane.

- [ ] **Step 1: Failing tests** for `Panes` against the fake hc:

```js
test('opening a second pane closes the first', ...)
test('a late attach for an old click is closed', ...)  // two opens without awaiting; first resolves null, one stream open
test('input reaches the program', ...)                 // write 'abc', receive 'abc'
```

- [ ] **Step 2:** FAIL.  **Step 3:** Implement. Smoke mode also attaches `STUNTERM_SMOKE_TERMINAL` if set, before the screenshot.
- [ ] **Step 4:** `npm test` passes; smoke with `STUNTERM_SMOKE_TERMINAL=t1` writes a PNG showing `fake screen`.
- [ ] **Step 5: Commit** `feat: stunterm live pane`.

---

### Task 6: New terminal and docs

**Files:** Modify `app.js`, `preload.js`, `renderer.js`, `index.html`, `README.md`, `HANDOFF.md`, `STATUS.md`; create `stunterm/README.md`, `test/newterm.test.js`.

**Interfaces — Produces:** `newTerminal() -> {address} | {error} | null`; `runParams(folder) -> {cwd: folder, keep: true, no_parent: true, no_notify: true, wait: false}` in `model.js`.

A `+ New terminal` button opens the system folder picker, then calls `terminal.run` with `runParams` (no `argv`: the machine's own shell) and opens the new terminal in the pane. Cancel does nothing.

- [ ] **Step 1: Failing tests:** `runParams('C:\\a b')` equals exactly the object above; with the fake hc, `terminal.run` produces a `created` event and `t3` appears in the state.
- [ ] **Step 2:** FAIL.  **Step 3:** Implement.  **Step 4:** PASS.
- [ ] **Step 5:** `stunterm/README.md`: `npm install`, `npm start`, the two env variables for testing, and "close herdr-app while using Stunterm: two viewers resize the same terminal". One line each in the root `README.md`, `HANDOFF.md`, `STATUS.md`.
- [ ] **Step 6: Commit** `feat: stunterm new terminal and docs`.

---

## Acceptance on the PC (controller and owner)

Run by the controller with a probe terminal it creates itself, then tried by the owner: the sidebar lists the real terminals with their status; a probe terminal draws correctly, types and resizes; closing the window leaves it running; `hc ls` shows the owner's other terminals unchanged. Also record whether `hc connect` starts a stopped core (spec section 5, unchecked).
