#!/usr/bin/env bash
# Creates deploy/.env from .env.example, and deploy/secrets/ with fresh random secrets: the
# database password, the OTP pepper, the API's S3 secret key (the bundled RustFS's root key; the
# S3 access key ID, which every presigned URL shows, goes in .env), Garage's RPC secret and admin
# token (used with deploy/compose.garage.yml only) and the token of the hosting server's export
# worker (which runs by default; YGG_EXPORT_WORKER_REPLICAS=0 in .env
# turns it off). Empty smtp_password, metrics_token and llm_api_key files are created for the
# operator to fill in when needed. Refuses to overwrite an existing file, since the secrets of a running
# instance must not change (a new S3 key or database password would lock the API out of its own
# data).
#
# The secrets directory is mode 700 and its files mode 644: the containers read the files (as
# Compose secrets) under their own users, and the directory keeps the host's other users out.
#
#   deploy/init-env.sh [env-path] [secrets-dir]     # default deploy/.env and deploy/secrets
#   deploy/init-env.sh --missing [secrets-dir]      # after an upgrade: add the secrets a newer
#                                                   # release needs, leave the others as they are
set -euo pipefail

deploy_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
hex() { openssl rand -hex "$1"; }
write_secret() {
  printf '%s' "$2" > "$secrets/$1"
  chmod 644 "$secrets/$1"
}
# Secrets added after the first release: written by --missing when absent.
added_secrets() {
  [[ -e "$secrets/export_worker_token" ]] || write_secret export_worker_token "$(hex 32)"
  # The API's escrow key for open (not end-to-end encrypted) projects; empty: none.
  [[ -e "$secrets/open_projects_key" ]] || write_secret open_projects_key "$(hex 32)"
  # The LLM assistant's provider key, for the operator to fill in; empty: none.
  [[ -e "$secrets/llm_api_key" ]] || write_secret llm_api_key ""
}

if [[ "${1:-}" == "--missing" ]]; then
  secrets="${2:-$deploy_dir/secrets}"
  if [[ ! -d "$secrets" ]]; then
    echo "init-env: $secrets is not a directory; run init-env.sh without --missing first" >&2
    exit 1
  fi
  umask 077
  added_secrets
  echo "init-env: $secrets/ holds every secret this release needs"
  # The owner's decision of 22 Oct 2026: RustFS replaced Garage as the bundled store.
  if [[ -e "$secrets/garage_rpc_secret" ]]; then
    echo "init-env: RustFS is now the bundled object store. An instance that ran on Garage keeps" \
      "it: add -f deploy/compose.garage.yml to every docker compose command (install guide," \
      "Upgrades); without it, migrate refuses to start on an empty RustFS"
  fi
  # Since an owner decision, the export worker is no longer behind a profile.
  echo "init-env: the hosting server's export worker runs by default; to keep it off, set" \
    "YGG_EXPORT_WORKER_REPLICAS=0 in deploy/.env (COMPOSE_PROFILES=export-worker is no longer needed)"
  exit 0
fi

target="${1:-$deploy_dir/.env}"
secrets="${2:-$deploy_dir/secrets}"

for path in "$target" "$secrets"; do
  if [[ -e "$path" ]]; then
    echo "init-env: $path exists; not overwriting it" >&2
    exit 1
  fi
done

umask 077
# Garage's key format (GK and 24 hex digits), which RustFS and other stores accept as well, so
# compose.garage.yml works with it too.
sed -e "s|^YGG_S3_ACCESS_KEY_ID=.*|YGG_S3_ACCESS_KEY_ID=GK$(hex 12)|" \
  "$deploy_dir/.env.example" > "$target"

mkdir -m 700 "$secrets"
write_secret postgres_password "$(hex 24)"
write_secret auth_pepper "$(hex 32)"
write_secret garage_rpc_secret "$(hex 32)"
write_secret garage_admin_token "$(hex 32)"
write_secret s3_secret_access_key "$(hex 32)"
write_secret smtp_password ""
write_secret metrics_token ""
added_secrets
if [[ "$secrets" != "$deploy_dir/secrets" ]]; then
  printf 'YGG_SECRETS_DIR=%s\n' "$(cd "$secrets" && pwd)" >> "$target"
fi
echo "init-env: wrote $target and $secrets/; now set the URLs, SMTP and images in $target"
