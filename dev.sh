#!/bin/sh
# Start Feedacky with auto-restart on file changes: ./dev.sh
set -e
cd "$(dirname "$0")"
[ -d node_modules ] || npm install
PORT="${PORT:-9013}" exec npm run dev
