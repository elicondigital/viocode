#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
COMPOSE=(docker compose -f "$ROOT/docker-compose.prod.yml" --env-file "$ROOT/.env.production")
SRC="${1:?usage: scripts/prod-restore.sh /path/to/backup-dir}"

"${COMPOSE[@]}" stop viocode
"${COMPOSE[@]}" exec -T postgres pg_restore -U viocode -d viocode --clean --if-exists < "$SRC/postgres.dump"
docker run --rm -v viocode-hosted-qdrant:/to -v "$SRC":/from alpine:3.20 sh -c "rm -rf /to/* /to/.[!.]*; tar -C /to -xzf /from/qdrant.tgz"
docker run --rm -v viocode-hosted-data:/to -v "$SRC":/from alpine:3.20 sh -c "rm -rf /to/* /to/.[!.]*; tar -C /to -xzf /from/data.tgz"
"${COMPOSE[@]}" start viocode

echo "Restore completed from $SRC"
