#!/bin/sh
# Installs the locally built fork app as /Applications/T3 Code.app.
# Waits for any running T3 Code to quit (never force-quits), backs up ~/.t3/userdata,
# moves an official app (one with an update feed) aside to ~/Applications, clears
# Gatekeeper quarantine on the ad-hoc-signed build, then opens it.
set -eu

REPO_ROOT=$(cd "$(dirname "$0")/.." && pwd)
if [ -z "${1:-}" ]; then
  # The DMG build keeps only the .dmg/.zip; unpack the newest zip.
  ZIP=$(ls -t "$REPO_ROOT"/release/T3-Code-*-arm64.zip 2>/dev/null | head -n 1)
  [ -n "$ZIP" ] || { echo "No release/T3-Code-*-arm64.zip; run the DMG build first." >&2; exit 1; }
  rm -rf "$REPO_ROOT/release/mac-arm64"
  ditto -x -k "$ZIP" "$REPO_ROOT/release/mac-arm64"
fi
SOURCE_APP=${1:-$(find "$REPO_ROOT/release/mac-arm64" -maxdepth 1 -name '*.app' | head -n 1)}
DEST_APP="/Applications/T3 Code.app"
USERDATA="$HOME/.t3/userdata"

[ -n "$SOURCE_APP" ] && [ -d "$SOURCE_APP" ] || { echo "No built app; run the DMG build first." >&2; exit 1; }
if [ -f "$SOURCE_APP/Contents/Resources/app-update.yml" ]; then
  echo "Refusing to install: $SOURCE_APP has an update feed (app-update.yml)." >&2
  exit 1
fi

while pgrep -f '\.app/Contents/MacOS/T3 Code' >/dev/null 2>&1; do
  echo "Waiting for T3 Code to quit..."
  sleep 2
done

BACKUP="$HOME/.t3/userdata-backup-$(date +%Y-%m-%d-%H%M%S)"
cp -Rp "$USERDATA" "$BACKUP"
echo "Backed up $USERDATA to $BACKUP"

for app in "/Applications/T3 Code (Beta).app" "$DEST_APP"; do
  [ -d "$app" ] || continue
  if [ -f "$app/Contents/Resources/app-update.yml" ]; then
    # Official build: keep it, never delete it.
    old="$HOME/Applications/Old T3 Code.app"
    [ -e "$old" ] && old="$HOME/Applications/Old T3 Code $(date +%Y-%m-%d-%H%M%S).app"
    mkdir -p "$HOME/Applications"
    mv "$app" "$old"
    echo "Moved official $app to $old"
  else
    rm -rf "$app"
  fi
done

ditto "$SOURCE_APP" "$DEST_APP"
xattr -dr com.apple.quarantine "$DEST_APP" 2>/dev/null || true
echo "Installed $DEST_APP"
[ "${NO_OPEN:-0}" = 1 ] || open "$DEST_APP"
