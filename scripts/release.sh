#!/bin/sh
# Zip the built app and publish it as a GitHub release tagged v<VERSION>-arm64
# (the git short SHA goes in the release notes). Requires: gh authenticated
# (gh auth login once).
set -e
cd "$(dirname "$0")/.."
./scripts/make_app.sh
SHA=$(git rev-parse --short HEAD)
VER=$(tr -d '[:space:]' < VERSION)
rm -f dist/pi-calm-arm64.zip
(cd dist && zip -qry pi-calm-arm64.zip pi-calm.app)
gh release create "v$VER-arm64" dist/pi-calm-arm64.zip \
  --title "pi-calm $VER (arm64)" \
  --notes "Built from $SHA — Apple Silicon only; open via System Settings > Privacy if Gatekeeper objects." \
  || { echo "release v$VER-arm64 exists; uploading asset"; \
       gh release upload "v$VER-arm64" dist/pi-calm-arm64.zip --clobber; }
# Keep only the three most recent releases (gh lists newest first).
gh release list --limit 100 | tail -n +2 | awk -F'\t' '{print $3}' \
  | tail -n +4 | while read -r t; do
  [ -n "$t" ] && gh release delete "$t" --cleanup-tag -y \
    </dev/null >/dev/null 2>&1 || true
done
echo "released v$VER-arm64"