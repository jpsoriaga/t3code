#!/bin/sh
# Installs the locally built fork app as /Applications/T3 Code.app.
#
# Checks that the build's embedded commit is HEAD, then detaches into its own session
# (so quitting T3 Code, which kills its agent sessions, cannot kill the installer) and
# waits for T3 Code to quit (never force-quits). Then: backs up ~/.t3/userdata, moves the
# current app aside to ~/Applications (never deleted), copies the build in, verifies the
# installed commit, re-registers it with Launch Services and opens it.
# Every run appends to ~/.t3/fork-install.log, ending in "INSTALL OK" or "INSTALL FAILED".
set -eu

REPO_ROOT=$(cd "$(dirname "$0")/.." && pwd)
SCRIPT="$REPO_ROOT/scripts/fork-install-mac.sh"
DEST_APP="/Applications/T3 Code.app"
USERDATA="$HOME/.t3/userdata"
LOG="$HOME/.t3/fork-install.log"
LSREGISTER=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister

# Prints the t3codeCommitHash embedded in an app's app.asar package.json (empty if missing).
embedded_commit() {
  "$NODE" -e '
    const fs = require("fs");
    try {
      const fd = fs.openSync(process.argv[1], "r");
      const head = Buffer.alloc(16);
      fs.readSync(fd, head, 0, 16, 0);
      const json = Buffer.alloc(head.readUInt32LE(12));
      fs.readSync(fd, json, 0, json.length, 16);
      const entry = JSON.parse(json.toString()).files["package.json"];
      const data = Buffer.alloc(entry.size);
      fs.readSync(fd, data, 0, entry.size, 8 + head.readUInt32LE(4) + Number(entry.offset));
      console.log(JSON.parse(data.toString()).t3codeCommitHash || "");
    } catch { console.log(""); }
  ' "$1/Contents/Resources/app.asar"
}

if [ "${FORK_INSTALL_DETACHED:-0}" != 1 ]; then
  NODE=$(command -v node) || { echo "node not found in PATH." >&2; exit 1; }
  if [ -z "${1:-}" ]; then
    # The DMG build keeps only the .dmg/.zip; unpack the newest zip.
    ZIP=$(ls -t "$REPO_ROOT"/release/T3-Code-*-arm64.zip 2>/dev/null | head -n 1)
    [ -n "$ZIP" ] || { echo "No release/T3-Code-*-arm64.zip; run the DMG build first." >&2; exit 1; }
    rm -rf "$REPO_ROOT/release/mac-arm64"
    ditto -x -k "$ZIP" "$REPO_ROOT/release/mac-arm64"
  fi
  SOURCE_APP=${1:-$(find "$REPO_ROOT/release/mac-arm64" -maxdepth 1 -name '*.app' | head -n 1)}
  [ -n "$SOURCE_APP" ] && [ -d "$SOURCE_APP" ] || { echo "No built app; run the DMG build first." >&2; exit 1; }
  SOURCE_APP=$(cd "$SOURCE_APP" && pwd)
  if [ -f "$SOURCE_APP/Contents/Resources/app-update.yml" ]; then
    echo "Refusing to install: $SOURCE_APP has an update feed (app-update.yml)." >&2
    exit 1
  fi
  HEAD_COMMIT=$(git -C "$REPO_ROOT" rev-parse HEAD)
  BUILT=$(embedded_commit "$SOURCE_APP")
  case "$HEAD_COMMIT" in
    "${BUILT:-none}"*) ;;
    *)
      echo "Refusing to install: build is commit '${BUILT:-unknown}', HEAD is ${HEAD_COMMIT}. Rebuild first." >&2
      exit 1
      ;;
  esac

  mkdir -p "$(dirname "$LOG")"
  printf '\n=== %s: armed for %s (%s)\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$BUILT" "$SOURCE_APP" >>"$LOG"
  export FORK_INSTALL_DETACHED=1 NODE SOURCE_APP EXPECTED_COMMIT="$BUILT"
  # Double fork + setsid: the installer leaves T3 Code's process tree and session.
  perl -MPOSIX -e 'fork and exit; POSIX::setsid(); exec @ARGV' /bin/sh "$SCRIPT" >>"$LOG" 2>&1 </dev/null
  echo "Installer armed for $BUILT. Quit T3 Code (Cmd+Q) to install. Log: $LOG"
  exit 0
fi

# ---- Detached installer ----
STATUS="waiting for T3 Code to quit"
trap '[ "$STATUS" = done ] || echo "INSTALL FAILED: $STATUS"' EXIT
log() { echo "$(date '+%H:%M:%S') $*"; }

log "Waiting for T3 Code to quit..."
while pgrep -f '\.app/Contents/MacOS/T3 Code' >/dev/null 2>&1; do sleep 2; done
log "T3 Code quit."

STATUS="backing up $USERDATA"
BACKUP="$HOME/.t3/userdata-backup-$(date +%Y-%m-%d-%H%M%S)"
cp -Rp "$USERDATA" "$BACKUP"
log "Backed up $USERDATA to $BACKUP"

STATUS="moving the current app aside"
mkdir -p "$HOME/Applications"
PREVIOUS=""
for app in "/Applications/T3 Code (Beta).app" "$DEST_APP"; do
  [ -d "$app" ] || continue
  if [ -f "$app/Contents/Resources/app-update.yml" ]; then
    old="$HOME/Applications/Old T3 Code.app"
  else
    old="$HOME/Applications/T3 Code fork $(embedded_commit "$app" | cut -c1-8).app"
  fi
  [ -e "$old" ] && old="${old%.app} $(date +%Y-%m-%d-%H%M%S).app"
  mv "$app" "$old"
  "$LSREGISTER" -u "$old" 2>/dev/null || true
  [ "$app" = "$DEST_APP" ] && PREVIOUS=$old
  log "Moved $app to $old"
done

STATUS="copying $SOURCE_APP to $DEST_APP"
ditto "$SOURCE_APP" "$DEST_APP"
xattr -dr com.apple.quarantine "$DEST_APP" 2>/dev/null || true

INSTALLED=$(embedded_commit "$DEST_APP")
if [ "$INSTALLED" != "$EXPECTED_COMMIT" ]; then
  STATUS="installed app reports commit '${INSTALLED:-unknown}', expected $EXPECTED_COMMIT"
  rm -rf "$DEST_APP"
  [ -n "$PREVIOUS" ] && mv "$PREVIOUS" "$DEST_APP" && log "Restored previous app."
  exit 1
fi

# Every copy shares the bundle id; register only the installed one so the Dock and Spotlight open it.
"$LSREGISTER" -u "$SOURCE_APP" 2>/dev/null || true
"$LSREGISTER" -f -R "$DEST_APP"
STATUS=done
log "INSTALL OK $INSTALLED"
[ "${NO_OPEN:-0}" = 1 ] || open "$DEST_APP"
