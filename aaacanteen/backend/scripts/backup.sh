#!/usr/bin/env bash
# Compressed PostgreSQL backup. Usage: DATABASE_URL=... BACKUP_DIR=/backups bash scripts/backup.sh
set -euo pipefail
: "${DATABASE_URL:?set DATABASE_URL}"
OUT="${BACKUP_DIR:-./backups}"; mkdir -p "$OUT"
FILE="$OUT/aaacanteen-$(date +%Y%m%d-%H%M%S).sql.gz"
pg_dump "$DATABASE_URL" --no-owner --no-privileges | gzip > "$FILE"
echo "Wrote $FILE"
