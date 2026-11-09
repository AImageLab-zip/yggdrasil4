#!/bin/bash
# After every CI job: remove what it left in the sandbox's Docker, its workspace and
# temporary files; keep a bounded build cache and package caches.
# The runner runs this hook under `bash -e`, and a failing hook fails the job: nothing here may.
set +e -u
docker ps -aq | xargs -r docker rm -f >/dev/null 2>&1
docker volume ls -q | xargs -r docker volume rm -f >/dev/null 2>&1
docker network prune -f >/dev/null 2>&1
docker image prune -af >/dev/null 2>&1
docker builder prune -af --keep-storage 8GB >/dev/null 2>&1
docker buildx ls --format '{{.Name}}' 2>/dev/null | grep -vxE 'default|desktop-linux' |
	xargs -r -n1 docker buildx rm -f >/dev/null 2>&1
[ -n "${GITHUB_WORKSPACE:-}" ] && find "$GITHUB_WORKSPACE" -mindepth 1 -delete 2>/dev/null
[ -n "${RUNNER_TEMP:-}" ] && find "$RUNNER_TEMP" -mindepth 1 -delete 2>/dev/null
# Logs: the Docker daemon's emptied past 50 MB, the runner's own after a week.
log=$HOME/dockerd.log
[ -f "$log" ] && [ "$(stat -c %s "$log")" -gt 52428800 ] && : >"$log"
find "$HOME/runner/_diag" -type f -mtime +7 -delete 2>/dev/null
# Caches (packages, and the tools setup actions download): dropped whole past their bound.
for dir in "$HOME/.cache/uv:8" "$HOME/.local/share/pnpm:6" "$HOME/.cache/ms-playwright:3" "$HOME/.cache/deno:2" \
	"$HOME/runner/_work/_tool:3" "$HOME/setup-pnpm:1"; do
	path=${dir%:*} max=${dir##*:}
	[ -d "$path" ] || continue
	[ "$(du -s --block-size=1G "$path" | cut -f1)" -le "$max" ] || rm -rf "$path"
done
exit 0
