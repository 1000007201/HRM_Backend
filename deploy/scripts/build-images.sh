#!/usr/bin/env bash
set -euo pipefail

FRONTEND_DIR="${1:-../HRM_Frontend}"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
BACKEND_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"

echo "==> Building hrm-api from $BACKEND_DIR"
docker build --platform linux/amd64 -t hrm-api:latest "$BACKEND_DIR"

if [ ! -d "$FRONTEND_DIR" ]; then
  echo "Frontend directory not found at $FRONTEND_DIR — skipping hrm-web build."
  echo "Usage: $0 [path/to/HRM_Frontend]"
  exit 0
fi

FRONTEND_DIR="$(cd "$FRONTEND_DIR" && pwd)"
echo "==> Building hrm-web from $FRONTEND_DIR"

# The frontend repo may not have its own Dockerfile, so build inline:
# install + build, then serve with Caddy.
docker build --platform linux/amd64 -t hrm-web:latest -f - "$FRONTEND_DIR" <<'DOCKERFILE'
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM caddy:2-alpine
COPY --from=build /app/dist /srv
DOCKERFILE

echo "==> Done. Images:"
docker images --format '{{.Repository}}:{{.Tag}}\t{{.Size}}' | grep -E '^hrm-(api|web):'
