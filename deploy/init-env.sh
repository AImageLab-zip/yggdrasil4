#!/usr/bin/env bash
# Creates deploy/.env from .env.example with fresh random secrets: the database password, the
# OTP pepper, Garage's RPC secret and admin token, and the API's S3 key. Refuses to overwrite an
# existing file, since the secrets of a running instance must not change (a new S3 key or database
# password would lock the API out of its own data).
#
#   deploy/init-env.sh [path]     # default deploy/.env
set -euo pipefail

deploy_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
target="${1:-$deploy_dir/.env}"

if [[ -e "$target" ]]; then
  echo "init-env: $target exists; not overwriting it" >&2
  exit 1
fi

hex() { openssl rand -hex "$1"; }

umask 077
sed \
  -e "s|^POSTGRES_PASSWORD=.*|POSTGRES_PASSWORD=$(hex 24)|" \
  -e "s|^YGG_AUTH_PEPPER=.*|YGG_AUTH_PEPPER=$(hex 32)|" \
  -e "s|^GARAGE_RPC_SECRET=.*|GARAGE_RPC_SECRET=$(hex 32)|" \
  -e "s|^GARAGE_ADMIN_TOKEN=.*|GARAGE_ADMIN_TOKEN=$(hex 32)|" \
  -e "s|^YGG_S3_ACCESS_KEY_ID=.*|YGG_S3_ACCESS_KEY_ID=GK$(hex 12)|" \
  -e "s|^YGG_S3_SECRET_ACCESS_KEY=.*|YGG_S3_SECRET_ACCESS_KEY=$(hex 32)|" \
  "$deploy_dir/.env.example" > "$target"
echo "init-env: wrote $target; now set the URLs, SMTP and images in it"
