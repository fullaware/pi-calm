# pi-calm

<p align="center"><img src="logo.svg" width="140" alt="pi-calm logo"></p>

Built by **Qwen4-35B-A3B-Q8**, running on [pi.dev](https://pi.dev) and driven
by this app.

A minimal **local-first AI agent UI**: a native macOS desktop app for
[pi.dev](https://pi.dev) — the coding harness — wrapped in a web-like chat
experience. The user almost never writes
apps; they talk to Pi, and Pi does the work on their desktop and filesystem.
Webpages and markdown documents Pi produces render directly in the chat for
the user to iterate over.

<p align="center">
  <img src="sessions_screenshot.png" width="48%"
       alt="Sessions: chats grouped by folder with token estimates">
  <img src="skills_screenshot.png" width="48%"
       alt="Skills: load modes, token costs and inline editing">
</p>
<p align="center">
  <img src="extensions_screenshot.png" width="48%"
       alt="Extensions: install and update pi extensions">
</p>

Single Swift executable, no framework, no
bundler, no npm at runtime. Swift is only glue; the entire UI is one
`WKWebView` running plain HTML/CSS/JS.

## What it is

| Layer | Implementation |
|---|---|
| App shell | Swift + AppKit + WebKit, Swift Package Manager (`swift build`) |
| Agent | `pi --mode rpc` as a child process, JSONL over stdin/stdout |
| UI | One `WKWebView` (index.html / style.css / app.js), no dependencies |
| Protocol | Pi's RPC mode: commands, responses, session events, streaming |

Pi keeps every superpower — read, bash, edit, write, extensions, skills,
sessions — because it *is* Pi. The app just removes the terminal.

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/fullaware/pi-calm/main/install.sh | sh
```

Fetches the latest GitHub release, installs `pi-calm.app` into `/Applications`
(or `~/Applications` when that isn't writable) and launches it. Re-running the
same command updates an existing install. The bundle is ad-hoc signed, not
notarized: if Gatekeeper objects, right-click → Open once, or
`xattr -d com.apple.quarantine /Applications/pi-calm.app`. To build from
source instead: macOS on Apple Silicon — builds and release tags are `-arm64`
only — and a Swift toolchain (Xcode or Command Line Tools). Everything else
the app can install for you.

```sh
git clone git@github.com:fullaware/pi-calm.git
cd pi-calm
./scripts/make_app.sh          # swift build -c release → dist/pi-calm.app
open dist/pi-calm.app
```

First launch:

1. **No pi installed?** A "Set up pi-calm" modal appears with a Select-all
   master checkbox and two detail cards — *pi & its extensions* and
   *Homebrew & its apps*. "Install selected" runs the official pi.dev
   installer (`curl -fsSL https://pi.dev/install.sh | sh`), `pi install` for
   each recommended extension, and Homebrew + `googleworkspace-cli` when
   chosen, then restarts Pi and replays your last chat.
2. **Settings → Google integration** shows the version of each piece
   (Homebrew, googleworkspace-cli) with a green ✓ when ready, or
   Install / Upgrade buttons otherwise. Credentials stay in gws's own store
   (`~/.config/gws/`); the OAuth client ships inside the app, so even a
   fresh machine signs in without gcloud — "Sign in / re-authorise" opens
   Google's consent page and refreshes the token in place. The status line
   proves the token with a live API call ("Signed in as you@…") instead of
   trusting a file's existence.
3. Everything else (colors, text size, model, extensions) is in Settings;
   the rail's **?** opens Help with starter questions and a FAQ.

Optional, for the Google piece only: `gcloud` is installed by the setup
modal via Homebrew; `gws auth setup` uses it to create the GCP project and
OAuth client.

## Features

- **Web-like chat.** Type a message, get a streamed answer. Markdown renders
  inline (headings, code blocks, lists, tables, links); full HTML documents
  render as a live webpage in the chat, so anything Pi builds is immediately
  visible and iterable. Reasoning blocks show above the answer, with a live
  tokens/s readout and a per-turn meta line.
- **Left rail.** ✚ New session · ☰ Sessions ·  Extensions · ? Help ·
  ⚙ Settings. Expanding resizes the chat (it never overlays); clicking off
  collapses. Labels appear beside the icons when expanded.
- **Sessions panel.** Chats grouped by folder with title, message count,
  recency and model; a detail card on selection; a trash icon per row
  (confirmed) to delete a chat from disk. Opening a chat replays its full
  history, follows the session's model when still offered, and relabels the
  topbar folder to the session's folder.
- **Continuity.** Pi runs with `--continue` over one shared session store
  (`~/.pi/agent/sessions`), so history is system-wide and survives restarts.
  On launch the app resumes the most recent session *of the selected folder*;
  choosing a new folder continues that folder's last session instead of
  starting cold.
- **Extension installer.** The ⚒ rail icon opens a full-width Extensions
  page (like Skills): the recommended pi.dev extensions with plain-English
  reasons, real installed versions read from disk, an automatic npm update
  check (↑ vNext button when newer), Remove for packages and directory
  extensions, plus a "your other extensions" section for everything else pi
  loads. Deletion asks first; installs and removals reload pi so the new set
  is live.
- **Model control.** Provider-grouped picker over every configured model
  (~77 across many providers) with a ✓ on the active one; "Edit models.json"
  opens it in your default editor; "Reload list" re-queries Pi.
- **Skills management.** The rail's § icon opens a full-width Skills page:
  every discovered skill with its description, a **Manual ↔ Auto-load**
  toggle (Pi's `disable-model-invocation` — manual means `/skill:name`),
  **Open** for its SKILL.md and **Remove**. Toggling, deleting or a manual
  edit followed by Reload Pi restarts Pi so the new skill set takes effect.
- **Google integration.** Email, calendar, drive, docs and sheets through
  `gws`, with version/upgrade state per brew app and a live token check.
- **Dark theme first, fine-grained colors.** A high-contrast dark palette is
  the default; all 12 color slots have live pickers in Settings that persist
  across launches, and "Reset colors" restores the preset. Text size scales
  80–150%.
- **Help.** Starter questions ("What can you do in pi-calm?" …) send straight
  to Pi when clicked, plus a short FAQ and the app version.
- **Live tool activity.** Tool calls appear as quiet monospace lines under
  the reply. A stop button (Esc) aborts a run mid-stream.
- **External links open in the browser**, not inside the app.

## Architecture

```
pi-calm.app
└── pi-calm (Swift executable)
    ├── AppDelegate      window + WKWebView, theme application, JS bridge
    ├── PiProcess        spawns `pi --mode rpc`, JSONL both ways,
    │                    LF-only framing; gws/brew/pi state probes
    ├── Theme            dark/light palettes, persisted in UserDefaults
    └── Web/             index.html, style.css, app.js, core.js — the UI
```

Two Swift targets: `PicalmCore` (pure logic: JSONL framing, theme slots,
process probes) and `pi-calm` (glue + Web assets). The bridge is two message
handlers: JS posts commands via `window.picalmSend(obj)`; Swift pushes state
via `window.picalm.{pi,theme,models,extensions,gws,version,…}`. All protocol
logic (id correlation, streaming reconstruction, `agent_settled` handling)
lives in `app.js`; pure UI logic lives in `core.js` so both suites can test
it.

Design rules:

- **Single process pair** — the app and one `pi` child; no helper, no IPC seam.
- **Build hard-fails** — `scripts/make_app.sh` exits 1 on any compile error and
  stamps the build with the git short SHA.
- **No runtime dependencies** — no node_modules in the app, no bundler;
  `pi` is found at `~/.pi/agent/bin/pi` (override with `PI_PATH`).
- **Config lives in `~/.pi/agent/`** — sessions, models.json, settings.json —
  never baked into the repo.

## Tests

```sh
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer swift test   # PicalmCore (XCTest)
node --test Tests/                                                   # Web/core.js logic
```

UI changes get an end-to-end check too — the app can drive itself:

```sh
PICALM_AUTORUN="TEST good morning" PICALM_SHOT=/tmp/picalm-shots/run.png \
  dist/pi-calm.app/Contents/MacOS/pi-calm
```

It submits the query, waits for the agent to settle, and snapshots the
webview to `PICALM_SHOT` (a path outside the repo). Other hooks:
`PICALM_EVAL` (run JS), `PICALM_OPEN=sessions`, `PICALM_FOLDER=<path>`,
`PICALM_DEBUG=1` (→ `/tmp/picalm-debug.log`). Test prompts start with `TEST`
so memory curation can drop them later.

Release: bump `VERSION`, run `./scripts/release.sh` — it tags
`v<VERSION>-arm64` and GitHub Actions builds, publishes and installs it
(Apple Silicon only; the last three releases are kept).

## Contributing

Branches, gates, merge order, releases and the push checklist: see
[docs/contributions.md](docs/contributions.md).
