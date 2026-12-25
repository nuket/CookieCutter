#!/usr/bin/env python3
"""
Redraw the screenshots of the side panel:

    ui.png             the README's picture of the panel
    promo/panel.png    the panel inside the promo marquee (make-promo.py)

They are the real side panel, drawn by headless Firefox against the test
suite's stubbed browser API (test/harness) and filled with the sample data
in screenshot-page.js, so they can be redrawn whenever the panel changes.
Needs nothing beyond Python 3 and Firefox.

    python3 promo/make-screenshots.py [--firefox PATH]

Text is set in the system's own UI font, so a picture made on Windows and
one made on Linux differ in their lettering.
"""

import argparse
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

# The same picture on any machine: light colours, and one device pixel per
# CSS pixel.
PREFS = {
    'layout.css.prefers-color-scheme.content-override': 1,
    'ui.systemUsesDarkTheme': 0,
    'layout.css.devPixelsPerPx': '"1"',
}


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
        server.shutdown()
        return 1 if failed else 0
    finally:
        shutil.rmtree(work, ignore_errors=True)


if __name__ == '__main__':
    sys.exit(main())
