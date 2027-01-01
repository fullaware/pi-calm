# Contributing to pi-calm

How you and your team co-change this repo without stepping on each other or on
each other's machines. Read this once, then keep the checklist at the bottom in
view.

## What this repo is

A minimal native macOS chat UI for the [pi](https://pi.dev) coding harness:
one Swift executable whose whole job is glue (windows, themes, processes,
updates) around **one `WKWebView`** that renders the entire UI.

| Path | What lives there |
|------|------------------|
| `Sources/pi-calm/Web/` | The UI: `index.html`, `style.css`, `app.js` (protocol, pages), `core.js` (pure helpers: markdown, formatting) |
| `Sources/pi-calm/` | Swift glue: `AppDelegate` (RPC bridge, themes, gws, skills, updates), `main.swift` |
| `Sources/PicalmCore/` | Testable Swift: JSON, the pi RPC process, session scan, themes |
| `tests/core.test.mjs` | JS tests for `core.js` (`node --test tests/core.test.mjs`) |
| `Tests/PicalmCoreTests/` | Swift tests (`swift test`) |
| `scripts/make_app.sh` | Builds `dist/pi-calm.app` |
| `scripts/release.sh` | Tags a release, waits on Actions, installs the artifact |
| `.github/workflows/release.yml` | Builds and publishes the release on tag push |
| `install.sh` | The `curl … \| sh` installer users run |
| `docs/` | Guide, demo page, and per-day fix logs |

Division of labour the code follows: **JS owns all UI and protocol logic;
Swift owns the machine** (processes, files, themes, updates). New feature?
First ask which side owns it. Shell commands the app itself needs — first-launch
setup, gws install — run in Swift (`runShellCommand`), never through pi's RPC
`bash`: a fresh machine has no pi to forward to yet.

## Remotes

- `origin` — `git@github.com:fullaware/pi-calm.git`. **Canonical.** Nothing
  here force-pushes (see *Destructive*).

## The workflow

1. **Branch off main.** Never commit straight to main — every change arrives
   through a branch and a pull request.
   ```sh
   git fetch origin
   git switch -c fix/<topic> origin/main      # or feat/<topic>
   ```
   One topic per branch. `fix/night-fixes-2026-12-25` was the pattern: a
   short-lived branch collecting one batch of fixes.

2. **Keep the gates green while you work**, not just at the end:
   ```sh
   node --test tests/core.test.mjs                                # JS helpers
   # (a bare directory arg fails on Node ≥ 24 — name the file)
   DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer swift test
   ./scripts/make_app.sh                                         # must succeed
   ```
   `make_app.sh` hard-fails on any Swift error — a red build means red ship.

3. **Look at the app, don't trust the code.** The autotest hooks let a build
   drive itself and screenshot itself:
   ```sh
   PICALM_EVAL="setTimeout(()=>document.getElementById('sessions-open').click(),2500)" \
   PICALM_SHOT=/tmp/shot.png dist/pi-calm.app/Contents/MacOS/pi-calm
   ```
   Then *read the PNG*. Prompts you send the agent start with `TEST`.
   Other hooks: `PICALM_OPEN=sessions|skills|extensions`, `PICALM_FOLDER=<path>`,
   `PICALM_DEBUG=1` (logs RPC traffic to `/tmp/picalm-debug.log`).

4. **Commit small and in the imperative**, message saying why, not what:
   `gws install also sets its skills to auto-load`, not `update stuff`.
   Tests and code move together: a changed helper updates its test in the
   same commit.

5. **Land it through a pull request.** Main only ever moves by merge:
   ```sh
   git switch fix/<topic> && git merge main   # resolve conflicts here first
   git push -u origin fix/<topic>
   gh pr create --fill
   gh pr merge fix/<topic> --merge --delete-branch
   git switch main && git pull
   ```
   The PR is the review surface: anyone can read the diff and comment before
   it merges. Merging locally without a PR is the exception, not the rule.

6. **Ship a release.** `dist/` is gitignored, so the committed tree and the
   shipped app must agree via a release, never by hand — and the release is
   built by GitHub Actions, not by your machine:
   ```sh
   printf '0.x.y\n' > VERSION && git commit -am "release 0.x.y" \
     && ./scripts/release.sh
   ```
   `release.sh` tags `v<VERSION>-arm64` and pushes it; the `release` workflow
   (`.github/workflows/release.yml`, on a macOS runner) builds the app,
   zips it, publishes the release and keeps only the three most recent —
   older ones go with their tags. The script then watches the run, downloads
   the artifact and refreshes `/Applications/pi-calm.app`. The arch suffix is
   real: Apple Silicon only. If the build fails the tag is wrong: delete it
   (`git tag -d <tag>` and `git push origin :refs/tags/<tag>`), fix on a
   branch, merge, re-run — the tag must sit on the commit that builds green.

   **Runner-capacity fallback.** If the annotation says the job "was not
   acquired by Runner" (macOS arm64 pool congested), don't wait for it: cancel
   the stuck run, build locally (`./scripts/make_app.sh`), zip
   `dist/pi-calm.app` as `pi-calm-arm64.zip`, and publish the same tag with
   `gh release create v<VERSION>-arm64 <zip>` — then refresh `/Applications`
   as usual. Same commit, same artifact, same tag; Actions stays the default
   once capacity recovers. **Order matters:** bump and commit VERSION first,
   *then* run `make_app.sh` — the bundle stamps its version from VERSION at
   build time, so a zip built before the bump ships the previous version
   (this is how 0.9.52–0.9.54 initially published stale artifacts, and why a
   test machine kept relaunching "0.9.53" after clicking update). The gws OAuth client ships inside the bundle
   from the `CLIENT_SECRET_JSON` repo secret, since it is gitignored.

## Destructive changes need a second pair of eyes

Anything that can't be undone by the next commit asks first, with a failback
plan: force pushes, deleting releases/tags/branches, overwriting
`/Applications/pi-calm.app`, rewriting git history. A bad merge resolved on a
branch is safe; a force push over main is not.

## Ground rules

- **No secrets in the tree.** `client_secret.json` ships inside the app bundle
  and is gitignored. If you're about to commit a key, stop.
- **No user paths in code.** Everything resolves through `~`
  (`FileManager`, `NSTemporaryDirectory`), so two machines behave the same.
- **The stack is Swift + one webview + pi.** No new runtime dependency (no
  npm install at run time, no python) without a very good reason in the commit
  message.
- **`dist/` and `.build/` are ignored.** Never commit them; rebuild instead.
- **Themes and colours are CSS custom properties** pushed from Swift. New UI
  colour? Add a variable in `Theme.json`, don't hardcode a hex.

## Checklist before pushing

- [ ] `node --test tests/core.test.mjs` and `swift test` pass
- [ ] `./scripts/make_app.sh` builds
- [ ] You looked at a screenshot of the change, not just the diff
- [ ] Tests updated for every helper you changed
- [ ] No secrets, no hardcoded `/Users/…` paths, no new runtime deps
- [ ] Main merged into your branch; conflicts resolved before the PR
- [ ] Landed via PR: branch pushed, PR opened, merged, branch deleted
- [ ] Pushed `origin`
- [ ] If it ships: VERSION bumped, `release.sh` run — Actions builds and
      publishes (keeping the last three), `/Applications` refreshed