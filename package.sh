#!/usr/bin/env bash
# Bundle the extension into one zip for the Chrome Web Store and one for
# addons.mozilla.org. Only the files the extension loads at runtime are
# included, with manifest.json at the root of the archive as the stores
# require.
#
# The checked-in manifest.json carries the keys for both browsers so an
# unpacked load works in either. Each store's linter warns about the other
# browser's keys, so the zips get a manifest trimmed to their own browser.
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

files=(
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
rm -f dist/cookiecutter-"${version}"-*.zip

# Every entry gets the same timestamp: the HEAD commit time (SOURCE_DATE_EPOCH
# convention), or the current time outside a git checkout. Entries are added
# in sorted order with fixed permissions, so one commit always yields a
# byte-identical zip.
stamp=$(git log -1 --format=%ct 2>/dev/null || date +%s)
SOURCE_DATE_EPOCH="$stamp" python3 - "dist/cookiecutter-${version}" "${files[@]}" <<'PY'
import copy, json, os, sys, time, zipfile

prefix, *roots = sys.argv[1:]
epoch = int(os.environ['SOURCE_DATE_EPOCH'])
# Zip stores local time with 2-second resolution and no zone; use UTC and
# clamp to the format's 1980 floor.
t = time.gmtime(max(epoch, 315532800))
stamp = (t.tm_year, t.tm_mon, t.tm_mday, t.tm_hour, t.tm_min, t.tm_sec & ~1)

paths = []
for r in roots:
    if os.path.isdir(r):
        for d, _, fs in os.walk(r):
            paths += [os.path.join(d, f) for f in fs]
    else:
        paths.append(r)

# Per-browser manifests: Chrome runs the service worker and uses the side
# panel; Firefox runs background.scripts and uses sidebar_action.
manifest = json.load(open('manifest.json', encoding='utf-8'))

chrome = copy.deepcopy(manifest)
del chrome['background']['scripts']
del chrome['sidebar_action']
del chrome['browser_specific_settings']

firefox = copy.deepcopy(manifest)
del firefox['background']['service_worker']
del firefox['side_panel']
firefox['permissions'] = [p for p in firefox['permissions'] if p != 'sidePanel']

def add(z, name, data):
    info = zipfile.ZipInfo(name, date_time=stamp)
    info.compress_type = zipfile.ZIP_DEFLATED
    info.external_attr = 0o644 << 16
    z.writestr(info, data, compresslevel=9)

for target, m in (('chrome', chrome), ('firefox', firefox)):
    out = f"{prefix}-{target}.zip"
    with zipfile.ZipFile(out, 'w') as z:
        add(z, 'manifest.json', json.dumps(m, indent=4, ensure_ascii=False).encode('utf-8') + b'\n')
        for p in sorted(paths):
            with open(p, 'rb') as fh:
                add(z, p.replace(os.sep, '/'), fh.read())
    print(f"Wrote {out}  ({len(paths) + 1} files, {os.path.getsize(out) // 1024} KB)")
print(f"Version {manifest['version']}, entries stamped {time.strftime('%Y-%m-%d %H:%M:%S UTC', t)}")
PY

echo "Locales: $(ls _locales | tr '\n' ' ')"
