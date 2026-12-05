#!/usr/bin/env bash
set -euo pipefail
version="${1:-}"
timeout="${2:-600}"
if [ -z "$version" ]; then
  echo "Usage: $0 YYYYMMDD-N [timeout_seconds]" >&2
  exit 1
fi
url="https://jdmagraner.github.io/ccc-app/"
start=$(date +%s)
echo "Waiting for $url to serve version $version (timeout ${timeout}s)..."
while :; do
  body=$(curl -s -H 'Cache-Control: no-cache' "${url}?cb=$(date +%s)" || true)
  if echo "$body" | grep -q "app\.js?v=${version}"; then
    echo "LIVE  version $version confirmed after $(( $(date +%s) - start ))s"
    exit 0
  fi
  if [ $(( $(date +%s) - start )) -ge "$timeout" ]; then
    echo "FAIL  version $version not live after ${timeout}s" >&2
    exit 1
  fi
  sleep 20
done
