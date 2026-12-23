#!/usr/bin/env bash
# Print how many compile jobs this build container can run at once.
# Pipeline containers can see all of the host's CPUs (nproc) but get only a share of them,
# and limited memory (on Bitbucket 4 GB, or 8 GB at size: 2x). Too many jobs run out of memory.
#
# usage: tools/pipelines/jobs.sh [memory per job in MB, default 1500]
set -euo pipefail
per_job_mb=${1:-1500}

cpus=$(nproc)
if [ -r /sys/fs/cgroup/cpu.max ]; then
  read -r quota period </sys/fs/cgroup/cpu.max
  [ "$quota" != max ] && cpus=$(((quota + period - 1) / period))
elif [ -r /sys/fs/cgroup/cpu/cpu.cfs_quota_us ]; then
  quota=$(cat /sys/fs/cgroup/cpu/cpu.cfs_quota_us)
  period=$(cat /sys/fs/cgroup/cpu/cpu.cfs_period_us)
  [ "$quota" -gt 0 ] && cpus=$(((quota + period - 1) / period))
fi

mem=$(cat /sys/fs/cgroup/memory.max 2>/dev/null ||
  cat /sys/fs/cgroup/memory/memory.limit_in_bytes 2>/dev/null || echo max)
if [ "$mem" = max ] || [ "$mem" -gt $((1 << 50)) ]; then
  mem=$(awk '/MemTotal/ {printf "%.0f", $2 * 1024}' /proc/meminfo)
fi
by_mem=$((mem / (per_job_mb * 1024 * 1024)))

jobs=$cpus
[ "$by_mem" -lt "$jobs" ] && jobs=$by_mem
[ "$jobs" -lt 1 ] && jobs=1
echo "$jobs"
