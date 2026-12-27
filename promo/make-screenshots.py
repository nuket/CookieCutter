#!/usr/bin/env python3
"""
Redraw the screenshots of the side panel:

    ui.png             the whole panel
    ui-1-activity.png  ui.png cut in three for the README: the counters and
    ui-2-settings.png  the chart, Settings, and the cookie list
    ui-3-cookies.png
    ui-key-added.png   the chart's key: the square the panel draws beside
    ui-key-updated.png each of three counters, in that series' colour and
    ui-key-removed.png fill
    promo/panel.png    the panel inside the promo marquee (make-promo.py)

They are the real side panel, drawn by headless Firefox against the test
suite's stubbed browser API (test/harness) and filled with the sample data
in screenshot-page.js, so they can be redrawn whenever the panel changes.
Needs Firefox, and Pillow to cut ui.png up.

    python3 promo/make-screenshots.py [--firefox PATH]

Text is set in the system's own UI font, so a picture made on Windows and
one made on Linux differ in their lettering.
"""

import argparse
import base64
import os
import shutil
import subprocess
import sys
import threading

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, 'test'))

from run import HOLD_SECONDS, RUNTIME, TESTDIR, Server, build_page, find_firefox, scratch_base

# name: (window, where the picture goes). The promo panel is just wide
# enough for each setting to fit on its line in Noto Sans, and just tall
# enough for the list to scroll inside the panel with Settings open.
SHOTS = {
    'ui':    ('420x900', os.path.join(ROOT, 'ui.png')),
    'panel': ('420x716', os.path.join(HERE, 'panel.png')),
}

# ui.png is cut where the page says Settings and the list begin. Each of
# those begins with a border line and at least 6px of padding. The piece
# above keeps the line and some of the padding under it: beneath the chart
# that line is the zero line the bars stand on.
PIECES = ['ui-1-activity.png', 'ui-2-settings.png', 'ui-3-cookies.png']
BELOW  = 1 + 5
KEYS   = ['added', 'updated', 'removed']

# The same picture on any machine: light colours, and one device pixel per
# CSS pixel.
PREFS = {
    'layout.css.prefers-color-scheme.content-override': 1,
    'ui.systemUsesDarkTheme': 0,
    'layout.css.devPixelsPerPx': '"1"',
}


def cut_up(shot, lines):
    """Cut the picture of the whole panel into PIECES, at the places the page reported."""
    from PIL import Image
    whole = Image.open(shot)
    parts = next((l.split()[2:] for l in lines if l.startswith('NOTE parts ')), None)
    if not parts or len(parts) != len(PIECES) - 1:
        return 'the page did not say where its parts begin'
    edges = [0, *map(int, parts), whole.height]
    if edges != sorted(set(edges)):
        return f'the parts do not fit the picture: {edges}'
    for name, top, bottom in zip(PIECES, edges, edges[1:]):
        bottom = bottom + BELOW if bottom < whole.height else bottom
        whole.crop((0, top, whole.width, bottom)).save(os.path.join(ROOT, name), optimize=True)
        print(f'{name}  {whole.width}x{bottom - top}')


def save_keys(lines):
    """Save the squares of the chart's key, which the page sent as it drew them."""
    drawn = dict(l.split()[2:4] for l in lines if l.startswith('NOTE key ') and len(l.split()) == 4)
    if sorted(drawn) != sorted(KEYS):
        return f'the page sent the key for {sorted(drawn) or "nothing"}'
    for series in KEYS:
        name = f'ui-key-{series}.png'
        with open(os.path.join(ROOT, name), 'wb') as f:
            f.write(base64.b64decode(drawn[series].split(',', 1)[1]))
        print(name)


def main():
    ap = argparse.ArgumentParser(description='Redraw the side panel screenshots.')
    ap.add_argument('--firefox', default=os.environ.get('FIREFOX', 'firefox'), help='Firefox executable')
    args = ap.parse_args()
    firefox = find_firefox(args.firefox)
    if not firefox:
        sys.exit(f'{args.firefox} not found; set --firefox or FIREFOX')

    work = os.path.join(scratch_base(firefox) + '-shots', str(os.getpid()))
    site = os.path.join(work, 'site')
    os.makedirs(site)
    try:
        for item in RUNTIME:
            src = os.path.join(ROOT, item)
            (shutil.copytree if os.path.isdir(src) else shutil.copy)(src, os.path.join(site, item))
        for item in ('assert.js', 'stub.js'):
            shutil.copy(os.path.join(TESTDIR, 'harness', item), site)
        page = open(os.path.join(HERE, 'screenshot-page.js'), encoding='utf-8').read()

        server = Server(site)
        threading.Thread(target=server.serve_forever, daemon=True).start()

        failed = False
        for name, (window, dest) in SHOTS.items():
            shutil.copy(os.path.join(HERE, 'screenshot-page.js'), os.path.join(site, name + '.test.js'))
            build_page(site, name, page)
            profile = os.path.join(work, 'profile-' + name)
            os.makedirs(profile)
            with open(os.path.join(profile, 'user.js'), 'w') as f:
                f.writelines(f'user_pref("{key}", {str(value).lower()});\n' for key, value in PREFS.items())
            shot = os.path.join(work, name + '.png')
            server.begin_test()
            subprocess.run([firefox, '--headless', '--no-remote', '--profile', profile,
                            '--window-size=' + window.replace('x', ','), '--screenshot', shot,
                            f'http://127.0.0.1:{server.port}/{name}.html'],
                           capture_output=True, timeout=HOLD_SECONDS + 60,
                           env={**os.environ, 'MOZ_CRASHREPORTER_DISABLE': '1'})
            with server.lock:
                lines = list(server.lines)
            problems = [l for l in lines if l.startswith('FAIL ')]
            if problems or not any(l.startswith('DONE ') for l in lines) or not os.path.exists(shot):
                failed = True
                print(f'{name}: not drawn' + ''.join(f'\n    {p}' for p in problems))
                continue
            shutil.copy(shot, dest)
            print(f'{os.path.relpath(dest, ROOT)}  {window}  {os.path.getsize(dest) // 1024} KB')
            if name == 'ui':
                for problem in filter(None, [cut_up(shot, lines), save_keys(lines)]):
                    failed = True
                    print(f'{name}: {problem}')
        server.shutdown()
        return 1 if failed else 0
    finally:
        shutil.rmtree(work, ignore_errors=True)


if __name__ == '__main__':
    sys.exit(main())
