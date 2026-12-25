#!/usr/bin/env python3
"""
Draw the store screenshots, 1280x800, into dist/:

    store-<version>-1-overview.png     the panel at work
    store-<version>-2-domains.png      By Domain, with its three buttons
    store-<version>-3-first-run.png    the card a new installation shows
    store-<version>-4-confirm.png      the question a lowered limit asks

Each is the real side panel, drawn at full size by headless Firefox from
the sample data in screenshot-page.js, beside a line or two of text in the
style of the promo tiles. The size suits the Chrome Web Store, Edge
Add-ons, and addons.mozilla.org alike. Needs Pillow and Firefox.

    python3 promo/make-store-shots.py [--firefox PATH]
"""

import argparse
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, 'test'))

from run import HOLD_SECONDS, RUNTIME, TESTDIR, Server, build_page, find_firefox, scratch_base


def load(name):
    """A sibling script as a module: their names have hyphens."""
    spec = importlib.util.spec_from_file_location(name.replace('-', '_'), os.path.join(HERE, name + '.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


promo = load('make-promo')
PREFS = load('make-screenshots').PREFS

W, H = 1280, 800
PANEL_W, PANEL_H = 414, 740

# screenshot-page.js is cut at these two places: what a shot adds before the
# panel loads goes ahead of the first, and what it does with the loaded panel
# replaces everything from the second on.
LOAD   = "    await import('./side-panel.js');"
ENDING = '    // Recently Modified alone'

FINISH = '''
    $('#cookie-list').style.scrollbarWidth = 'thin';
    document.activeElement?.blur();
    await tick(600);
    T.done();
})();
'''

# A jar as a new installation finds it: long expiries nobody has cut yet.
UNCUT = '''
    B.cookies.jar.forEach((c, i) => { if (!c.session) c.expirationDate = now / 1000 + [390, 365, 180, 90, 400, 9][i % 6] * day; });
'''

SHOTS = [
    ('1-overview', ['Every cookie, cut to', 'the age you choose'],
     ['Sites ask for up to 400 days. You decide how', 'long their cookies really last.'],
     '', None),
    ('2-domains', ['Leave a site alone,', 'or block it for good'],
     ['Every domain has three buttons: leave alone,', 'block, and delete its cookies now.'],
     '', '''
    $('#settings').open = false;
    $('#collapse-all').click(); await tick(50);
    $('.group[data-id="byDomain"] > .group-header').click(); await tick(50);
'''),
    ('3-first-run', ['Nothing changes', 'until you press Start'],
     ['See how many cookies the settings would', 'touch, and adjust them first if you like.'],
     UNCUT + '    B.storage.local.data.startedAt = null;\n', '''
    $('#collapse-all').click(); await tick(50);
'''),
    ('4-confirm', ['Asks before it cuts', 'what you already have'],
     ['Lower a limit and the panel counts the', 'cookies it would shorten, then waits.'],
     '', '''
    $('#collapse-all').click(); await tick(50);
    $('#max-age').value = 7;
    for (const e of ['input', 'change']) $('#max-age').dispatchEvent(new Event(e));
    await tick(100);
'''),
]


def draw_panel(firefox, work, shot):
    """The panel in the state `shot` describes; returns the picture's path."""
    name, _, _, before, after = shot
    site, profile = os.path.join(work, name, 'site'), os.path.join(work, name, 'profile')
    os.makedirs(site)
    os.makedirs(profile)
    for item in RUNTIME:
        src = os.path.join(ROOT, item)
        (shutil.copytree if os.path.isdir(src) else shutil.copy)(src, os.path.join(site, item))
    for item in ('assert.js', 'stub.js'):
        shutil.copy(os.path.join(TESTDIR, 'harness', item), site)

    with open(os.path.join(HERE, 'screenshot-page.js'), encoding='utf-8') as f:
        page = f.read()
    if page.count(LOAD) != 1 or page.count(ENDING) != 1:
        sys.exit('screenshot-page.js no longer has the two places this script cuts it at')
    if after is not None:
        page = page[:page.index(ENDING)] + after + FINISH
    page = page.replace(LOAD, before + LOAD)
    with open(os.path.join(site, 'shot.test.js'), 'w', encoding='utf-8') as f:
        f.write(page)
    build_page(site, 'shot', page)
    with open(os.path.join(profile, 'user.js'), 'w') as f:
        f.writelines(f'user_pref("{key}", {str(value).lower()});\n' for key, value in PREFS.items())

    server = Server(site)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    out = os.path.join(work, name + '.png')
    try:
        browser = subprocess.Popen([firefox, '--headless', '--no-remote', '--profile', profile,
                                    f'--window-size={PANEL_W},{PANEL_H}', '--screenshot', out,
                                    f'http://127.0.0.1:{server.port}/shot.html'],
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                   env={**os.environ, 'MOZ_CRASHREPORTER_DISABLE': '1'})
        # A page that fails never finishes loading by itself: let it go at
        # once rather than wait out the hold.
        deadline = time.monotonic() + HOLD_SECONDS + 60
        while browser.poll() is None and time.monotonic() < deadline:
            with server.lock:
                if any(l.startswith('FAIL ') for l in server.lines):
                    server.release.set()
            time.sleep(0.1)
        if browser.poll() is None:
            browser.kill()
        browser.wait()
        with server.lock:
            lines = list(server.lines)
    finally:
        server.shutdown()
    if any(l.startswith('FAIL ') for l in lines) or not any(l.startswith('DONE ') for l in lines) or not os.path.exists(out):
        sys.exit(f'{name}: not drawn\n    ' + '\n    '.join(lines))
    return out


def smooth_panel(path, radius=14, scale=4):
    """The panel with rounded corners, the mask drawn large and scaled down
    so that its edge is smooth at this size."""
    p = promo.Image.open(path).convert('RGBA')
    m = promo.Image.new('L', (p.width * scale, p.height * scale), 0)
    promo.ImageDraw.Draw(m).rounded_rectangle((0, 0, m.width - 1, m.height - 1), radius * scale, fill=255)
    p.putalpha(m.resize(p.size, promo.Image.LANCZOS))
    return p


def compose(panel_path, title, text, dest):
    im = promo.background(W, H)
    d  = promo.ImageDraw.Draw(im)
    margin = (H - PANEL_H) // 2

    p = smooth_panel(panel_path)
    promo.paste_with_shadow(im, p, W - p.width - 64, margin)

    x = 80
    layer, pad, (cw, ch) = promo.cookie_layer(84)
    im.alpha_composite(layer, (x - pad, 150 - pad))
    promo.text_line(d, x + cw + 22, 150 + ch // 2 + 11, 'CookieCutter', promo.font(promo.BOLD, 32), promo.TITLE)

    y = 356
    for line in title:
        promo.text_line(d, x, y, line, promo.font(promo.BOLD, 54), promo.TITLE)
        y += 66
    y -= 22
    d.rectangle((x, y, x + 56, y + 3), fill=promo.ACCENT)
    y += 56
    for line in text:
        promo.text_line(d, x, y, line, promo.font(promo.REG, 26), promo.MUTED)
        y += 38
    im.convert('RGB').save(dest, optimize=True)


def main():
    ap = argparse.ArgumentParser(description='Draw the store screenshots.')
    ap.add_argument('--firefox', default=os.environ.get('FIREFOX', 'firefox'), help='Firefox executable')
    args = ap.parse_args()
    firefox = find_firefox(args.firefox)
    if not firefox:
        sys.exit(f'{args.firefox} not found; set --firefox or FIREFOX')
    with open(os.path.join(ROOT, 'manifest.json'), encoding='utf-8') as f:
        version = json.load(f)['version']

    work = os.path.join(scratch_base(firefox) + '-store', str(os.getpid()))
    os.makedirs(work)
    os.makedirs(promo.DIST, exist_ok=True)
    try:
        # Two browsers at a time: enough to halve the wait, light on memory.
        with ThreadPoolExecutor(2) as pool:
            panels = list(pool.map(lambda shot: draw_panel(firefox, work, shot), SHOTS))
        for (name, title, text, *_), panel in zip(SHOTS, panels):
            dest = os.path.join(promo.DIST, f'store-{version}-{name}.png')
            compose(panel, title, text, dest)
            print(f'{os.path.relpath(dest, ROOT)}  {W}x{H}  {os.path.getsize(dest) // 1024} KB')
    finally:
        shutil.rmtree(work, ignore_errors=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())
