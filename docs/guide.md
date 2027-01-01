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
**Sign in / re-authorise** opens Google's consent page and refreshes the
token in place; the status line proves it with a live API call ("Signed in
as you@…"). Credentials stay in gws's own store (`~/.config/gws/`), and the
OAuth client ships inside the app — a fresh machine signs in without gcloud.
That client is scoped to the developer's Workspace organization: if Google
answers *"Access blocked: … can only be used within its organization"*, the
signed-in account is outside it — see the one-time unlock below. Sign-in
itself always goes through the gw broker (gw.fullaware.io) first: one
approval, point-and-click, credentials seeded on the machine. The local
consent flow is only a degraded fallback when the broker is unreachable.

**One-time unlock for everyone** (the owner of the bundled client): open the
project's Auth page in the Google Cloud Console, set the audience to
**External**, then **Publish app** (Testing → In production). The app stays
unverified — Google shows an "unverified app" interstitial with an
Advanced → Continue escape — but then any account on any machine can sign
in. There is no BYO path: if the interstitial or an admin policy blocks it,
the fix is the publish step above, not a client swap.

## 4. Make it yours

- **Settings**: 12 color slots with live pickers, text size 80–150%, a
  provider-grouped model picker, and "Edit models.json".
- The rail's **?** opens Help with starter questions and a FAQ.
- **Sessions are system-wide** (`~/.pi/agent/sessions`): on launch the app
  resumes the most recent session of the selected folder, and choosing a new
  folder continues that folder's last session.

That's it — talk to Pi, and Pi does the work on your desktop.
# t2
