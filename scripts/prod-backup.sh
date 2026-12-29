#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
COMPOSE=(docker compose -f "$ROOT/docker-compose.prod.yml" --env-file "$ROOT/.env.production")
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
DEST="${1:-$ROOT/backups/$STAMP}"

mkdir -p "$DEST"

"${COMPOSE[@]}" exec -T postgres pg_dump -U viocode -d viocode --format=custom > "$DEST/postgres.dump"
docker run --rm -v viocode-hosted-qdrant:/from -v "$DEST":/to alpine:3.20 tar -C /from -czf /to/qdrant.tgz .
docker run --rm -v viocode-hosted-data:/from -v "$DEST":/to alpine:3.20 tar -C /from -czf /to/data.tgz .

echo "Backup written to $DEST"
