#!/usr/bin/env bash
# Prepares the E2E database and runs the API on it. Every run starts from a clean database
# (dropped, created and migrated; the suite's `seed` project then seeds it), so projects and
# accounts of earlier runs do not pile up (WP-53); `YGG_E2E_KEEP=1` keeps the existing one.
# Settings come from the environment (e2e/env.ts) on top of deploy/dev.env. Usage: api.sh PORT
# WEB_ORIGIN.
set -euo pipefail
cd "$(dirname "$0")/../../.."
uv run python - <<'PY'
import os
from urllib.parse import urlsplit

import psycopg

url = os.environ["YGG_DATABASE_URL"]
name = urlsplit(url).path.lstrip("/")
admin = url.rsplit("/", 1)[0] + "/postgres"
keep = os.environ.get("YGG_E2E_KEEP") == "1"
with psycopg.connect(admin, autocommit=True) as conn:
    if not keep:
        conn.execute(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)')
    if conn.execute("SELECT 1 FROM pg_database WHERE datname = %s", (name,)).fetchone() is None:
        conn.execute(f'CREATE DATABASE "{name}"')
PY
uv run ygg-admin migrate
# The bucket is shared with the dev app: let both web origins read and write it.
YGG_WEB_ORIGINS="[\"http://localhost:5173\",\"$2\"]" uv run ygg-admin storage-bootstrap
# Forwarded headers are trusted from the Vite proxy only (127.0.0.1), which sets them itself.
# Idle connections stay open well past Node fetch's 4 s keep-alive (whose timers tick once a
# second): at uvicorn's default 5 s, a test's API client could reuse a socket the server was
# closing and fail with "fetch failed" (the requests.spec.ts flake, WP-53).
exec uv run uvicorn ygg_api.app:create_app --factory --host 127.0.0.1 --port "$1" \
  --proxy-headers --forwarded-allow-ips 127.0.0.1 --timeout-keep-alive 30
