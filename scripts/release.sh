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
echo "released v$VER-arm64"