#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
COMPOSE=(docker compose -f "$ROOT/docker-compose.prod.yml" --env-file "$ROOT/.env.production")

"$ROOT/scripts/prod-backup.sh"
git -C "$ROOT" pull --ff-only
"${COMPOSE[@]}" up --build -d
echo "Upgrade finished. Schema migrations run automatically when the server starts."
