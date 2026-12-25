#!/bin/bash
# Build pi-calm.app (release) into dist/
set -euo pipefail
cd "$(dirname "$0")/.."

# Build hard-fails on error. A stale binary is worse than no binary.
if ! swift build -c release; then
    echo "ERROR: build failed — dist/pi-calm.app was NOT updated." >&2
    exit 1
fi

APP=dist/pi-calm.app
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
# Use the real bin path — it is not always .build/release.
BIN=$(swift build --show-bin-path -c release)
cp "$BIN/pi-calm" "$APP/Contents/MacOS/pi-calm"
cp -R Sources/pi-calm/Web "$APP/Contents/Resources/Web"
# The OAuth client ships in the bundle but not in git (push protection);
# builds on machines without one simply seed nothing.
[ -f "$HOME/.config/gws/client_secret.json" ] \
  && cp "$HOME/.config/gws/client_secret.json" "$APP/Contents/Resources/" \
  || true
iconutil -c icns -o "$APP/Contents/Resources/PiCalm.icns" logo.iconset
# SPM resource bundles land next to the executable in .build; copy the one
# this target produces so Bundle.main can find index.html either way.
find .build/release -maxdepth 1 -name '*_pi-calm.bundle' -exec cp -R {} "$APP/Contents/Resources/" \; 2>/dev/null || true

cat > "$APP/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleName</key>            <string>pi-calm</string>
    <key>CFBundleDisplayName</key>     <string>pi-calm</string>
    <key>CFBundleIdentifier</key>      <string>com.fullaware.picalm</string>
    <key>CFBundleExecutable</key>      <string>pi-calm</string>
    <key>CFBundleIconFile</key>        <string>PiCalm</string>
    <key>CFBundlePackageType</key>     <string>APPL</string>
    <key>CFBundleShortVersionString</key> <string>__VER__</string>
    <key>CFBundleVersion</key>         <string>__BUILD__</string>
    <key>LSMinimumSystemVersion</key>  <string>13.0</string>
    <key>CFBundleDocumentTypes</key>
    <array>
        <dict>
            <key>CFBundleTypeName</key>      <string>Markdown / HTML</string>
            <key>CFBundleTypeRole</key>      <string>Viewer</string>
            <key>LSItemContentTypes</key>
            <array>
                <string>net.daringfireball.markdown</string>
                <string>public.html</string>
            </array>
        </dict>
    </array>
    <key>NSHighResolutionCapable</key> <true/>
</dict>
</plist>
PLIST

# Stamp the build number with the git short SHA so Help shows "0.1.0 (abc1234)".
BUILD=$(git rev-parse --short HEAD 2>/dev/null || echo dev)
sed -i '' "s/__BUILD__/$BUILD/" "$APP/Contents/Info.plist"
# Version comes from the repo's VERSION file (single source of truth).
VER=$(cat VERSION 2>/dev/null | tr -d '[:space:]')
sed -i '' "s/__VER__/$VER/" "$APP/Contents/Info.plist"

codesign --force --sign - "$APP" 2>/dev/null || true
# Replacing /Applications/pi-calm.app in place leaves LaunchServices with a
# stale registration of the old bundle, and `open -a pi-calm file.md` then
# shows "cannot open files in the Markdown / HTML format" instead of
# reaching the open handler. Re-register the installed copy after a build.
LSR=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
[ -d /Applications/pi-calm.app ] && "$LSR" -f /Applications/pi-calm.app 2>/dev/null
echo "Built $APP"