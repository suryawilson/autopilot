#!/bin/bash
# Starts the Autopilot prototype on http://localhost:4747 (used by the IntelliJ run configuration).
export PATH="$HOME/.local/node/bin:$HOME/.local/bin:$PATH"
cd "$(dirname "$0")"
[ -d node_modules ] || npm install
exec npm start
