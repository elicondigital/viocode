.PHONY: up down logs migrate dev runner test typecheck build bundle-runner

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
