# Setting up pi-calm

A first-run walkthrough: install the app, let it install pi, optionally
connect Google.

## 1. Install the app

```sh
curl -fsSL https://raw.githubusercontent.com/fullaware/pi-calm/main/install.sh | sh
```

Installs `pi-calm.app` into `/Applications` (or `~/Applications` when that
isn't writable) and launches it. Re-running the same command updates an
existing install. From source instead: clone the repo, `./scripts/make_app.sh`,
`open dist/pi-calm.app` — macOS on Apple Silicon plus a Swift toolchain.

## 2. First launch: the setup modal

If pi-calm can't find `pi`, a **Set up pi-calm** modal appears. A master
checkbox selects everything; each item is also individually checkable, in two
cards:

- **pi & its extensions** — pi itself (the official pi.dev installer) plus
  the recommended extensions:
  - `pi-web-access` — lets Pi fetch webpages and search the internet
  - `pi-subagents` — Pi hands big jobs to helper agents, in parallel
  - `pi-token-speed` — tokens/s and cost of each reply
  - `@dietrichgebert/ponytail` — keeps Pi's answers lean
- **Homebrew & its apps** — Homebrew, and `googleworkspace-cli` (the `gws`
  CLI pi uses for Google).

**Install selected** runs the installers, restarts pi and replays your last
chat. **Skip** closes the modal — every piece can be installed later from
Settings.

## 3. Connect Google (optional)

Settings → **Google integration** shows the version of each piece (Homebrew,
`gws`) with a green ✓ when ready, or Install / Upgrade buttons otherwise.
**Google access** runs on the official Google Workspace CLI (**gwscli**).
Setup installs it together with its packaged agent skills, and pi then handles
email, calendar, drive, docs and sheets in plain language.

**Sign in** is one click, then Google's own consent screen — the same one
every consumer app uses. pi-calm asks the gw broker for a sign-in record and
opens Google directly (`prompt=consent`): you see "pi-calm wants access to
Gmail, Calendar, Drive…", click **Allow**, done. The app is not verified yet,
so Google may show its usual unverified-app interstitial once (Advanced →
Continue); that is the normal consumer-app experience, not an error.

The broker keeps the refresh token keyed by your account email, so pensive
can act on your mail later, and the same record seeds gwscli's local token
store — pi refreshes natively forever. No console, no downloads, no files
to manage; the setup URL also prints on the card in case no browser opens.

## 4. Make it yours

- **Settings**: 12 color slots with live pickers, text size 80–150%, a
  provider-grouped model picker, and "Edit models.json".
- The rail's **?** opens Help with starter questions and a FAQ.
- **Sessions are system-wide** (`~/.pi/agent/sessions`): on launch the app
  resumes the most recent session of the selected folder, and choosing a new
  folder continues that folder's last session.

That's it — talk to Pi, and Pi does the work on your desktop.
# t2
