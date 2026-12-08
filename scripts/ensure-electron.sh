#!/usr/bin/env bash
# Puts Electron's binary in place when npm skipped its install script
# (npm 11 install-scripts policy) or its unzip step failed.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f node_modules/electron/path.txt ] && exit 0
node node_modules/electron/install.js || true
[ -f node_modules/electron/path.txt ] && exit 0
ver=$(node -p "require('./node_modules/electron/package.json').version")
zip=$(find "${XDG_CACHE_HOME:-$HOME/.cache}/electron" -name "electron-v${ver}-linux-x64.zip" 2>/dev/null | head -1)
[ -n "$zip" ] || { echo "no cached electron-v${ver} zip; run: node node_modules/electron/install.js"; exit 1; }
rm -rf node_modules/electron/dist
mkdir -p node_modules/electron/dist
unzip -q -o "$zip" -d node_modules/electron/dist
printf electron > node_modules/electron/path.txt
echo "electron ${ver} unpacked"
