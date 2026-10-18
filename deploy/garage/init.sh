#!/usr/bin/env bash
# Configures the single-node development Garage started by compose.dev.yml:
# cluster layout, the dev access key, the dev bucket, the E2E suite's bucket and their grants.
# Idempotent: safe to run on every `make dev-up`.
set -euo pipefail

deploy_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=../dev.env
source "$deploy_dir/dev.env"

garage() {
  docker compose -f "$deploy_dir/compose.dev.yml" exec -T garage /garage "$@" 2>/dev/null
}

node_id="$(garage node id -q | cut -d@ -f1)"
if garage layout show | grep -q "Current cluster layout version: 0"; then
  garage layout assign --zone dev --capacity 10GB "$node_id" >/dev/null
  garage layout apply --version 1 >/dev/null
  echo "garage: layout applied"
fi

if ! garage key info "$YGG_S3_ACCESS_KEY_ID" >/dev/null; then
  garage key import --yes -n ygg-dev "$YGG_S3_ACCESS_KEY_ID" "$YGG_S3_SECRET_ACCESS_KEY" >/dev/null
  echo "garage: dev key imported"
fi

# The E2E suite has a bucket of its own (apps/web/e2e/env.ts), so the API tests resetting the
# dev bucket's CORS to the dev origin never break its uploads from another origin.
for bucket in "$YGG_S3_BUCKET" ygg-e2e; do
  if ! garage bucket info "$bucket" >/dev/null; then
    garage bucket create "$bucket" >/dev/null
    echo "garage: bucket $bucket created"
  fi
  # Owner rights let the API configure bucket CORS and lifecycle rules (WP-04).
  garage bucket allow --read --write --owner --key "$YGG_S3_ACCESS_KEY_ID" "$bucket" >/dev/null
done
echo "garage: ready (buckets $YGG_S3_BUCKET and ygg-e2e at $YGG_S3_ENDPOINT_URL)"
