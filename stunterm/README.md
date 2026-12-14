# Stunterm

A desktop window for your herdr-core terminals: a sidebar lists them by
project with their status, one pane shows a terminal live, and
"+ New terminal" starts a terminal in a folder you pick.

Right-click a sidebar row (or press F2 on it) for its menu: rename it
inline, highlight it with one of five colours, pin it to a "Pinned" group
at the top of the list, copy or open its folder, or close the terminal
(after a confirmation — the program running in it is stopped).

## Run

```bash
npm install
npm start
```

herdr-core must be installed and reachable (`hc connect`). The window
reconnects on its own when herdr goes down.

## Testing without your live terminals

```bash
npm test                                                  # unit tests, fake hc
STUNTERM_FAKE=1 npm start                                 # run against the fake hc
STUNTERM_FAKE=1 STUNTERM_SMOKE=<png path> npm start       # + a screenshot, then quit
```

- `STUNTERM_FAKE=1` runs `test/fake-hc.js` instead of the real `hc`. Never
  start the app without it on a machine with live terminals: two viewers
  resize the same terminal.
- `STUNTERM_SMOKE=<png path>` captures the window 2 s after the first state
  with a project, writes the PNG, and quits 0 (quit 1 after 20 s without
  one). `STUNTERM_SMOKE_TERMINAL=<address>` selects that terminal first.

## Gotcha

Close herdr-app while using Stunterm: two viewers resize the same terminal.