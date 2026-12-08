#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
DEPLOY_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
BACKUP_DIR="${DEPLOY_DIR}/backups"

mkdir -p "$BACKUP_DIR"

TIMESTAMP="$(date +%Y%m%d-%H%M%S)"
BACKUP_FILE="${BACKUP_DIR}/hrm-${TIMESTAMP}.sql.gz"

echo "==> Dumping database..."
docker compose -f "$DEPLOY_DIR/docker-compose.yml" exec -T db \
  pg_dump -U "${POSTGRES_USER:-hrm}" "${POSTGRES_DB:-hrm}" | gzip > "$BACKUP_FILE"

echo "==> Saved to $BACKUP_FILE"

# Keep only the 7 most recent backups
cd "$BACKUP_DIR"
ls -t hrm-*.sql.gz 2>/dev/null | tail -n +8 | xargs -r rm --
echo "==> Pruned old backups (keeping last 7)"
