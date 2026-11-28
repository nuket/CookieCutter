#!/usr/bin/env bash
# Bundle the extension into a zip suitable for the Chrome Web Store
# dashboard (and for addons.mozilla.org, which accepts the same layout).
# Only the files the extension loads at runtime are included, with
# manifest.json at the root of the archive as the stores require.
#
# Before zipping it checks that the manifest and every locale file parse,
# that each file the manifest references exists, and that every string key
# the side panel uses is defined in the default locale.
set -euo pipefail

cd "$(dirname "$0")"

# ---- pre-flight checks (python3 for JSON handling) ----
version=$(python3 - <<'PY'
import json, os, re, sys

def fail(msg):
    print(f"error: {msg}", file=sys.stderr); sys.exit(1)

try:
    m = json.load(open('manifest.json'))
except Exception as e:
    fail(f"manifest.json does not parse: {e}")

# Files the manifest points at.
refs = set()
refs.add(m.get('background', {}).get('service_worker', ''))
refs.update(m.get('background', {}).get('scripts', []))
refs.add(m.get('side_panel', {}).get('default_path', ''))
refs.add(m.get('sidebar_action', {}).get('default_panel', ''))
for icons in (m.get('icons', {}), m.get('action', {}).get('default_icon', {}),
              m.get('sidebar_action', {}).get('default_icon', {})):
    refs.update(icons.values())
for r in sorted(refs - {''}):
    if not os.path.isfile(r): fail(f"manifest references missing file: {r}")

# Locales: all parse, and the default locale defines every key the UI uses.
default = m.get('default_locale')
if not default: fail("manifest has no default_locale")
locales = {}
for lang in sorted(os.listdir('_locales')):
    path = os.path.join('_locales', lang, 'messages.json')
    try:
        locales[lang] = json.load(open(path, encoding='utf-8'))
    except Exception as e:
        fail(f"{path} does not parse: {e}")
if default not in locales: fail(f"default locale '{default}' has no messages.json")

html = open('side-panel.html', encoding='utf-8').read()
js   = open('side-panel.js',   encoding='utf-8').read()
used = set(re.findall(r'data-i18n(?:-[a-z]+)?="([A-Za-z0-9]+)"', html))
used |= set(re.findall(r"\bt\('([A-Za-z0-9]+)'", js))
used |= set(re.findall(r'__MSG_([A-Za-z0-9]+)__', json.dumps(m)))
used |= {'dayOne', 'dayOther', 'capped', 'deleted'}   # looked up via variables
missing = sorted(used - set(locales[default]))
if missing: fail(f"keys missing from _locales/{default}: {', '.join(missing)}")
for lang, msgs in locales.items():
    extra = sorted(set(msgs) - set(locales[default]))
    if extra: fail(f"_locales/{lang} has keys not in {default}: {', '.join(extra)}")

print(m['version'])
PY
)

name="cookiecutter-${version}.zip"
out="dist/${name}"

files=(
    manifest.json
    service-worker.js
    cookie-utils.js
    i18n.js
    side-panel.html
    side-panel.js
    side-panel.css
    icons/icon-16.png
    icons/icon-32.png
    icons/icon-48.png
    icons/icon-128.png
    _locales
)

for f in "${files[@]}"; do
    [[ -e "$f" ]] || { echo "error: missing $f" >&2; exit 1; }
done

mkdir -p dist
rm -f "$out"
# -r recurse, -X drop extra file attributes, -D no directory entries, -9 best compression.
zip -q -X -D -9 -r "$out" "${files[@]}"

count=$(unzip -Z1 "$out" | wc -l)
size=$(du -h "$out" | cut -f1)
echo "Wrote $out  (version $version, $count files, $size)"
echo "Locales: $(ls _locales | tr '\n' ' ')"
