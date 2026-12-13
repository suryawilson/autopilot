#!/bin/bash
# Starts Autopilot (Codex / OpenAI edition) on http://localhost:4848 (also used by the IntelliJ run configuration).
# With TEAM_LINK=1 in .env it also opens a free Cloudflare HTTPS link for your team and writes it to data/public-url.
# To close the team link: kill $(cat data/tunnel.pid)
# The Mac is kept awake (no idle sleep) for as long as Autopilot runs.
export PATH="$HOME/.local/node/bin:$HOME/.local/bin:/Applications/Postgres.app/Contents/Versions/latest/bin:$PATH"
cd "$(dirname "$0")"
[ -d node_modules ] || npm install
mkdir -p data
TEAM_LINK=$(grep -E '^TEAM_LINK=' .env 2>/dev/null | cut -d= -f2)
# The tunnel keeps running across Autopilot restarts, so the team link stays the same until the Mac restarts.
TPID=$(cat data/tunnel.pid 2>/dev/null)
if [ "$TEAM_LINK" = "1" ] && command -v cloudflared >/dev/null; then
  # Reuse the running tunnel only if its link still answers (Cloudflare can drop free links).
  if [ -n "$TPID" ] && kill -0 "$TPID" 2>/dev/null && [ -s data/public-url ] && curl -s -m 10 -o /dev/null "$(cat data/public-url)/api/auth/state"; then
    echo; echo "Team link: $(cat data/public-url)"; echo
  else
    [ -n "$TPID" ] && kill "$TPID" 2>/dev/null && sleep 1
    rm -f data/public-url data/tunnel.log
    nohup cloudflared tunnel --no-autoupdate --url http://127.0.0.1:${PORT:-4848} > data/tunnel.log 2>&1 &
    echo $! > data/tunnel.pid
    for i in $(seq 1 30); do
      URL=$(grep -aoE 'https://[a-z0-9-]+\.trycloudflare\.com' data/tunnel.log | head -1)
      [ -n "$URL" ] && break; sleep 1
    done
    if [ -n "$URL" ]; then echo "$URL" > data/public-url; echo; echo "Team link: $URL"; echo;
    else echo "Couldn't open the team link (see data/tunnel.log). Autopilot still runs on this Mac."; fi
  fi
fi
export TRUST_PROXY=${TRUST_PROXY:-1}
caffeinate -is npm start
