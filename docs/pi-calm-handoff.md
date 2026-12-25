# Handoff: `pi-calm.app` — "won't run" resolves to a broken document-open path

**Audience:** another agent session (and Brandon, the author).
**Date of investigation:** Thu 2026-12-24, ~14:30–15:00 local.
**Machine:** Apple Silicon M4, 36 GB, macOS 26.7.3 (build 25G342).

---

## 0. Headline — read this first

**pi-calm is not broken and does not fail to launch.** Screenshots taken during
this investigation (see §6) show it running normally with a full window: a
session sidebar, a tab bar, a live rendered `pi` transcript, and a status bar.

What actually happens is that **pi-calm declares itself able to open Markdown and
HTML files, and then refuses to open them**, producing:

> **The document "picalm-test.md" could not be opened. pi-calm cannot open files
> in the "Markdown / HTML" format.**

That alert is almost certainly what Grant saw and reported as "it won't run."

**Correction of record:** an earlier pass of this investigation concluded the app
"launches and self-terminates within ~0.3 s." That conclusion was **wrong** and
was an artifact of the investigator's own `open -a … file.md` invocations plus
unreliable process matching (see §5). Do not chase self-termination. The
document-open failure is the real, reproducible defect.

---

## 1. The report

Grant installed an app written by **Brandon** (GitHub `fullaware`) called
**pi-calm** into `/Applications/pi-calm.app` and reported **"it won't run."**

---

## 2. What the app is

A native **AppKit** app hosting a **WKWebView** that loads bundled web content —
a GUI front-end for the `pi` coding agent. From the screenshots:

- Window title: `π – Tach App - grant`
- Left sidebar lists sessions: `π – Tach App - grant` (subtitle `pi · Tach App`,
  path `~`) and `MacBook-Pro.local` (path `~`)
- A tab bar with one tab `π – Tach App - grant`, and toolbar controls top-right
  (terminal, globe, split-view, layout)
- Main pane renders a live `pi` transcript, including tool-call blocks
- Bottom status bar: `~ • Tach App`, token/cost line
  `↑1.9M ↓462k R22M W212k CH99.8% $0.785 28.6%/262k (auto)`, model name
  `halogen-qwen3.8-flash-next` at bottom-right, an `Upgrade` button bottom-left

Bundle facts:

| Item | Value |
|---|---|
| Path | `/Applications/pi-calm.app` |
| Bundle ID | `com.fullaware.picalm` |
| Version | 0.9.27 (`CFBundleVersion` `4b6d924`) |
| Executable | `Contents/MacOS/pi-calm`, Mach-O arm64 **thin**, 356,752 B |
| Bundle file dates | all Dec 24 14:30 |
| Web assets | `Contents/Resources/Web/`: `index.html` 6,994 B, `app.js` 64,305 B, `core.js` 9,944 B, `style.css` 21,429 B |
| Other resources | `PiCalm.icns`, **`client_secret.json`** (460 B, mode `-rw-------`) |
| Signing | `Signature=adhoc`, `flags=0x2(adhoc)`, `TeamIdentifier=not set` |
| `spctl -a -vv` | **rejected** (expected for ad-hoc) |
| `codesign --verify --deep --strict` | **valid on disk / satisfies DR** — bundle is intact |
| Quarantine | **none** — `xattr -l` shows only `com.apple.provenance` |
| `pi` on this Mac | `/opt/homebrew/bin/pi` → `../lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js` |
| `~/.pi/agent/bin/pi` | **does not exist** (`~/.pi/agent/bin/` contains only `fd`) |

Notable strings in the binary:
`window.webkit.messageHandlers.toPi.postMessage(obj);`,
`/.pi/agent/bin/pi`, `/opt/homebrew/bin/`, `HOMEBREW_NO_AUTO_UPDATE`,
`.pi/agent/sessions`, `.pi/agent/extensions`, `.pi/agent/models.json`,
`.pi/agent/skills`, `applicationShouldTerminate:`,
`applicationShouldTerminateAfterLastWindowClosed:`, `isExecutableFileAtPath:`,
`stringByExpandingTildeInPath`, `terminate`, `terminate:`.

---

## 3. The actual bug

`Info.plist` declares:

```
CFBundleDocumentTypes[0]:
  CFBundleTypeName     = "Markdown / HTML"
  CFBundleTypeRole     = "Viewer"
  LSItemContentTypes   = [ "net.daringfireball.markdown", "public.html" ]
```

But the app has no working reader for those types. Reproduce:

```bash
printf '# Test\n\nhello\n' > /tmp/picalm-test.md
open -a /Applications/pi-calm.app /tmp/picalm-test.md
```

Result: the alert quoted in §0. This reproduced on every attempt (14:52 and
14:55; three screenshots captured).

The alert text — *"cannot open files in the Markdown / HTML format"* — is the
standard AppKit message from `NSDocumentController` when a declared type has no
handler. So the mismatch is: **the document type is advertised but not
implemented.**

### Two acceptable fixes for Brandon

1. **Implement it.** Handle the open (e.g. `application(_:open:)` /
   `application(_:openFile:)`, or an `NSDocumentController` subclass) and render
   the file — the app already ships a Markdown/HTML viewer path in its web
   assets, and the binary references `pathExtension` and
   `fileExistsAtPath:isDirectory:`.
2. **Stop advertising it.** Remove the `CFBundleDocumentTypes` entry (or set
   `CFBundleTypeRole` to `None`) so Finder/`open` don't offer pi-calm for
   `.md`/`.html`. Right now it looks like a broken file association from the
   user's side.

Either way, **never show a bare error and leave the user with nothing** — if a
document can't be opened, the app should still show its normal window.

---

## 4. Secondary issue: distribution / Gatekeeper

Ad-hoc signed, not notarized, `spctl` rejects it. It runs on Grant's Mac only
because the copy carries no quarantine flag. **If Brandon distributes it by
download, AirDrop, or a zip, Gatekeeper will block it on the recipient's Mac.**
Fix for recipients: right-click → Open, or
`xattr -d com.apple.quarantine /Applications/pi-calm.app`. Proper fix: sign and
notarize, or at minimum document the right-click-Open step.

Independent of §3, but he will hit it the moment someone else installs it.

---

## 5. What was ruled out, and one false lead to avoid

**Ruled out:** Gatekeeper/quarantine (no xattr, `open` returns no error);
damaged bundle (`codesign --verify --deep --strict` passes); crash (no entry in
`~/Library/Logs/DiagnosticReports/`, ever); arch mismatch (arm64 on arm64);
missing web assets (WebKit loaded all four successfully); malformed `Info.plist`
(`plutil -p` clean).

**False lead — do not chase:** an earlier pass observed the process disappearing
~0.3 s after launch when started with no document, and ~10 s after launch when
started with a document, and concluded self-termination. The screenshots prove
the app was in fact alive and displaying a window during that window of time.
Likely causes of the bad reading: `open -a … file.md` forwards the open request
to an already-running instance rather than starting a new one, and the
`pgrep -f 'MacOS/pi-calm'` pattern did not reliably match the running instance.
Also, launching the binary directly from a shell returned exit status **141
(SIGPIPE)** with no output — an artifact of launching a GUI app from a terminal,
not a real failure.

**Still unexamined:** a `TCCAccessRequest() IPC` appears early in the launch log.
The user TCC database could not be read without Full Disk Access. Probably
incidental, but it is the one thing in the launch path nobody looked at.

---

## 6. Evidence on disk

Screenshots (all show the same alert over a healthy pi-calm window):

- `~/Desktop/Screenshots/2026-12-24-pi-calm-document-cannot-open-error.jpg` (14:52)
- `~/Desktop/Screenshots/2026-12-24-pi-calm-document-open-error.jpg` (14:55)
- `~/Desktop/Screenshots/2026-12-24-pi-calm-document-cannot-open-error-2` (14:55, JPEG, no extension)

Captured launch log (WebKit/AppKit trace of a launch reaching first paint):
`/tmp/pc.log`, `/tmp/pc2.log`.

---

## 7. Acceptance criteria

1. `open -a /Applications/pi-calm.app /tmp/picalm-test.md` either renders the
   file or the app shows its normal window with an in-app explanation — no bare
   "cannot open files in the Markdown / HTML format" alert.
2. Launching pi-calm with no document shows its window and stays running until
   the user quits it.
3. A recipient who downloads the app can launch it after a documented,
   one-time step (or it is notarized).

---

## 8. Questions for Brandon

1. Is the Markdown/HTML viewer supposed to work, or is the
   `CFBundleDocumentTypes` entry left over from a template?
2. What is the intended entry point — double-click a file, or launch and pick a
   session from the sidebar?
3. Does the app require `~/.pi/agent/bin/pi`? On this Mac `pi` is at
   `/opt/homebrew/bin/pi` and `~/.pi/agent/bin/pi` does not exist. The binary
   contains that literal path and calls `isExecutableFileAtPath:`.
4. Should `client_secret.json` ship inside the bundle? Anyone with the app has
   that file.
