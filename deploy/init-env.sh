#!/usr/bin/env bash
# Creates deploy/.env from .env.example, and deploy/secrets/ with fresh random secrets: the
# database password, the OTP pepper, Garage's RPC secret and admin token, and the API's S3 secret
# key (the S3 access key ID, which every presigned URL shows, goes in .env). Empty smtp_password
# and metrics_token files are created for the operator to fill in when needed. Refuses to
# overwrite an existing file, since the secrets of a running instance must not change (a new S3
# key or database password would lock the API out of its own data).
#
# The secrets directory is mode 700 and its files mode 644: the containers read the files (as
# Compose secrets) under their own users, and the directory keeps the host's other users out.
#
#   deploy/init-env.sh [env-path] [secrets-dir]     # default deploy/.env and deploy/secrets
set -euo pipefail

deploy_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
target="${1:-$deploy_dir/.env}"
secrets="${2:-$deploy_dir/secrets}"

for path in "$target" "$secrets"; do
  if [[ -e "$path" ]]; then
    echo "init-env: $path exists; not overwriting it" >&2
    exit 1
  fi
done

hex() { openssl rand -hex "$1"; }

umask 077
sed -e "s|^YGG_S3_ACCESS_KEY_ID=.*|YGG_S3_ACCESS_KEY_ID=GK$(hex 12)|" \
  "$deploy_dir/.env.example" > "$target"

mkdir -m 700 "$secrets"
write_secret() {
  printf '%s' "$2" > "$secrets/$1"
  chmod 644 "$secrets/$1"
}
write_secret postgres_password "$(hex 24)"
write_secret auth_pepper "$(hex 32)"
write_secret garage_rpc_secret "$(hex 32)"
write_secret garage_admin_token "$(hex 32)"
write_secret s3_secret_access_key "$(hex 32)"
write_secret smtp_password ""
write_secret metrics_token ""
if [[ "$secrets" != "$deploy_dir/secrets" ]]; then
  printf 'YGG_SECRETS_DIR=%s\n' "$(cd "$secrets" && pwd)" >> "$target"
fi
echo "init-env: wrote $target and $secrets/; now set the URLs, SMTP and images in $target"
