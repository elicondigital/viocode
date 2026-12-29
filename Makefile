.PHONY: up down logs migrate dev runner test typecheck build bundle-runner prod-up prod-down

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

runner:
	npm run runner -- $(ARGS)

test:
	npm test

typecheck:
	npm run typecheck

build:
	npm run build

bundle-runner:
	node scripts/bundle-runner.mjs

prod-up:
	docker compose -f docker-compose.prod.yml --env-file .env.production up --build -d

prod-down:
	docker compose -f docker-compose.prod.yml --env-file .env.production down
