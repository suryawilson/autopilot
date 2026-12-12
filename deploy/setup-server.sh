#!/usr/bin/env bash
# One-time setup of a fresh Ubuntu VM (Oracle Cloud Always Free, ARM or x86) for Autopilot.
# Run from the repo folder on the server:   bash deploy/setup-server.sh
set -euo pipefail
cd "$(dirname "$0")/.."

echo "== Docker"
if ! command -v docker >/dev/null; then
  sudo apt-get update -y
  sudo apt-get install -y ca-certificates curl
  sudo install -m 0755 -d /etc/apt/keyrings
  sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
    | sudo tee /etc/apt/sources.list.d/docker.list >/dev/null
  sudo apt-get update -y
  sudo apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  sudo usermod -aG docker "$USER"
fi

echo "== Firewall: open 80 and 443 (Oracle's Ubuntu images block them in iptables by default)"
for p in 80 443; do
  sudo iptables -C INPUT -p tcp --dport "$p" -m state --state NEW -j ACCEPT 2>/dev/null \
    || sudo iptables -I INPUT 5 -p tcp --dport "$p" -m state --state NEW -j ACCEPT
done
sudo apt-get install -y iptables-persistent >/dev/null 2>&1 || true
sudo netfilter-persistent save >/dev/null 2>&1 || true

echo "== Folders"
mkdir -p data/home secrets workspace/docs workspace/skills backups
touch secrets/connectors.env && chmod 600 secrets/connectors.env
chmod 700 secrets

echo "== .env"
if [ ! -f .env ]; then
  cp deploy/env.example .env
  IP=$(curl -fsS https://api.ipify.org || true)
  sed -i "s|^SITE_ADDRESS=.*|SITE_ADDRESS=${IP//./-}.sslip.io|" .env
  sed -i "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(openssl rand -hex 24)|" .env
  sed -i "s|^ADMIN_SETUP_CODE=.*|ADMIN_SETUP_CODE=$(openssl rand -hex 4)|" .env
  echo "APP_UID=$(id -u)" >> .env; echo "APP_GID=$(id -g)" >> .env
  chmod 600 .env
  echo "Created .env with SITE_ADDRESS=${IP//./-}.sslip.io and random passwords."
fi

echo
echo "Next:"
echo "  1. Put your Claude token in .env:   nano .env   (CLAUDE_CODE_OAUTH_TOKEN=..., from 'claude setup-token' on your Mac)"
echo "  2. Log out and back in once (so 'docker' works without sudo), then:   docker compose up -d --build"
echo "  3. Open https://$(grep ^SITE_ADDRESS= .env | cut -d= -f2) and create the admin with the setup code:"
echo "     $(grep ^ADMIN_SETUP_CODE= .env | cut -d= -f2)"
