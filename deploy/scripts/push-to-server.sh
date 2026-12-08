#!/usr/bin/env bash
set -euo pipefail

if [ $# -lt 1 ]; then
  echo "Usage: $0 user@host"
  exit 1
fi

TARGET="$1"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
DEPLOY_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

echo "==> Transferring images to $TARGET (this may take a while)..."
docker save hrm-api:latest hrm-web:latest | gzip | ssh "$TARGET" 'gunzip | docker load'

echo "==> Syncing deploy files to ~/hrm-deploy..."
rsync -av --exclude='.env' "$DEPLOY_DIR/" "$TARGET:~/hrm-deploy/"

echo "==> Done. SSH into $TARGET and run:"
echo "    cd ~/hrm-deploy"
echo "    # First time: cp .env.example .env && nano .env"
echo "    docker compose up -d"
