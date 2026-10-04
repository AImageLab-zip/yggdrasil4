# Single entry point for development tasks. `make help` lists the targets.
SHELL := /bin/bash
COMPOSE := docker compose -f deploy/compose.dev.yml

.PHONY: help setup dev-up dev-down dev-api dev-web migrate worker seed gen lint typecheck test check fmt e2e

help: ## List targets
	@grep -E '^[a-z0-9-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-10s %s\n", $$1, $$2}'

setup: ## Install JS and Python dependencies
	pnpm install
	uv sync --all-packages

dev-up: ## Start Postgres, Garage and Mailpit, configure Garage and the bucket, migrate
	$(COMPOSE) up -d --wait
	deploy/garage/init.sh
	uv run ygg-admin storage-bootstrap
	uv run ygg-admin migrate

dev-down: ## Stop the dev services (data volumes are kept)
	$(COMPOSE) down

dev-api: ## Run the API with auto-reload on 127.0.0.1:8000
	uv run uvicorn ygg_api.app:create_app --factory --reload --host 127.0.0.1 --port 8000

migrate: ## Upgrade the database to the latest migration
	uv run ygg-admin migrate

worker: ## Run the background-job worker
	uv run ygg-worker

seed: ## Create the encrypted demo project with synthetic data (after dev-up; idempotent)
	node scripts/seed.ts

dev-web: ## Run the web app on 127.0.0.1:5173 (proxies /v1 to the API)
	pnpm --filter @yggdrasil/web dev

gen: ## Regenerate code, YGG1 test vectors, de-identification rules, the OpenAPI client types and the en catalog (output is committed)
	pnpm --filter @yggdrasil/specs gen
	pnpm --filter @yggdrasil/crypto gen
	pnpm --filter @yggdrasil/deid gen
	pnpm --filter @yggdrasil/api gen
	pnpm --filter @yggdrasil/web messages

lint: ## Lint and check formatting (JS/TS/JSON and Python)
	pnpm lint
	uv run ruff check
	uv run ruff format --check

typecheck: ## Type-check TypeScript and Python
	pnpm typecheck
	uv run mypy

test: ## Run all test suites (Python tests need `make dev-up`)
	pnpm test
	uv run pytest

check: lint typecheck test ## Everything a PR must pass

e2e: ## Run the Playwright suite (needs `make dev-up`; starts its own API, worker and web server)
	pnpm --filter @yggdrasil/web e2e

fmt: ## Apply formatters and safe lint fixes
	pnpm fmt
	uv run ruff check --fix
	uv run ruff format
