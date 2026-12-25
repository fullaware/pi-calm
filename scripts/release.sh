#!/bin/sh
# Tag a release and let GitHub Actions build it: tag pushed -> workflow
# builds, publishes and purges. Then wait for the run, pull the artifact
# down and refresh /Applications so local matches the release.
set -e
cd "$(dirname "$0")/.."
REPO=$(pwd)
VER=$(tr -d '[:space:]' < VERSION)
TAG="v$VER-arm64"
git tag "$TAG"
git push -q origin "$TAG"
echo "pushed $TAG — Actions is building"

SHA=$(git rev-parse HEAD)
RUN=""
for i in $(seq 1 30); do
  RUN=$(gh run list --workflow release.yml --limit 5 \
    --json databaseId,headSha \
    -q ".[] | select(.headSha == \"$SHA\") | .databaseId" \
    --repo fullaware/pi-calm 2>/dev/null | head -1 || true)
  [ -n "$RUN" ] && break
  sleep 2
done
[ -n "$RUN" ] || { echo "no workflow run appeared for the tag"; exit 1; }
gh run watch "$RUN" --exit-status --repo fullaware/pi-calm >/dev/null \
  || { gh run view "$RUN" --repo fullaware/pi-calm | tail -6; exit 1; }
echo "Actions published $TAG"

gh release download "$TAG" --pattern pi-calm-arm64.zip --dir dist \
  --repo fullaware/pi-calm --clobber
rm -rf /Applications/pi-calm.app /tmp/pi-calm.app
(cd /tmp && unzip -q "$REPO/dist/pi-calm-arm64.zip")
mv /tmp/pi-calm.app /Applications/pi-calm.app
open /Applications/pi-calm.app
echo "installed $TAG"