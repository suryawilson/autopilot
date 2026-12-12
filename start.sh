#!/bin/bash
# Starts Autopilot on http://localhost:4747 (also used by the IntelliJ run configuration).
# With TEAM_LINK=1 in .env it also opens a free Cloudflare HTTPS link for your team and writes it to data/public-url.
# The Mac is kept awake (no idle sleep) for as long as Autopilot runs.
export PATH="$HOME/.local/node/bin:$HOME/.local/bin:/Applications/Postgres.app/Contents/Versions/latest/bin:$PATH"
cd "$(dirname "$0")"
[ -d node_modules ] || npm install
mkdir -p data
TEAM_LINK=$(grep -E '^TEAM_LINK=' .env 2>/dev/null | cut -d= -f2)
rm -f data/public-url
if [ "$TEAM_LINK" = "1" ] && command -v cloudflared >/dev/null; then
  cloudflared tunnel --no-autoupdate --url http://127.0.0.1:${PORT:-4747} > data/tunnel.log 2>&1 &
  TUNNEL_PID=$!
  trap 'kill $TUNNEL_PID 2>/dev/null' EXIT
  for i in $(seq 1 30); do
    URL=$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' data/tunnel.log | head -1)
    [ -n "$URL" ] && break; sleep 1
  done
  if [ -n "$URL" ]; then echo "$URL" > data/public-url; echo; echo "Team link: $URL"; echo;
  else echo "Couldn't open the team link (see data/tunnel.log). Autopilot still runs on this Mac."; fi
fi
export TRUST_PROXY=${TRUST_PROXY:-1}
caffeinate -is npm start
