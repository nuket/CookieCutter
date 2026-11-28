#!/usr/bin/env bash
# Bundle the extension into a zip suitable for the Chrome Web Store
# dashboard (and for addons.mozilla.org, which accepts the same layout).
# Only the files the extension loads at runtime are included, with
# manifest.json at the root of the archive as the stores require.
set -euo pipefail

cd "$(dirname "$0")"

version=$(python3 -c 'import json; print(json.load(open("manifest.json"))["version"])')
name="cookiecutter-${version}.zip"
out="dist/${name}"

files=(
    manifest.json
    service-worker.js
    cookie-utils.js
    side-panel.html
    side-panel.js
    side-panel.css
    icons/icon-16.png
    icons/icon-32.png
    icons/icon-48.png
    icons/icon-128.png
)

for f in "${files[@]}"; do
    [[ -f "$f" ]] || { echo "missing: $f" >&2; exit 1; }
done

mkdir -p dist
rm -f "$out"
# -X drops extra file attributes, -9 is best compression.
zip -X -9 "$out" "${files[@]}"

echo
echo "Wrote $out"
unzip -l "$out"
