# WP-00 · Bootstrap and plan

- **Status:** done
- **Phase:** 0 — Foundations
- **Depends on:** —
- **Spec:** §15, §16 (governance), §18

## Goal

Create the private repository, a running monorepo skeleton with dev services and CI, and the plan that lets context-clean sessions build the rest.

## Scope

- Git repository (`main`) with a repo-local identity; the specification moved to `docs/spec/`.
- Root tooling:
  - pnpm workspace with a version catalog, TypeScript 7 base config, Biome;
  - virtual uv workspace with ruff, mypy and pytest config;
  - `Makefile`.
- `apps/api` (FastAPI factory + `GET /v1/health`) and `apps/web` (Vite + React placeholder), each with one test.
- `deploy/compose.dev.yml` (Postgres 17, Garage v2.4.1, Mailpit), `deploy/dev.env`, and an idempotent `deploy/garage/init.sh`.
- CI workflows `web`, `api` and `dco`.
- LICENSE (AGPL-3.0), README, CONTRIBUTING, SECURITY, CODE_OF_CONDUCT, GOVERNANCE.
- `CLAUDE.md`, `docs/architecture.md`, `docs/plan/*` and the `/wp` skill.

## Out of scope

Everything else; see the plan.

## Design notes

Bootstrap is the only work that lands directly on `main`. Every later WP uses a branch and a PR.

## Acceptance

- `make setup && make dev-up && make check` pass.
- `deploy/garage/init.sh` is idempotent.
- `GET /v1/health` answers under `make dev-api`, both directly and through the Vite proxy.
- The GitHub repository is private and CI is green.

## Handoff notes

- **Toolchain:**
  - pnpm 12.8.1, installed user-locally in `~/.local/bin` with `npm install -g --prefix ~/.local pnpm@12.8.1`. Node 26.7. The system corepack (0.24) is too old for current pnpm signatures.
  - uv 0.12 with Python 3.14.
- **Versions in use:**
  - JS: TypeScript 7.0.2 (native `tsc`), Vite 8.3, Vitest 5.0 (with `jsdom`), React 19.3, Biome 2.5.15 (config already migrated to the 2.5 format).
  - Python: FastAPI 0.142, uvicorn 0.54, ruff 0.16, mypy 2.4, pytest 9.1.
- **Starlette test client** now warns when used with `httpx`, so the dev dependency is **`httpx2`**.
- **Ruff** needs `src = [...]` in the root `pyproject.toml` to recognise first-party packages. Add each new Python package's `src` dir there, and to mypy `files` and pytest `testpaths`.
- **`uv run`** from the virtual root keeps workspace members installed. `uv sync --all-packages` installs every member.
- **Garage v2.4.1:**
  - The CLI is `/garage` inside the container (no shell in the image).
  - `garage key info` and `garage bucket info` exit 1 when the object is missing; `init.sh` relies on this.
  - The dev key has read, write and owner on `ygg-dev`; owner is needed for CORS and lifecycle in WP-04.
  - Signed PUT, ranged GET (206) and DELETE were verified with `curl --aws-sigv4 "aws:amz:garage:s3"`.
- **Ports:** host ports 80 and 443 are used by another stack on this machine, so dev services bind to 127.0.0.1 on 5432, 3900, 1025 and 8025.
- **Dev web URL:** use `http://localhost:5173` in the browser (WebAuthn RP IDs cannot be IP addresses). Vite binds 127.0.0.1.
- **The `/wp` skill** lives in `.claude/skills/wp/SKILL.md`.
- **CI gotchas:**
  - Workflows use path filters. The push that created `main` matched nothing, so no workflow ran. `workflow_dispatch` was added: start any run by hand with `gh workflow run web` or `gh workflow run api`.
  - A PR that touches only files outside the filters (for example docs) gets only the `dco` check.
  - `astral-sh/setup-uv` publishes **full version tags only** (pinned `v10.2.0`). `actions/checkout@v7`, `actions/setup-node@v7` and `pnpm/action-setup@v6` resolve fine as major tags.
  - First green runs took about 45 s each for `web` and `api`, the latter including `make dev-up` on the runner (Docker Compose is preinstalled on `ubuntu-latest`).
  - The `dco` workflow runs on pull requests only, so it is first exercised by WP-01's PR.
