.PHONY: up down logs migrate dev desktop test typecheck build

up:
	docker compose up --build -d

down:
	docker compose down

logs:
	docker compose logs -f

migrate:
	npm run build -w @viocode/core
	npm run build -w @viocode/db
	npx tsx scripts/migrate.ts

dev:
	npm run dev

desktop:
	npm run desktop

test:
	npm test

typecheck:
	npm run typecheck

build:
	npm run build
