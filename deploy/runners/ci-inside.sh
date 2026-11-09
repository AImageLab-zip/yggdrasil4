#!/bin/bash
# Inside the sandbox (as the namespace's root, the runner user on the host): the namespace's own
# resolver and host names, a rootless Docker daemon, then the runner.
set -euo pipefail

# RootlessKit mounts a resolv.conf naming slirp4netns's resolver; were it the host's (127.0.0.53,
# on the host's loopback), replace it.
if ! grep -q '^nameserver 10\.0\.2\.3' /etc/resolv.conf; then
	[ -L /etc/resolv.conf ] && rm /etc/resolv.conf
	echo "nameserver 10.0.2.3" >/etc/resolv.conf
fi
# Names the workflows add to /etc/hosts (they skip it when present).
echo "127.0.0.1 app.ygg.localhost ygg-data.localhost www.ygg.localhost" >>/etc/hosts

# The host's Docker socket shows through the copied-up /run: the runner user may not use it
# anyway (not in the docker group); remove it from the sandbox's view.
rm -f /run/docker.sock

export DOCKER_HOST=unix://$XDG_RUNTIME_DIR/docker.sock
_DOCKERD_ROOTLESS_CHILD=1 DOCKERD_ROOTLESS_ROOTLESSKIT_DETACH_NETNS=false \
	dockerd-rootless.sh --host "$DOCKER_HOST" --data-root "$HOME/docker" \
	--exec-opt native.cgroupdriver=cgroupfs \
	--exec-root "$XDG_RUNTIME_DIR/docker-exec" --pidfile "$XDG_RUNTIME_DIR/docker.pid" \
	>"$HOME/dockerd.log" 2>&1 &
dockerd=$!
trap 'kill "$dockerd" 2>/dev/null || true; wait "$dockerd" || true' EXIT
for _ in $(seq 60); do docker info >/dev/null 2>&1 && break; sleep 1; done
docker info >/dev/null

# Jobs take PATH from the runner's .path file: the runners' own Node first (setup.sh).
export PATH=/opt/ygg4-node/bin:$PATH
echo "$PATH" >.path
export RUNNER_ALLOW_RUNASROOT=1
export ACTIONS_RUNNER_HOOK_JOB_COMPLETED=/usr/local/lib/ygg4-runners/ci-cleanup.sh
./run.sh &
runner=$!
trap 'kill -INT "$runner" 2>/dev/null || true; wait "$runner" || true; kill "$dockerd" 2>/dev/null || true; wait "$dockerd" || true' EXIT INT TERM
# Whichever ends first ends the sandbox, and systemd starts it again: a runner whose Docker
# daemon died would fail every job it took.
wait -n "$runner" "$dockerd" || true
if ! kill -0 "$dockerd" 2>/dev/null; then
	echo "ci-inside: the Docker daemon exited; restarting the sandbox ($HOME/dockerd.log)" >&2
	tail -n 20 "$HOME/dockerd.log" >&2
fi
exit 1
