#!/usr/bin/env bash
# Creates the bucket `make test-s3` uses on the development SeaweedFS (compose.dev.yml, profile
# s3-compat). Idempotent. The API configures its CORS and lifecycle rules itself, as on Garage.
set -euo pipefail

deploy_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
bucket="${1:-ygg-s3compat}"

weed() {
  docker compose -f "$deploy_dir/compose.dev.yml" --profile s3-compat exec -T seaweedfs weed shell
}

if ! echo "s3.bucket.list" | weed 2>/dev/null | grep -q "^  $bucket"$'\t'; then
  echo "s3.bucket.create -name $bucket" | weed >/dev/null 2>&1
  echo "seaweedfs: bucket $bucket created"
fi
