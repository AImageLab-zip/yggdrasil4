#!/bin/sh
# Starts Caddy with the settings the Caddyfile reads: the required URLs, the optional ACME contact
# and landing site, and the CSP hashes of the inline scripts the build produced.
set -eu

: "${YGG_APP_URL:?set YGG_APP_URL (the web app, e.g. https://ygg.example.org)}"
: "${YGG_S3_URL:?set YGG_S3_URL (the S3 host browsers reach, on its own domain, e.g. https://ygg-data.example.net)}"

YGG_CSP_SCRIPT_HASHES="$(cat /etc/caddy/app-script-hashes)"
export YGG_CSP_SCRIPT_HASHES

YGG_CADDY_ACME=""
if [ -n "${YGG_ACME_EMAIL:-}" ]; then
	YGG_CADDY_ACME="email ${YGG_ACME_EMAIL}"
fi
export YGG_CADDY_ACME

YGG_CADDY_SITE=""
if [ -n "${YGG_SITE_URL:-}" ]; then
	YGG_CADDY_SITE="import /etc/caddy/site.caddy"
	YGG_SITE_SCRIPT_HASHES="$(cat /etc/caddy/site-script-hashes)"
	export YGG_SITE_SCRIPT_HASHES
fi
export YGG_CADDY_SITE

exec caddy run --config /etc/caddy/Caddyfile --adapter caddyfile "$@"
