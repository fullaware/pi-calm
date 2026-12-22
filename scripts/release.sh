#!/bin/sh
# Zip the built app and publish it as a GitHub release tagged with the
# current short SHA. Requires: gh authenticated (gh auth login once).
set -e
cd "$(dirname "$0")/.."
./scripts/make_app.sh
SHA=$(git rev-parse --short HEAD)
VER=$(tr -d '[:space:]' < VERSION)
rm -f dist/pi-calm.zip
(cd dist && zip -qry pi-calm.zip pi-calm.app)
gh release create "v$VER" dist/pi-calm.zip \
  --title "pi-calm $VER" \
  --notes "Built from $SHA — open PiCalm via System Settings > Privacy if Gatekeeper objects." \
  || { echo "release v$VER exists; uploading asset"; \
       gh release upload "v$VER" dist/pi-calm.zip --clobber; }
echo "released v$VER"