#!/bin/bash
# The CI runners' share of this machine, from its size (ygg4-ci-limits.service, at boot before
# the runners; a resized VM gets new limits when it restarts): every core but one, and the
# memory but a reserve for the live platform, throttled 4 GB below that cap. The slice's
# weights keep the live platform first whenever both want the CPU or the disk.
set -euo pipefail
RESERVE_CORES=${YGG4_CI_RESERVE_CORES:-1}
RESERVE_GB=${YGG4_CI_RESERVE_GB:-30}
MIN_GB=8

cores=$(nproc --all)
quota=$(((cores > RESERVE_CORES ? cores - RESERVE_CORES : 1) * 100))
total_gb=$(($(awk '/^MemTotal:/ {print $2}' /proc/meminfo) / 1048576))
max_gb=$((total_gb - RESERVE_GB))
((max_gb >= MIN_GB)) || max_gb=$MIN_GB
high_gb=$((max_gb - 4))

systemctl set-property --runtime ygg4-ci.slice \
	"CPUQuota=${quota}%" "MemoryHigh=${high_gb}G" "MemoryMax=${max_gb}G"
echo "ygg4-ci.slice: ${quota}% CPU of ${cores} cores; memory throttled at ${high_gb}G, capped at ${max_gb}G of ${total_gb}G"
