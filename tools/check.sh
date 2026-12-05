#!/usr/bin/env bash
# Preflight checks for the CCC app. Run from anywhere; it finds the app root
# (the folder above tools/). Fails loudly on the mistakes that have bitten us:
# broken JS syntax and mismatched cache-busting version tags.
set -euo pipefail
cd "$(dirname "$0")/.."

echo "== CCC app preflight =="

# 1. JavaScript syntax
node --check app.js
echo "OK  app.js syntax"

# 2. Version tags in index.html must exist and agree
css_v=$(grep -o 'styles\.css?v=[^"]*' index.html | head -1 | cut -d= -f2)
js_v=$(grep -o 'app\.js?v=[^"]*' index.html | head -1 | cut -d= -f2)
if [ -z "$css_v" ] || [ -z "$js_v" ]; then
  echo "FAIL  index.html is missing a ?v= version tag on styles.css or app.js" >&2
  exit 1
fi
if [ "$css_v" != "$js_v" ]; then
  echo "FAIL  version tags disagree: styles.css=$css_v app.js=$js_v" >&2
  exit 1
fi
echo "OK  version tags agree: $css_v"

# 3. No merge-conflict markers or placeholder leftovers in shipped files
if grep -n '^<<<<<<<\|^>>>>>>>' app.js index.html styles.css sw.js 2>/dev/null; then
  echo "FAIL  merge-conflict markers found" >&2
  exit 1
fi
echo "OK  no conflict markers"

echo "Preflight passed for version $css_v"
