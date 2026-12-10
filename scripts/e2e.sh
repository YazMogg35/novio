#!/usr/bin/env bash
# Runs the Playwright suite against a throw-away Docker stack (separate project + volumes).
set -euo pipefail
cd "$(dirname "$0")/.."

PROJECT=novio-e2e
PORT="${E2E_PORT:-3099}"
MAILPIT_PORT="${E2E_MAILPIT_PORT:-3025}"
ENV_FILE="$(mktemp)"
# E2E_IMAGE=one tests the production stack (single image, docker-compose.prod.yml).
# E2E_KEEP=1 keeps the stack running after the tests (debugging); remove it with:
#   docker compose -p novio-e2e down -v
cleanup() {
  if [[ "${E2E_KEEP:-}" == "1" ]]; then echo "Stack conservée (projet $PROJECT)"; else compose down -v --remove-orphans >/dev/null 2>&1 || true; fi
  rm -f "$ENV_FILE"
  [[ -n "${BACKUP_TMP:-}" ]] && docker run --rm -v "$BACKUP_TMP:/b" alpine sh -c 'rm -rf /b/*' >/dev/null 2>&1; rm -rf "${BACKUP_TMP:-/nonexistent}"
}
trap cleanup EXIT

cat >"$ENV_FILE" <<ENV
# localhost (not 127.0.0.1): WebAuthn requires a domain name as relying party id.
PUBLIC_URL=http://localhost:${PORT}
APP_PORT=${PORT}
APP_BIND=127.0.0.1
POSTGRES_PASSWORD=$(openssl rand -hex 16)
JWT_SECRET=$(openssl rand -hex 32)
MASTER_KEY=$(openssl rand -base64 32)
RATE_LIMIT_AUTH_PER_MINUTE=100
RATE_LIMIT_GLOBAL_PER_MINUTE=10000
SMTP_HOST=mailpit
SMTP_PORT=1025
SMTP_FROM=Novio <novio@example.com>
MAILPIT_PORT=${MAILPIT_PORT}
BACKUP_TIME=off
# Stand-in draw.io editor (e2e/mock-drawio), another origin than the app.
DRAWIO_URL=http://localhost:${DRAWIO_MOCK_PORT:-3097}
ENV

if [[ "${E2E_IMAGE:-}" == "one" ]]; then
  # Production stack: one "novio" image (docker/novio.Dockerfile) + PostgreSQL + Redis.
  # Backups of the throw-away stack: never the real ./backups directory.
  BACKUP_TMP="$(mktemp -d)"
  printf 'NOVIO_REGISTRY=novio-e2e\nNOVIO_VERSION=local\nBACKUP_DIR=%s\n' "$BACKUP_TMP" >>"$ENV_FILE"
  compose() { docker compose -p "$PROJECT" --env-file "$ENV_FILE" -f docker-compose.prod.yml -f e2e/docker-compose.e2e-one.yml "$@"; }
  build() { docker build -q -f docker/novio.Dockerfile -t novio-e2e/novio:local . >/dev/null; }
else
  compose() { docker compose -p "$PROJECT" --env-file "$ENV_FILE" -f docker-compose.yml -f e2e/docker-compose.e2e.yml "$@"; }
  build() { compose build; }
fi

if [[ "${E2E_SKIP_BUILD:-}" != "1" ]]; then build; fi
# Editor and whiteboard embedded in the mobile app (10-mobile-embed / 22-whiteboard specs).
if [[ "${E2E_SKIP_BUILD:-}" != "1" || ! -f apps/web/dist-embed/embed.html || ! -f apps/web/dist-embed-whiteboard/embed-whiteboard.html ]]; then
  pnpm --filter @novio/web build:embed >/dev/null
fi
compose up -d --wait --wait-timeout 180

BASE_URL="http://localhost:${PORT}"
export E2E_MAILPIT_URL="http://127.0.0.1:${MAILPIT_PORT}"
if [[ "${E2E_LOCAL:-}" == "1" ]]; then
  # Browsers installed on the host (`pnpm --filter @novio/e2e exec playwright install --with-deps chromium`).
  E2E_BASE_URL="$BASE_URL" pnpm --filter @novio/e2e exec playwright test "$@"
else
  # Official Playwright image: no browser or system packages needed on the host.
  PW_VERSION="$(node -p "require('./e2e/node_modules/@playwright/test/package.json').version")"
  docker run --rm --network host --ipc host \
    -e CI="${CI:-}" -e E2E_BASE_URL="$BASE_URL" -e E2E_MAILPIT_URL \
    -v "$PWD:/work" -w /work/e2e \
    "mcr.microsoft.com/playwright:v${PW_VERSION}-noble" \
    node node_modules/@playwright/test/cli.js test "$@"
fi
