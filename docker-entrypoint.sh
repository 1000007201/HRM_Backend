#!/bin/sh
set -e

if [ -z "$DATABASE_URL" ]; then
  echo "FATAL: DATABASE_URL is not set. Check your .env or docker-compose environment."
  exit 1
fi

# Log the target (mask credentials)
DB_HOST=$(echo "$DATABASE_URL" | sed -n 's|.*@\([^:/]*\).*|\1|p')
DB_NAME=$(echo "$DATABASE_URL" | sed -n 's|.*/\([^?]*\).*|\1|p')
echo "Database target: host=$DB_HOST database=$DB_NAME"

if [ "$RUN_MIGRATIONS" != "false" ]; then
  echo "Running database migrations..."
  npx prisma migrate deploy
fi

exec node dist/index.js
