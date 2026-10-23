#!/usr/bin/env bash
# Configures the single-node development Garage of compose.dev.yml (profile garage, `make
# test-garage`): cluster layout, its dev-only key and a bucket the key owns,
# so the API can set its CORS and lifecycle rules. Idempotent. Settings in garage/dev.env.
set -euo pipefail

deploy_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=dev.env
source "$deploy_dir/garage/dev.env"
bucket="$YGG_S3_BUCKET"
key_id="$YGG_S3_ACCESS_KEY_ID"
secret="$YGG_S3_SECRET_ACCESS_KEY"

garage() {
  docker compose -f "$deploy_dir/compose.dev.yml" --profile garage exec -T garage /garage "$@" \
    2>/dev/null
}

node_id="$(garage node id -q | cut -d@ -f1)"
if garage layout show | grep -q "Current cluster layout version: 0"; then
  garage layout assign --zone dev --capacity 10GB "$node_id" >/dev/null
  garage layout apply --version 1 >/dev/null
  echo "garage: layout applied"
fi

if ! garage key info "$key_id" >/dev/null; then
  garage key import --yes -n ygg-dev "$key_id" "$secret" >/dev/null
  echo "garage: dev key imported"
fi

if ! garage bucket info "$bucket" >/dev/null; then
  garage bucket create "$bucket" >/dev/null
  echo "garage: bucket $bucket created"
fi
# Owner rights let the API configure bucket CORS and lifecycle rules (WP-04).
garage bucket allow --read --write --owner --key "$key_id" "$bucket" >/dev/null
echo "garage: ready (bucket $bucket at $YGG_S3_ENDPOINT_URL)"
