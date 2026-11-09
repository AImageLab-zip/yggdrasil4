#!/bin/sh
# Start the runner inside RootlessKit: new user, mount and network namespaces, the network
# through slirp4netns, the host's loopback unreachable, no ports forwarded to the host.
set -eu
exec rootlesskit \
	--state-dir="$XDG_RUNTIME_DIR/rootlesskit" \
	--net=slirp4netns --mtu=65520 --slirp4netns-sandbox=auto --slirp4netns-seccomp=auto \
	--disable-host-loopback --port-driver=none \
	--copy-up=/etc --copy-up=/run --propagation=rslave \
	/usr/local/lib/ygg4-runners/ci-inside.sh
