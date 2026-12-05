#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
new="${1:-}"
if ! echo "$new" | grep -Eq '^[0-9]{8}-[0-9]+$'; then
  echo "Usage: $0 YYYYMMDD-N" >&2
  exit 1
fi
sed -i -E "s/(styles\.css\?v=)[0-9]{8}-[0-9]+/\1${new}/; s/(app\.js\?v=)[0-9]{8}-[0-9]+/\1${new}/" index.html
echo "index.html version tags -> $new"
bash tools/check.sh
