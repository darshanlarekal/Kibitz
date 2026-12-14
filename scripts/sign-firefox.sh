#!/usr/bin/env bash
# Signs the Firefox package as an unlisted AMO add-on.
# Requires WEB_EXT_API_KEY and WEB_EXT_API_SECRET from addons.mozilla.org.
set -euo pipefail

: "${WEB_EXT_API_KEY:?Set WEB_EXT_API_KEY to the AMO API key}"
: "${WEB_EXT_API_SECRET:?Set WEB_EXT_API_SECRET to the AMO API secret}"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

npm run build:packages
version="$(node -p 'require("./package.json").version')"
unzip -tq "dist/kibitz-chromium-${version}.zip"
artifacts="$(mktemp -d dist/.firefox-sign.XXXXXXXX)"
trap 'rm -rf -- "$artifacts"' EXIT

npx --yes web-ext@10.9.0 sign \
  --source-dir dist/firefox \
  --artifacts-dir "$artifacts" \
  --channel unlisted \
  --api-key "$WEB_EXT_API_KEY" \
  --api-secret "$WEB_EXT_API_SECRET" \
  --no-input

shopt -s nullglob
xpis=("$artifacts"/*.xpi)
if [ "${#xpis[@]}" -ne 1 ]; then
  echo "Expected exactly one signed XPI from web-ext" >&2
  exit 1
fi
unzip -tq "${xpis[0]}"
mv -- "${xpis[0]}" "dist/kibitz-firefox-${version}.xpi"
node scripts/checksums.mjs --signed
