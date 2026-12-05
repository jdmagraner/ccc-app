#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
echo "== CCC app preflight =="
node --check app.js
echo "OK  app.js syntax"
css_v=$(grep -o 'styles\.css?v=[^"]*' index.html | head -1 | cut -d= -f2)
js_v=$(grep -o 'app\.js?v=[^"]*' index.html | head -1 | cut -d= -f2)
if [ -z "$css_v" ] || [ -z "$js_v" ]; then
  echo "FAIL  index.html is missing a ?v= version tag" >&2
  exit 1
fi
if [ "$css_v" != "$js_v" ]; then
  echo "FAIL  version tags disagree: styles.css=$css_v app.js=$js_v" >&2
  exit 1
fi
echo "OK  version tags agree: $css_v"
if grep -n '^<<<<<<<\|^>>>>>>>' app.js index.html styles.css sw.js 2>/dev/null; then
  echo "FAIL  merge-conflict markers found" >&2
  exit 1
fi
echo "OK  no conflict markers"
echo "Preflight passed for version $css_v"
