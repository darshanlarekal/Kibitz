#!/usr/bin/env bash
# Signs the Firefox package as an unlisted AMO add-on.
# Requires WEB_EXT_API_KEY and WEB_EXT_API_SECRET from addons.mozilla.org.
set -euo pipefail

: "${WEB_EXT_API_KEY:?Set WEB_EXT_API_KEY to the AMO API key}"
: "${WEB_EXT_API_SECRET:?Set WEB_EXT_API_SECRET to the AMO API secret}"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

npm run build:packages
rm -f dist/*.xpi

npx --yes web-ext@10.9.0 sign \
  --source-dir dist/firefox \
  --artifacts-dir dist \
  --channel unlisted \
  --api-key "$WEB_EXT_API_KEY" \
  --api-secret "$WEB_EXT_API_SECRET" \
  --no-input

version="$(node -p 'require("./package.json").version')"
xpi="$(find dist -maxdepth 1 -type f -name '*.xpi' -printf '%T@ %p\n' | sort -nr | head -1 | cut -d' ' -f2-)"
if [ -z "$xpi" ]; then
  echo "web-ext did not produce an XPI" >&2
  exit 1
fi

mv "$xpi" "dist/kibitz-firefox-${version}.xpi"
node scripts/checksums.mjs
