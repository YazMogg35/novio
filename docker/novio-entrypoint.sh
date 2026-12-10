#!/usr/bin/env bash
# Starts the processes of the Novio image and watches them: database migrations first, then
# api, collab, worker, Caddy and the backup loop. Each log line is prefixed with its process.
# When one process stops, the others are stopped too and Docker restarts the container.
set -euo pipefail

# Volumes mounted from the host may belong to root: the processes run as "node".
chown node:node /data/files /backups 2>/dev/null || true

# The backups reach PostgreSQL with the same settings as the server (DATABASE_URL).
if [[ -z "${PGHOST:-}" && -n "${DATABASE_URL:-}" ]]; then
  eval "$(node -e '
    const u = new URL(process.env.DATABASE_URL);
    const q = (s) => "\x27" + decodeURIComponent(s).replace(/\x27/g, "\x27\\\x27\x27") + "\x27";
    console.log(`export PGHOST=${q(u.hostname)} PGPORT=${q(u.port || "5432")} PGUSER=${q(u.username)} PGPASSWORD=${q(u.password)} PGDATABASE=${q(u.pathname.slice(1))}`);
  ')"
fi

# The page may frame the draw.io editor, nothing else: its origin for Caddy's CSP. Same rule as
# the server (config.ts): online diagrams.net when DRAWIO_URL is empty, nothing with "off".
if [[ -z "${DRAWIO_ORIGIN:-}" ]]; then
  case "${DRAWIO_URL:-}" in
    '') DRAWIO_ORIGIN=https://embed.diagrams.net ;;
    off | OFF | false | no | 0 | none) DRAWIO_ORIGIN="'none'" ;;
    *) DRAWIO_ORIGIN="$(node -e 'console.log(new URL(process.env.DRAWIO_URL).origin)')" ;;
  esac
  export DRAWIO_ORIGIN
fi

as_node() { setpriv --reuid=node --regid=node --init-groups "$@"; }

echo "[novio] version ${NOVIO_VERSION:-dev} : migrations…"
as_node node --enable-source-maps dist/main.js migrate

pids=()
# start <prefix> <command…> (empty prefix: the process already prefixes its lines).
start() {
  local name=$1
  shift
  if [[ -n "$name" ]]; then
    as_node "$@" > >(sed -u "s/^/[$name] /") 2>&1 &
  else
    as_node "$@" &
  fi
  pids+=($!)
}
start api node --enable-source-maps dist/main.js api
start collab node --enable-source-maps dist/main.js collab
start worker node --enable-source-maps dist/main.js worker
start '' bash /usr/local/bin/backup-loop.sh

# The web server opens once the api answers (no "connection refused" at startup).
for _ in $(seq 120); do
  (exec 3<>/dev/tcp/127.0.0.1/3000) 2>/dev/null && break
  sleep 0.5
done
start web caddy run --config /etc/caddy/Caddyfile --adapter caddyfile

stop() {
  trap - TERM INT
  kill -TERM "${pids[@]}" 2>/dev/null || true
  wait || true
}
trap 'stop; exit 0' TERM INT

# First process to stop: stop the others and exit with an error (restart: unless-stopped).
set +e
wait -n "${pids[@]}"
status=$?
echo "[novio] un processus s'est arrêté (code $status) : arrêt du conteneur"
stop
exit $(( status == 0 ? 1 : status ))
