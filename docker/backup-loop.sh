#!/usr/bin/env bash
# Scheduled backups (service "backup" of docker-compose.yml): every day at BACKUP_TIME, dumps the
# database and archives the files volume into /backups/novio-<date>/ (same layout as
# scripts/backup.sh, restorable with scripts/restore.sh). Keeps the last BACKUP_KEEP backups.
set -uo pipefail

TIME="${BACKUP_TIME:-03:15}"
KEEP="${BACKUP_KEEP:-14}"
DEST=/backups
HEALTH=/tmp/healthy

log() { echo "[backup] $(date -Iseconds) $*"; }

run_backup() {
  local stamp out tmp
  stamp="$(date +%Y%m%d-%H%M%S)"
  out="$DEST/novio-$stamp"
  tmp="$out.partial"
  mkdir -p "$tmp" && chmod 700 "$tmp" || return 1
  log "début → $out"
  pg_dump -Fc >"$tmp/database.dump" || { rm -rf "$tmp"; return 1; }
  if [[ -d /data/files ]]; then
    tar -C /data/files -czf "$tmp/files.tar.gz" . || { rm -rf "$tmp"; return 1; }
  fi
  printf 'Sauvegarde automatique Novio du %s\nRestauration : scripts/restore.sh <ce dossier>\nPensez à conserver aussi le fichier .env (MASTER_KEY).\n' "$stamp" >"$tmp/README.txt"
  mv "$tmp" "$out"
  if [[ "$KEEP" -gt 0 ]]; then
    ls -1d "$DEST"/novio-* 2>/dev/null | grep -v '\.partial$' | sort | head -n -"$KEEP" | xargs -r rm -rf
  fi
  log "terminée ($(du -sh "$out" | cut -f1))"
}

attempt() {
  if run_backup; then touch "$HEALTH"; else rm -f "$HEALTH"; log "ÉCHEC de la sauvegarde"; fi
}

touch "$HEALTH"
if [[ "$TIME" == "off" ]]; then
  log "sauvegardes automatiques désactivées (BACKUP_TIME=off)"
  exec sleep infinity
fi
if ! date -d "today $TIME" >/dev/null 2>&1; then
  log "BACKUP_TIME invalide : '$TIME' (format HH:MM)"; rm -f "$HEALTH"; exec sleep infinity
fi
[[ "${BACKUP_ON_START:-false}" == "true" ]] && attempt

while true; do
  now=$(date +%s)
  next=$(date -d "today $TIME" +%s)
  (( next <= now )) && next=$(date -d "tomorrow $TIME" +%s)
  log "prochaine sauvegarde : $(date -d "@$next" '+%Y-%m-%d %H:%M %Z')"
  sleep $(( next - now ))
  attempt
done
