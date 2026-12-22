# pi-calm

A minimal native macOS desktop app for [pi.dev](https://pi.dev) — the coding
harness — wrapped in a web-like chat experience. The user almost never writes
apps; they talk to Pi, and Pi does the work on their desktop and filesystem.
Webpages and markdown documents Pi produces render directly in the chat for
the user to iterate over.

Built in the spirit of Tach: single Swift executable, no framework, no
bundler, no npm at runtime. Swift is only glue (~300 lines); the entire UI is
one `WKWebView` running plain HTML/CSS/JS.

## What it is

| Layer | Implementation |
|---|---|
| App shell | Swift + AppKit + WebKit, Swift Package Manager (`swift build`) |
| Agent | `pi --mode rpc` as a child process, JSONL over stdin/stdout |
| UI | One `WKWebView` (index.html / style.css / app.js), no dependencies |
| Protocol | Pi's RPC mode: commands, responses, session events, streaming |

Pi keeps every superpower — read, bash, edit, write, extensions, skills,
sessions — because it *is* Pi. The app just removes the terminal.

## Features

- **Web-like chat.** Type a message, get a streamed answer. Markdown renders
  inline (headings, code blocks, lists, tables, links); full HTML documents
  render as a live webpage in the chat, so anything Pi builds is immediately
  visible and iterable.
- **Supreme desktop superpowers.** Pi runs with its full toolset in the user's
  home directory: it can read and edit files, run commands, browse the web,
  and manage the desktop — no terminal knowledge required.
- **Dark theme first, fine-grained colors.** A darker high-contrast dark
  palette ships as the default: distinct surfaces for your messages, Pi's
  messages, the input box, code blocks and tool lines. Every one of the 12
  color slots has its own picker in Settings, changes apply live, persist
  across launches, and "Reset colors" restores the preset.
- **Model control.** The active model shows in the title bar and in Settings
  (name · provider · context window). "Switch to" is a provider-grouped picker
  over every configured model — Pi's `get_available_models` returns ~77 across
  many providers — with a ✓ marking the active one. "Edit models.json" opens
  `~/.pi/agent/models.json` in your system default JSON editor; "Reload list"
  re-queries Pi afterwards (a Pi restart is needed for brand-new providers).
- **Extension installer with plain-English explanations.** The recommended
  pi.dev extensions are presented in Settings with a one-line "why would a
  non-coder want this" description and an Install button:
  - `pi-web-access` — lets Pi fetch webpages and search the internet.
  - `pi-subagents` — Pi can hand big jobs to helper agents in parallel.
  - `pi-token-speed` — shows how fast Pi answers and what replies cost.
  - `@dietrichgebert/ponytail` — keeps Pi's answers lean and simple.
- **Session picker & new chat.** ✚ starts a fresh chat; ☰ lists recent
  conversations across the whole session store (labelled by their first
  message) and continues any of them with full history replayed.
- **One contiguous session store.** Pi runs with a shared `--session-dir`
  (`~/.pi/agent/sessions`) instead of per-working-directory folders, so the
  user's history is continuous across the entire system no matter which
  folder a chat happens to touch. The app's working directory is
  `~/projects/` — where new assets live — unless a chat specifies otherwise.
- **Session continuity.** Pi runs with `--continue`, so the conversation
  survives app restarts — the same session, same context.
- **Live tool activity.** Tool calls (bash commands, file edits) appear as
  quiet monospace lines under the reply, so the user sees what Pi is doing
  without reading a transcript.
- **Stop button.** Esc-able: aborts the current run mid-stream.
- **External links open in the browser**, not inside the app.

## Architecture

```
pi-calm.app
└── pi-calm (Swift executable)
    ├── AppDelegate      window + WKWebView, theme application, JS bridge
    ├── PiProcess        spawns `pi --mode rpc`, JSONL both ways,
    │                    LF-only framing, caches the model list
    ├── Theme            dark/light palettes, persisted in UserDefaults
    └── Web/             index.html, style.css, app.js — the whole UI
```

The bridge is two message handlers: JS posts commands via
`window.picalmSend(obj)`; Swift pushes protocol lines via
`window.picalm.pi(line)`. All protocol logic (id correlation, streaming
reconstruction, `agent_settled` handling) lives in `app.js`.

Design rules borrowed from Tach:

- **Single process pair** — the app and one `pi` child; no helper, no IPC seam.
- **Build hard-fails** — `scripts/make_app.sh` exits 1 on any compile error.
- **No runtime dependencies** — no node_modules in the app, no bundler;
  `pi` itself is found at `~/.pi/agent/bin/pi` (override with `PI_PATH`).

## Build & run

```sh
./scripts/make_app.sh        # swift build -c release → dist/pi-calm.app
open dist/pi-calm.app
```

## Tests

```sh
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer swift test   # core logic (XCTest)
node --test tests/                                                   # Web/core.js logic
```

The executable is thin glue; everything testable lives in `PicalmCore`
(Swift) and `Web/core.js` (JS) — JSONL framing, model grouping, the markdown
renderer, theme slots, session labelling.

UI changes get an end-to-end check too — the app can drive itself:

```sh
PICALM_AUTORUN="TEST good morning" PICALM_SHOT=/tmp/picalm-shots/run.png \
  dist/pi-calm.app/Contents/MacOS/pi-calm
```

It submits the query, waits for the agent to settle, and snapshots the
webview to `PICALM_SHOT` (a path outside the repo). Test prompts start with
`TEST` so memory curation can drop them later.

Requires `pi` (the pi.dev coding agent) installed — the app shells out to it
through a login shell, so the user's normal PATH applies.

## Status

| Milestone | State |
|---|---|
| M1 — chat shell: RPC bridge, streaming, markdown rendering | done |
| M2 — themes (dark default + light), model switcher, extension installer | done |
| M5 — active model display, provider-grouped picker, models.json editor | done |
| M6 — test suites (swift test + node --test) for the core logic | done |
| M3 — HTML document rendering, tool-activity lines, session continuity | done |
| M4 — session picker, new chat, fine-grained color controls | done |