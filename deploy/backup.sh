#!/usr/bin/env bash
# Backs up the database and Autopilot's own files into ./backups, keeping 14 days.
# Daily at 03:15 (crontab -e):   15 3 * * * cd /home/ubuntu/autopilot && bash deploy/backup.sh >> backups/backup.log 2>&1
# Restore the database:          gunzip -c backups/db-YYYY-MM-DD.sql.gz | docker compose exec -T db psql -U autopilot -d autopilot
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p backups
D=$(date +%F)
docker compose exec -T db pg_dump -U autopilot -d autopilot --clean --if-exists | gzip > "backups/db-$D.sql.gz"
# Settings, knowledge base, skills, usage logs and connector secrets (keep this folder private).
tar czf "backups/files-$D.tar.gz" config workspace/docs workspace/skills data/*.json secrets .env 2>/dev/null || true
chmod 600 backups/*-"$D".*
find backups -name '*.gz' -mtime +14 -delete
echo "$(date -Is) backup ok: $(du -sh backups | cut -f1) in backups/"
# Off-server copy (recommended): copy backups/ to your Mac now and then:
#   scp -r ubuntu@<server-ip>:autopilot/backups ~/autopilot-backups
