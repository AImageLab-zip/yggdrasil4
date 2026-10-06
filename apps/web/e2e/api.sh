#!/usr/bin/env bash
# Prepares the E2E database (created on first use, then migrated) and runs the API on it.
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
with psycopg.connect(admin, autocommit=True) as conn:
    if conn.execute("SELECT 1 FROM pg_database WHERE datname = %s", (name,)).fetchone() is None:
        conn.execute(f'CREATE DATABASE "{name}"')
PY
uv run ygg-admin migrate
# The bucket is shared with the dev app: let both web origins read and write it.
YGG_WEB_ORIGINS="[\"http://localhost:5173\",\"$2\"]" uv run ygg-admin storage-bootstrap
# Forwarded headers are trusted from the Vite proxy only (127.0.0.1), which sets them itself.
exec uv run uvicorn ygg_api.app:create_app --factory --host 127.0.0.1 --port "$1" \
  --proxy-headers --forwarded-allow-ips 127.0.0.1
