#!/usr/bin/env bash
# Zeitify deployment helper (Docker Compose).
#
#   ./deploy.sh            build the current source and deploy it (backs up the database first)
#   ./deploy.sh backup     back up the database now
#   ./deploy.sh rollback   restore the newest backup and the previously deployed image
#   ./deploy.sh status     show the container and check that the app answers
#   ./deploy.sh logs       follow the app logs
#   ./deploy.sh diagnose   find out why the app is not reachable
set -euo pipefail
cd "$(dirname "$0")"

if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a
fi

VOLUME=zeitify-data
IMAGE=zeitify
PORT=${ZEITIFY_PORT:-8080}
BACKUP_DIR=${BACKUP_DIR:-./backups}
KEEP_BACKUPS=${KEEP_BACKUPS:-10}
HELPER_IMAGE=busybox:1.36

log() { printf '\033[1m==> %s\033[0m\n' "$*"; }
die() { printf '\033[31merror:\033[0m %s\n' "$*" >&2; exit 1; }

require() {
  command -v docker >/dev/null || die "docker is not installed"
  docker compose version >/dev/null 2>&1 || die "the docker compose plugin (v2) is required"
  command -v curl >/dev/null || die "curl is required for the health check"
}

# Without the buildx plugin, Compose falls back to the legacy builder, which doesn't set
# $BUILDPLATFORM, and the Dockerfile's "FROM --platform=$BUILDPLATFORM" fails.
require_buildx() {
  docker buildx version >/dev/null 2>&1 && return
  die "the docker buildx plugin is required to build the image (the legacy builder can't build it).
  Docker Desktop includes it. Otherwise install it:
    Debian/Ubuntu (Docker's apt repo): sudo apt-get install docker-buildx-plugin
    Fedora/RHEL (Docker's repo):       sudo dnf install docker-buildx-plugin
    Homebrew:                          brew install docker-buildx, then add
                                       \"cliPluginsExtraDirs\": [\"$(brew --prefix 2>/dev/null || echo /opt/homebrew)/lib/docker/cli-plugins\"]
                                       to ~/.docker/config.json
  Check with: docker buildx version"
}

# Host address the app is published on (ZEITIFY_BIND), as reachable from this machine.
health_host() {
  case "${ZEITIFY_BIND:-0.0.0.0}" in
    0.0.0.0 | "" | "::" | "[::]") echo 127.0.0.1 ;;
    *) echo "$ZEITIFY_BIND" ;;
  esac
}

# Waits until the app answers on the published port; on failure, finds out why.
wait_healthy() {
  local url="http://$(health_host):${PORT}/api/categories"
  log "Waiting for ${url}"
  local error=""
  for _ in $(seq 1 30); do
    if error=$(curl -fsS -o /dev/null --max-time 3 "$url" 2>&1); then
      log "Zeitify is up on port ${PORT}"
      return 0
    fi
    sleep 1
  done
  echo "Last error: ${error}"
  diagnose
  die "the app did not become healthy (see above). './deploy.sh rollback' restores the previous version"
}

# Tells apart "the app is broken" from "the host port doesn't reach the app".
diagnose() {
  log "Container status"
  docker compose ps zeitify || true
  log "Recent logs"
  docker compose logs --tail 30 zeitify || true

  local container
  container=$(docker compose ps -q zeitify 2>/dev/null || true)
  [ -n "$container" ] || { echo "The zeitify container is not running."; return; }

  log "Checking the app from inside Docker"
  if docker run --rm --network "container:${container}" "$HELPER_IMAGE" \
    wget -q -O /dev/null -T 3 http://127.0.0.1:8080/api/categories >/dev/null 2>&1; then
    echo "The app works inside its container, but port ${PORT} on this host does not reach it."
    echo "Something else is probably listening on that port (an SSH tunnel, kubectl port-forward, another server):"
    if command -v lsof >/dev/null; then
      lsof -nP -iTCP:"${PORT}" -sTCP:LISTEN || true
    elif command -v ss >/dev/null; then
      ss -ltnp "sport = :${PORT}" || true
    fi
    echo "Other containers publishing port ${PORT}:"
    docker ps --filter "publish=${PORT}" --format '  {{.Names}} ({{.Image}}) {{.Ports}}' | grep -v "$(docker compose ps --format '{{.Name}}' zeitify)" || echo "  none"
    echo "Stop the other listener, or set another ZEITIFY_PORT in .env and run ./deploy.sh again."
  else
    echo "The app does not answer inside its container either; see the logs above."
  fi
}

# The data volume is created outside Compose (also by older "docker run" setups), so Compose
# treats it as external; make sure it exists.
ensure_volume() {
  docker volume inspect "$VOLUME" >/dev/null 2>&1 || docker volume create "$VOLUME" >/dev/null
}

# Copies the data volume (database + WAL files) into $BACKUP_DIR/zeitify-<timestamp>/.
# Run it while the container is stopped so the copy is consistent.
backup() {
  if ! docker volume inspect "$VOLUME" >/dev/null 2>&1; then
    log "No data volume yet, nothing to back up"
    return 0
  fi
  mkdir -p "$BACKUP_DIR"
  local name dir
  name="zeitify-$(date +%Y%m%d-%H%M%S)"
  dir="$(cd "$BACKUP_DIR" && pwd)/$name"
  mkdir -p "$dir"
  docker run --rm -v "$VOLUME:/data:ro" -v "$dir:/backup" "$HELPER_IMAGE" \
    sh -c "cp -a /data/. /backup/ && chown -R $(id -u):$(id -g) /backup"
  log "Backup written to $BACKUP_DIR/$name"

  # Keep only the newest $KEEP_BACKUPS backups.
  local i=0
  while IFS= read -r old; do
    i=$((i + 1))
    if [ "$i" -gt "$KEEP_BACKUPS" ]; then
      rm -rf "$old"
      log "Removed old backup $old"
    fi
  done < <(ls -1dt "$BACKUP_DIR"/zeitify-* 2>/dev/null)
}

deploy() {
  require
  require_buildx
  # Remember the running version for rollback, then build the new one while the old one keeps serving.
  if docker image inspect "$IMAGE:latest" >/dev/null 2>&1; then
    docker tag "$IMAGE:latest" "$IMAGE:previous"
  fi
  log "Building the new image (runs the backend tests)"
  docker compose build --pull

  log "Stopping the running version"
  docker compose stop zeitify
  backup

  log "Starting the new version (database migrations run on start)"
  ensure_volume
  docker compose up -d --no-build zeitify
  wait_healthy
  docker image prune -f >/dev/null
}

rollback() {
  require
  docker image inspect "$IMAGE:previous" >/dev/null 2>&1 || die "no previous image ($IMAGE:previous) to roll back to"
  local latest
  latest=$(ls -1dt "$BACKUP_DIR"/zeitify-* 2>/dev/null | head -n 1 || true)
  [ -n "$latest" ] || die "no backup found in $BACKUP_DIR"

  echo "This restores the database from $latest and starts the previously deployed image."
  echo "Changes made since that backup (the last deploy) are lost."
  read -r -p "Continue? [y/N] " answer
  [ "$answer" = "y" ] || [ "$answer" = "Y" ] || die "aborted"

  docker compose stop zeitify
  # Keep the current state too, in case the rollback itself needs undoing.
  backup
  docker run --rm -v "$VOLUME:/data" -v "$(cd "$latest" && pwd):/backup:ro" "$HELPER_IMAGE" \
    sh -c 'rm -f /data/zeitify.db /data/zeitify.db-wal /data/zeitify.db-shm && cp -a /backup/. /data/ && chown -R 65532:65532 /data'
  docker tag "$IMAGE:previous" "$IMAGE:latest"
  ensure_volume
  docker compose up -d --no-build zeitify
  wait_healthy
}

case "${1:-deploy}" in
  deploy) deploy ;;
  backup)
    require
    # Stop briefly so the copy is consistent, then start again if it was running.
    running=$(docker compose ps -q zeitify 2>/dev/null || true)
    [ -n "$running" ] && docker compose stop zeitify
    backup
    if [ -n "$running" ]; then docker compose start zeitify && wait_healthy; fi
    ;;
  rollback) rollback ;;
  status)
    require
    docker compose ps
    wait_healthy
    ;;
  diagnose)
    require
    diagnose
    ;;
  logs) docker compose logs -f zeitify ;;
  *) die "unknown command '$1' (use: deploy, backup, rollback, status, logs, diagnose)" ;;
esac
