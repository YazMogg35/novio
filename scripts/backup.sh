#!/usr/bin/env bash
# Sauvegarde Novio : base PostgreSQL (pg_dump -Fc) + volume des fichiers.
#   scripts/backup.sh [dossier]          (défaut : ./backups)
# Variables : BACKUP_KEEP=14 (nombre de sauvegardes conservées, 0 = toutes)
# Compose : respecte COMPOSE_PROJECT_NAME / COMPOSE_FILE / COMPOSE_ENV_FILES
#   (image unique : COMPOSE_FILE=docker-compose.prod.yml scripts/backup.sh).
set -euo pipefail
cd "$(dirname "$0")/.."

# Service qui monte le volume des fichiers : « novio » (image unique) ou « api ».
APP=api
docker compose config --services | grep -qx novio && APP=novio

DEST="${1:-./backups}"
KEEP="${BACKUP_KEEP:-14}"
STAMP="$(date +%Y%m%d-%H%M%S)"
OUT="${DEST%/}/novio-${STAMP}"
mkdir -p "$OUT"
chmod 700 "$OUT"

echo "→ Sauvegarde de la base…"
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' >"$OUT/database.dump"

echo "→ Sauvegarde des fichiers…"
if docker compose exec -T "$APP" sh -c 'test -d /data/files'; then
  docker compose exec -T "$APP" tar -C /data/files -czf - . >"$OUT/files.tar.gz"
else
  echo "  (stockage S3 : sauvegardez votre bucket séparément)"
fi

cat >"$OUT/README.txt" <<TXT
Sauvegarde Novio du ${STAMP}
Restauration : scripts/restore.sh ${OUT}
Important : conservez aussi votre fichier .env (en particulier MASTER_KEY),
sans lequel les secrets chiffrés (2FA, clés IA) ne peuvent pas être relus.
TXT

if [[ "$KEEP" -gt 0 ]]; then
  ls -1d "${DEST%/}"/novio-* 2>/dev/null | sort | head -n -"$KEEP" | xargs -r rm -rf
fi

du -sh "$OUT" | awk '{print "✓ Sauvegarde terminée : " $2 " (" $1 ")"}'
