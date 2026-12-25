#!/bin/sh
# pi-calm installer — fetches the latest GitHub release and installs it.
#   curl -fsSL https://raw.githubusercontent.com/fullaware/pi-calm/main/install.sh | sh
set -eu

REPO="fullaware/pi-calm"
ASSET="pi-calm-arm64.zip"

api=$(curl -fsSL "https://api.github.com/repos/$REPO/releases/latest")
url=$(printf '%s' "$api" \
  | grep -o "\"browser_download_url\": *\"[^\"]*$ASSET\"" \
  | sed 's/.*"\(https[^"]*\)"/\1/')
[ -n "$url" ] || { echo "no $ASSET on the latest release" >&2; exit 1; }
ver=$(printf '%s' "$api" | sed -n 's/.*"tag_name": *"v\([^"]*\)".*/\1/p')

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
curl -fsSL -o "$tmp/$ASSET" "$url"
unzip -q "$tmp/$ASSET" -d "$tmp"

dest="/Applications"
[ -w "$dest" ] || dest="$HOME/Applications"
mkdir -p "$dest"
rm -rf "$dest/pi-calm.app"
mv "$tmp/pi-calm.app" "$dest/pi-calm.app"
# Ad-hoc signed: drop any quarantine flag so Gatekeeper never objects.
xattr -d com.apple.quarantine "$dest/pi-calm.app" 2>/dev/null || true

echo "installed $dest/pi-calm.app (v$ver)"
open "$dest/pi-calm.app"