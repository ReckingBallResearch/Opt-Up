#!/bin/bash
# Opt-Up installer for Mac: builds the desktop app from this folder and puts it in /Applications.
# Safe to run again: it updates the app and keeps your data (~/Library/Application Support/Opt-Up/data).
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP="/Applications/Opt-Up.app"
DATA="$HOME/Library/Application Support/Opt-Up/data"
LOG="${TMPDIR:-/tmp}/opt-up-build.log"
step(){ printf '\n\033[1;34m==> %s\033[0m\n' "$1"; }
fail(){ printf '\n\033[1;31mError: %s\033[0m\n' "$1"; exit 1; }

[ "$(uname)" = "Darwin" ] || fail "This installer is for macOS. On Windows or Linux, run npm install and then npm run dev (see README.md)."
case "$(uname -m)" in arm64) ARCH=arm64 ;; x86_64) ARCH=x64 ;; *) fail "Unsupported Mac processor: $(uname -m)" ;; esac
MACOS="$(sw_vers -productVersion)"
[ "${MACOS%%.*}" -ge 13 ] || fail "Opt-Up needs macOS 13 (Ventura) or newer, and this Mac has $MACOS. Update it in System Settings > General > Software Update."

# 1. Node.js 20 or newer, only needed to build the app
NODE_OK=0
if command -v node >/dev/null 2>&1; then
  [ "$(node -p 'process.versions.node.split(".")[0]')" -ge 20 ] && NODE_OK=1
fi
if [ $NODE_OK -eq 0 ]; then
  step "Installing Node.js (you'll be asked for your Mac password)"
  PKG=$(curl -fsSL https://nodejs.org/dist/latest-v22.x/ | grep -o 'node-v22[0-9.]*\.pkg' | head -1)
  [ -n "$PKG" ] || fail "Couldn't find the Node.js installer. Install it from https://nodejs.org and run this again."
  curl -fL "https://nodejs.org/dist/latest-v22.x/$PKG" -o "/tmp/$PKG"
  sudo installer -pkg "/tmp/$PKG" -target /
  rm -f "/tmp/$PKG"
  export PATH="/usr/local/bin:$PATH"
  command -v node >/dev/null 2>&1 || fail "Node.js didn't install. Install it from https://nodejs.org and run this again."
fi
echo "Node $(node -v)"

# 2. Build in this folder
cd "$SRC"
step "Installing build tools (first run takes a few minutes)"
npm install --no-audit --no-fund --loglevel=error
step "Building Opt-Up for $ARCH"
rm -rf release
{ npx vite build && node scripts/bundle-server.mjs && CSC_IDENTITY_AUTO_DISCOVERY=false npx electron-builder --mac --"$ARCH" --dir; } >"$LOG" 2>&1 \
  || { tail -20 "$LOG"; fail "Build failed. Full log: $LOG"; }
BUILT=$(find release -maxdepth 2 -name 'Opt-Up.app' -type d | head -1)
[ -n "$BUILT" ] || fail "Build finished but Opt-Up.app wasn't found in release/."

# 3. First install only: bring over data from running "npm run dev" in this folder.
if [ -f "$SRC/data/opt-up.json" ] && [ ! -f "$DATA/opt-up.json" ]; then
  step "Copying your data from $SRC/data into the app"
  mkdir -p "$DATA"
  cp -R "$SRC/data/." "$DATA/"
fi

# 4. Install. The app isn't signed by a registered developer, so it's signed locally to open without warnings.
step "Installing to /Applications"
if pgrep -xq "Opt-Up"; then osascript -e 'quit app "Opt-Up"' >/dev/null 2>&1 || true; sleep 2; fi
rm -rf "$APP" 2>/dev/null || sudo rm -rf "$APP"
cp -R "$BUILT" "$APP" 2>/dev/null || sudo cp -R "$BUILT" "$APP"
xattr -cr "$APP" 2>/dev/null || true
codesign --force --deep --sign - "$APP" >/dev/null 2>&1 || true

step "Done. Opening Opt-Up."
open "$APP"
echo "Your data is kept in: $DATA"
echo "To update later: cd \"$SRC\" && git pull && bash install.sh"
