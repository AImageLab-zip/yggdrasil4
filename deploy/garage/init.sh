#!/usr/bin/env bash
# Configures the single-node development Garage started by compose.dev.yml:
# cluster layout, the dev access key, the dev buckets and their grants.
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

# The asset bucket, the export bucket of plaintext archives (WP-54c, architecture §18) and the
# E2E suite's export bucket (apps/web/e2e/env.ts): the export sweep deletes whatever in its bucket
# no export of its own database owns, so the suite and the dev app keep theirs apart.
for bucket in "$YGG_S3_BUCKET" "$YGG_S3_EXPORT_BUCKET" ygg-exports-e2e; do
  if ! garage bucket info "$bucket" >/dev/null; then
    garage bucket create "$bucket" >/dev/null
    echo "garage: bucket $bucket created"
  fi
  # Owner rights let the API configure bucket CORS and lifecycle rules (WP-04).
  garage bucket allow --read --write --owner --key "$YGG_S3_ACCESS_KEY_ID" "$bucket" >/dev/null
done
# The API tests make an export bucket per session for the same reason (apps/api/tests/conftest.py).
garage key allow --create-bucket "$YGG_S3_ACCESS_KEY_ID" >/dev/null
echo "garage: ready (buckets $YGG_S3_BUCKET and $YGG_S3_EXPORT_BUCKET at $YGG_S3_ENDPOINT_URL)"
