# HRM Deploy

Docker Compose stack for the HRM portal (API + PostgreSQL + Caddy reverse proxy).
Fits on an Oracle VM.Standard.E2.1.Micro (1 GB RAM + swap).

## Prerequisites

- Docker and Docker Compose on the **server**
- Docker on the **build machine** (your laptop)

## First deploy

```bash
# 1. Build images on your laptop (not on the server)
cd deploy/scripts
./build-images.sh ../../HRM_Frontend   # path to the frontend repo

# 2. Push images + deploy files to the server
./push-to-server.sh user@your-server-ip

# 3. SSH into the server
ssh user@your-server-ip
cd ~/hrm-deploy

# 4. Create .env from the example and fill in real values
cp .env.example .env
nano .env
# At minimum set: POSTGRES_PASSWORD, DATABASE_URL (match the password),
# BETTER_AUTH_SECRET, BETTER_AUTH_URL, FRONTEND_ORIGIN, REGISTRATION_SECRET,
# ACCRUAL_SECRET, CURRENCY_REFRESH_SECRET

# 5. Start everything
docker compose up -d

# 6. (Optional) Seed demo data
docker compose exec api npm run seed:prod
```

## Redeploy after code changes

```bash
# On your laptop
cd deploy/scripts
./build-images.sh ../../HRM_Frontend
./push-to-server.sh user@your-server-ip

# On the server
cd ~/hrm-deploy
docker compose up -d
```

Migrations run automatically on API container start (set `RUN_MIGRATIONS=false`
in .env to skip).

## Logs

```bash
docker compose logs -f          # all services
docker compose logs -f api      # API only
docker compose logs -f db       # PostgreSQL only
```

## Backup

```bash
cd ~/hrm-deploy
source .env                      # loads POSTGRES_USER / POSTGRES_DB
./scripts/backup-db.sh           # dumps to backups/hrm-YYYYMMDD-HHMMSS.sql.gz
```

Keeps the last 7 backups, deletes older ones. Add to crontab for daily backups:

```
0 2 * * * cd ~/hrm-deploy && source .env && ./scripts/backup-db.sh
```

## Switching to a domain + HTTPS

1. Point your domain's DNS A record to the server IP
2. In `.env`, change:
   ```
   SITE_ADDRESS=hrm.example.com
   BETTER_AUTH_URL=https://hrm.example.com
   FRONTEND_ORIGIN=https://hrm.example.com
   ```
3. `docker compose up -d` — Caddy auto-provisions a Let's Encrypt certificate

## Memory budget

| Service | Limit | Typical idle |
|---------|-------|-------------|
| db      | 256 MB | ~40 MB     |
| api     | 400 MB | ~80 MB     |
| web     | 64 MB  | ~10 MB     |
| **Total** | **720 MB** | **~130 MB** |
