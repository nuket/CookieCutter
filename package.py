#!/usr/bin/env python3
# --------------------------------------------------------------------------
# CookieCutter packaging
# --------------------------------------------------------------------------
#
# Bundles the extension into one zip for the Chrome Web Store and one for
# addons.mozilla.org, in dist/. Only the files the extension loads at
# runtime are included, with manifest.json at the root of the archive as the
# stores require. Needs nothing beyond Python 3, on Windows, macOS or Linux:
#
#   python3 package.py        (python package.py on Windows)
#   ./package.sh              the same, from a POSIX shell
#   .\package.ps1             the same, from PowerShell
#
# The checked-in manifest.json carries the keys for both browsers so an
# unpacked load works in either. Each store's linter warns about the other
# browser's keys, so the zips get a manifest trimmed to their own browser.
#
# Before zipping it checks that the manifest and every locale file parse,
# that each file the manifest references exists, and that every string key
# the side panel uses is defined in the default locale.
#
# The zips are reproducible. Every entry carries the same timestamp: the
# HEAD commit time (the SOURCE_DATE_EPOCH convention), or the current time
# outside a git checkout. Entries are added in sorted order with fixed
# permissions, and text files go in with LF line endings whatever the
# checkout has, so a Windows working copy (CRLF) packs the same bytes as a
# Linux one.

import copy
import glob
import json
import os
import re
import subprocess
import sys
import time
import zipfile

ROOT = os.path.dirname(os.path.abspath(__file__))

FILES = [
    'service-worker.js',
    'cookie-utils.js',
    'i18n.js',
    'side-panel.html',
    'side-panel.js',
    'side-panel.css',
    'icons/icon-16.png',
    'icons/icon-32.png',
    'icons/icon-48.png',
    'icons/icon-128.png',
    'icons/cookie-256.png',
    '_locales',
]

# Stored with LF line endings.
TEXT = ('.js', '.html', '.css', '.json')


def fail(msg):
    sys.exit(f'error: {msg}')


def read_text(path):
    with open(path, encoding='utf-8') as f:
        return f.read()


def load_json(path):
    try:
        return json.loads(read_text(path))
    except Exception as e:
        fail(f'{path} does not parse: {e}')


# ---- pre-flight checks ----
def check():
    m = load_json('manifest.json')

    # Files the manifest points at. A reference may carry a query string.
    refs = set()
    refs.add(m.get('background', {}).get('service_worker', ''))
    refs.update(m.get('background', {}).get('scripts', []))
    refs.add(m.get('side_panel', {}).get('default_path', ''))
    refs.add(m.get('sidebar_action', {}).get('default_panel', ''))
    for icons in (m.get('icons', {}), m.get('action', {}).get('default_icon', {}),
                  m.get('sidebar_action', {}).get('default_icon', {})):
        refs.update(icons.values())
    for r in sorted(refs - {''}):
        if not os.path.isfile(r.split('?')[0]):
            fail(f'manifest references missing file: {r}')

    # Locales: all parse, and the default locale defines every key the UI uses.
    default = m.get('default_locale')
    if not default:
        fail('manifest has no default_locale')
    locales = {lang: load_json(os.path.join('_locales', lang, 'messages.json'))
               for lang in sorted(os.listdir('_locales'))}
    if default not in locales:
        fail(f"default locale '{default}' has no messages.json")

    html = read_text('side-panel.html')
    js   = read_text('side-panel.js')
    used = set(re.findall(r'data-i18n(?:-[a-z]+)?="([A-Za-z0-9]+)"', html))
    used |= set(re.findall(r"\bt\('([A-Za-z0-9]+)'", js))
    used |= set(re.findall(r'__MSG_([A-Za-z0-9]+)__', json.dumps(m)))
    used |= {'dayOne', 'dayOther', 'hourOne', 'hourOther'}   # looked up in i18n.js
    missing = sorted(used - set(locales[default]))
    if missing:
        fail(f"keys missing from _locales/{default}: {', '.join(missing)}")
    for lang, msgs in locales.items():
        extra = sorted(set(msgs) - set(locales[default]))
        if extra:
            fail(f"_locales/{lang} has keys not in {default}: {', '.join(extra)}")

    for f in FILES:
        if not os.path.exists(f):
            fail(f'missing {f}')
    return m, sorted(locales)


# ---- timestamp ----
def source_epoch():
    try:
        out = subprocess.run(['git', 'log', '-1', '--format=%ct'], capture_output=True, text=True, check=True)
        return int(out.stdout.strip())
    except (OSError, subprocess.CalledProcessError, ValueError):
        return int(time.time())


# ---- zips ----
def build(manifest):
    version = manifest['version']
    # Zip stores local time with 2-second resolution and no zone; use UTC and
    # clamp to the format's 1980 floor.
    t = time.gmtime(max(source_epoch(), 315532800))
    stamp = (t.tm_year, t.tm_mon, t.tm_mday, t.tm_hour, t.tm_min, t.tm_sec & ~1)

    # Archive names always use "/", so sorting them gives one order everywhere.
    names = []
    for root in FILES:
        if os.path.isdir(root):
            for d, _, fs in os.walk(root):
                names += [os.path.join(d, f).replace(os.sep, '/') for f in fs]
        else:
            names.append(root)
    names.sort()

    # Per-browser manifests: Chrome runs the service worker and uses the side
    # panel; Firefox runs background.scripts and uses sidebar_action.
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
        info.create_system = 3            # Unix, wherever this runs: the permissions below mean something
        info.external_attr = 0o644 << 16
        z.writestr(info, data, compresslevel=9)

    os.makedirs('dist', exist_ok=True)
    for old in glob.glob(os.path.join('dist', f'cookiecutter-{version}-*.zip')):
        os.remove(old)

    for target, m in (('chrome', chrome), ('firefox', firefox)):
        out = f'dist/cookiecutter-{version}-{target}.zip'
        with zipfile.ZipFile(out, 'w') as z:
            add(z, 'manifest.json', json.dumps(m, indent=4, ensure_ascii=False).encode('utf-8') + b'\n')
            for name in names:
                with open(name, 'rb') as fh:
                    data = fh.read()
                if name.endswith(TEXT):
                    data = data.replace(b'\r\n', b'\n')
                add(z, name, data)
        print(f'Wrote {out}  ({len(names) + 1} files, {os.path.getsize(out) // 1024} KB)')
    print(f"Version {version}, entries stamped {time.strftime('%Y-%m-%d %H:%M:%S UTC', t)}")


def main():
    os.chdir(ROOT)
    manifest, locales = check()
    build(manifest)
    print('Locales: ' + ' '.join(locales))
    return 0


if __name__ == '__main__':
    sys.exit(main())
