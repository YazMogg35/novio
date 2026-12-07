#!/usr/bin/env bash
# Restauration Novio depuis un dossier créé par scripts/backup.sh.
#   scripts/restore.sh backups/novio-20260101-030000 [-y]
# ATTENTION : remplace le contenu actuel de la base et des fichiers.
set -euo pipefail
cd "$(dirname "$0")/.."

SRC="${1:?Usage : scripts/restore.sh <dossier de sauvegarde> [-y]}"
[[ -f "$SRC/database.dump" ]] || { echo "database.dump introuvable dans $SRC" >&2; exit 1; }

if [[ "${2:-}" != "-y" ]]; then
  read -r -p "Remplacer les données actuelles par la sauvegarde $SRC ? [o/N] " answer
  [[ "$answer" =~ ^[oOyY]$ ]] || { echo "Annulé."; exit 1; }
fi

# Image unique (docker-compose.prod.yml) : un service « novio » ; sinon web, api, collab, worker.
if docker compose config --services | grep -qx novio; then
  APP=novio APP_SERVICES=(novio)
else
  APP=api APP_SERVICES=(web api collab worker)
fi

echo "→ Arrêt des services applicatifs…"
docker compose stop "${APP_SERVICES[@]}"
docker compose up -d --wait postgres redis

echo "→ Restauration de la base…"
docker compose exec -T postgres sh -c \
  'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists --no-owner --single-transaction' \
  <"$SRC/database.dump"

if [[ -f "$SRC/files.tar.gz" ]]; then
  echo "→ Restauration des fichiers…"
  docker compose run --rm --no-deps -T --user node --entrypoint sh "$APP" \
    -c 'find /data/files -mindepth 1 -delete && tar -C /data/files -xzf -' <"$SRC/files.tar.gz"
fi

echo "→ Vidage du cache Redis (sessions révoquées, compteurs)…"
docker compose exec -T redis redis-cli FLUSHALL >/dev/null

echo "→ Redémarrage…"
docker compose up -d --wait
echo "✓ Restauration terminée."
