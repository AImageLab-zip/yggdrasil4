#!/bin/sh
# Starts Caddy with the settings the Caddyfile reads: the required URLs, the optional ACME contact,
# trusted proxies and landing site, the sites' addresses, and the CSP hashes of the inline scripts
# the build produced.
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

# Proxies whose X-Forwarded-For Caddy takes (trusted-proxies.caddy): addresses or CIDR ranges,
# separated by spaces or commas. Never every address: that would let clients name their own.
YGG_CADDY_PROXIES=""
YGG_TRUSTED_PROXIES="$(printf '%s' "${YGG_TRUSTED_PROXIES:-}" | tr ',' ' ')"
if [ -n "$(printf '%s' "$YGG_TRUSTED_PROXIES" | tr -d ' ')" ]; then
	for range in $YGG_TRUSTED_PROXIES; do
		case "$range" in
		0.0.0.0/0 | ::/0 | 0.0.0.0 | ::)
			echo "ygg-caddy: YGG_TRUSTED_PROXIES must not trust every address ($range)" >&2
			exit 1
			;;
		esac
	done
	YGG_CADDY_PROXIES="import /etc/caddy/trusted-proxies.caddy"
fi
export YGG_TRUSTED_PROXIES YGG_CADDY_PROXIES

# Behind another reverse proxy that terminates TLS (deploy/compose.behind-proxy.yml), each site is
# plain HTTP for its URL's host name, on YGG_HTTP_PORT; that proxy passes the Host header through
# (Caddy matches the name without the port). The URLs themselves (the CSP, the API) stay https.
# The outer proxy must be a trusted proxy, or every client counts as that proxy.
address_of() {
	if [ "${YGG_BEHIND_PROXY:-}" != 1 ]; then
		printf '%s' "$1"
		return
	fi
	host="${1#*://}"
	host="${host%%/*}"
	case "$host" in
	\[*) host="${host%%]*}]" ;;
	*) host="${host%%:*}" ;;
	esac
	printf 'http://%s' "$host"
}
if [ "${YGG_BEHIND_PROXY:-}" = 1 ] && [ -z "$YGG_CADDY_PROXIES" ]; then
	echo "ygg-caddy: behind a proxy, set YGG_TRUSTED_PROXIES to that proxy's address" >&2
	exit 1
fi
YGG_CADDY_APP_ADDRESS="$(address_of "$YGG_APP_URL")"
YGG_CADDY_S3_ADDRESS="$(address_of "$YGG_S3_URL")"
YGG_CADDY_SITE_ADDRESS="$(address_of "${YGG_SITE_URL:-}")"
export YGG_CADDY_APP_ADDRESS YGG_CADDY_S3_ADDRESS YGG_CADDY_SITE_ADDRESS

# The S3 host, unless browsers reach an external S3 service directly (YGG_S3_UPSTREAM=none).
YGG_CADDY_S3=""
if [ "${YGG_S3_UPSTREAM:-rustfs:9000}" != none ]; then
	YGG_CADDY_S3="import /etc/caddy/s3.caddy"
	YGG_S3_UPSTREAM="${YGG_S3_UPSTREAM:-rustfs:9000}"
	export YGG_S3_UPSTREAM
fi
export YGG_CADDY_S3

YGG_CADDY_SITE=""
if [ -n "${YGG_SITE_URL:-}" ]; then
	YGG_CADDY_SITE="import /etc/caddy/site.caddy"
	YGG_SITE_SCRIPT_HASHES="$(cat /etc/caddy/site-script-hashes)"
	export YGG_SITE_SCRIPT_HASHES
fi
export YGG_CADDY_SITE

exec caddy run --config /etc/caddy/Caddyfile --adapter caddyfile "$@"
