#!/usr/bin/env python3
"""
Photograph the side panel at work in real browsers:

    promo/panel-firefox.png    in the Firefox sidebar, under Firefox's own title bar (so it is taller)
    promo/panel-edge.png       in Microsoft Edge
    promo/panel-brave.png      in Brave

make-promo.py puts each of them into a promo marquee.

Each browser is started headless with a throwaway profile, so nothing here
touches the cookies of a profile in use. The packaged extension from dist/
is loaded into it (run package.py first) and started, a random handful of
well-known websites is opened in background tabs to give it cookies to
work on, and the tabs are closed again. The picture is taken once that
burst of events has travelled to the middle of the events chart.

    python3 promo/capture-panels.py                  all three
    python3 promo/capture-panels.py firefox brave    some of them
    python3 promo/capture-panels.py --seed 7         the same websites again

In Firefox the picture is of the real sidebar. In Edge and Brave it is the
panel's page drawn by that browser at side panel size: a headless browser
has no side panel to open, and the page is the same one.

Needs nothing beyond Python 3 and the browsers themselves.
"""

import argparse
import base64
import json
import os
import random
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import time
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, 'test'))

from run import find_firefox
from real_firefox import Marionette, free_port, in_panel

WIDTH, HEIGHT = 414, 700     # the panel, in CSS pixels
SITES_PER_RUN = 10
OPEN_EVERY    = 1.5          # seconds between one website and the next, so the burst is a band, not one spike
LOAD_SECONDS  = 8            # how long the last of them gets to load and set its cookies
MIDDLE_AGE    = 30           # the chart shows 60 seconds, so its middle is 30 seconds ago

# Well-known sites of the kinds people visit every day. A run picks a few.
SITES = [
    'https://www.bbc.com/', 'https://edition.cnn.com/', 'https://www.theguardian.com/', 'https://www.nytimes.com/',
    'https://www.reuters.com/', 'https://www.spiegel.de/', 'https://www.lemonde.fr/', 'https://elpais.com/',
    'https://www.ebay.com/', 'https://www.amazon.com/', 'https://www.etsy.com/', 'https://www.ikea.com/',
    'https://www.booking.com/', 'https://www.tripadvisor.com/', 'https://www.imdb.com/', 'https://www.rottentomatoes.com/',
    'https://stackoverflow.com/', 'https://github.com/', 'https://www.reddit.com/', 'https://www.wikipedia.org/',
    'https://weather.com/', 'https://www.accuweather.com/', 'https://www.espn.com/', 'https://www.wired.com/',
    'https://www.theverge.com/', 'https://techcrunch.com/', 'https://www.forbes.com/', 'https://www.bloomberg.com/',
    'https://www.yahoo.com/', 'https://www.msn.com/', 'https://www.twitch.tv/', 'https://vimeo.com/',
    'https://soundcloud.com/', 'https://medium.com/', 'https://www.quora.com/', 'https://www.goodreads.com/',
    'https://www.allrecipes.com/', 'https://www.nationalgeographic.com/', 'https://www.nasa.gov/', 'https://www.ted.com/',
]

CHROMIUM = {
    'edge': [r'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe',
             r'C:\Program Files\Microsoft\Edge\Application\msedge.exe',
             '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', 'microsoft-edge'],
    'brave': [os.path.expandvars(r'%LOCALAPPDATA%\BraveSoftware\Brave-Browser\Application\brave.exe'),
              r'C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe',
              '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', 'brave-browser'],
}


# ---- what runs inside the panel's page ----
# Each is the body of an async function with `api` (the extension API), `$`
# and `sleep` in scope; `arg` is the one value handed in from here.

START = '''
    // A new installation opens with its splash: past that, to the first-run
    // card. Recorded as seen rather than clicked away, since Continue would
    // move the panel out of this tab.
    for (let i = 0; i < 50 && !$('#splash').open && $('#first-run').hidden; i++) await sleep(100);
    await api.storage.local.set({ splashSeen: true });
    for (let i = 0; i < 50 && $('#first-run').hidden; i++) await sleep(100);
    if (!$('#first-run').hidden) $('#start').click();
    await sleep(300);
    return (await api.storage.local.get('startedAt')).startedAt;
'''

OPEN_SITES = '''
    const ids = [];
    for (const url of arg.urls) {
        ids.push((await api.tabs.create({ url, active: false })).id);
        await sleep(arg.every * 1000);
    }
    return ids;
'''

CLOSE_SITES = '''
    await api.tabs.remove(arg);
'''

# How many events the chart holds, and how long ago their middle was.
BURST = '''
    const { chartData = {}, stats = {} } = await api.storage.local.get(['chartData', 'stats']);
    const now = Date.now() / 1000;
    let events = 0, sum = 0;
    for (const [sec, b] of Object.entries(chartData)) {
        const age = now - Number(sec), n = b.added + b.updated + b.removed;
        if (age > 60) continue;
        events += n;
        sum += n * age;
    }
    return { events, age: events ? sum / events : null, stats };
'''

# The list as the picture shows it: Recently Modified alone, its most recent
# domain open, and a slim scrollbar where the system's would be a wide one.
# `d` is the panel's document; this one also runs as a Firefox frame script.
TIDY = '''
    d.getElementById('collapse-all').click();
    d.querySelector('.group[data-id="recent"] > .group-header')?.click();
    d.querySelector('.group[data-id="recent"] .domain-subgroup .group-header')?.click();
    d.getElementById('cookie-list').style.scrollbarWidth = 'thin';
'''


def wait_for_the_middle(burst):
    """Poll burst() until the events' middle is half-way across the chart."""
    seen = {'events': 0, 'age': None, 'stats': {}}
    deadline = time.time() + 75
    while time.time() < deadline:
        seen = burst()
        if seen['events'] and seen['age'] >= MIDDLE_AGE:
            break
        time.sleep(1)
    return seen


# --------------------------------------------------------------------------
# Firefox, over Marionette
# --------------------------------------------------------------------------

def capture_firefox(exe, ext, urls, dest):
    profile = tempfile.mkdtemp(prefix='cookiecutter-firefox-')
    mport = free_port()
    with open(os.path.join(profile, 'user.js'), 'w') as f:
        f.write('\n'.join([
            f'user_pref("marionette.port", {mport});',
            'user_pref("browser.shell.checkDefaultBrowser", false);',
            'user_pref("browser.aboutwelcome.enabled", false);',
            'user_pref("startup.homepage_welcome_url", "");',
            'user_pref("browser.startup.homepage_override.mstone", "ignore");',
            'user_pref("datareporting.policy.dataSubmissionEnabled", false);',
            'user_pref("app.update.enabled", false);',
            # The same picture on any machine: light colours, one device pixel per CSS pixel.
            'user_pref("layout.css.prefers-color-scheme.content-override", 1);',
            'user_pref("ui.systemUsesDarkTheme", 0);',
            'user_pref("layout.css.devPixelsPerPx", "1");',
        ]) + '\n')
    env = {**os.environ, 'MOZ_CRASHREPORTER_DISABLE': '1', 'MOZ_REMOTE_ALLOW_SYSTEM_ACCESS': '1'}
    fx = subprocess.Popen([exe, '--headless', '--no-remote', '--profile', profile, '--marionette',
                           '--remote-allow-system-access', '--width', '1280', '--height', '900'],
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env)
    m = None
    try:
        m = Marionette(mport)
        session = m.cmd('WebDriver:NewSession', capabilities={'alwaysMatch': {}})
        m.cmd('WebDriver:SetTimeouts', script=60000, pageLoad=30000)
        print('  Firefox', session.get('capabilities', {}).get('browserVersion', '?'))

        first_tab = m.cmd('WebDriver:GetWindowHandle')
        addon_id  = m.cmd('Addon:Install', path=ext, temporary=True)
        host      = m.js('return WebExtensionPolicy.getByID(arguments[0]).mozExtensionHostname;', addon_id, chrome=True)
        panel_url = f'moz-extension://{host}/side-panel.html'
        time.sleep(2.5)

        # A new installation opens its panel in a tab: that tab is where the
        # extension API is within reach.
        panel_tab = None
        for handle in m.cmd('WebDriver:GetWindowHandles'):
            m.cmd('WebDriver:SwitchToWindow', handle=handle)
            if m.cmd('WebDriver:GetCurrentURL') == panel_url:
                panel_tab = handle
        if panel_tab is None:
            m.cmd('WebDriver:SwitchToWindow', handle=first_tab)
            m.cmd('WebDriver:Navigate', url=panel_url)
            panel_tab = first_tab
        m.cmd('WebDriver:SwitchToWindow', handle=panel_tab)

        def panel(body, arg=None):
            return m.js(in_panel('const api = b, arg = arguments[0];' + body), arg, wait=True)

        panel(START)

        # The sidebar, with the panel at the size it has in the other
        # browsers. Firefox's title bar comes on top of that, so this picture
        # is the taller one. The window is sized until the panel fits.
        m.js('''
            const done = arguments[arguments.length - 1];
            (async () => {
                const win = Services.wm.getMostRecentWindow('navigator:browser');
                const id  = arguments[0].toLowerCase().replace(/[^a-z0-9_-]/g, '_') + '-sidebar-action';
                await (win.SidebarController ?? win.SidebarUI).show(id);
                win.document.getElementById('sidebar-box').style.width = arguments[1] + 'px';
                const panel = win.document.getElementById('sidebar');
                for (let i = 0; i < 3; i++) {
                    await new Promise(r => win.setTimeout(r, 300));
                    const off = arguments[2] - panel.getBoundingClientRect().height;
                    if (Math.abs(off) < 1) break;
                    win.resizeTo(win.outerWidth, win.outerHeight + off);
                }
            })().then(done, e => done({ error: String(e) }));
        ''', addon_id, WIDTH, HEIGHT, chrome=True, wait=True)

        ids = panel(OPEN_SITES, {'urls': urls, 'every': OPEN_EVERY})
        time.sleep(LOAD_SECONDS)
        panel(CLOSE_SITES, ids)
        seen = wait_for_the_middle(lambda: panel(BURST))

        shot = m.js('''
            const done = arguments[arguments.length - 1];
            (async () => {
                const win   = Services.wm.getMostRecentWindow('navigator:browser');
                const box   = win.document.getElementById('sidebar-box');
                const inner = win.document.getElementById('sidebar').contentDocument.getElementById('webext-panels-browser');
                inner.messageManager.loadFrameScript('data:application/javascript;charset=utf-8,'
                    + encodeURIComponent('{ const d = content.document;' + arguments[0] + '}'), false);
                await new Promise(r => win.setTimeout(r, 1200));
                const r   = box.getBoundingClientRect();
                const bmp = await win.browsingContext.currentWindowGlobal.drawSnapshot(
                    new win.DOMRect(r.x, r.y, r.width, r.height), 1, 'white');
                const c = win.document.createElementNS('http://www.w3.org/1999/xhtml', 'canvas');
                c.width = bmp.width; c.height = bmp.height;
                c.getContext('2d').drawImage(bmp, 0, 0);
                return c.toDataURL();
            })().then(done, e => done({ error: String(e) }));
        ''', TIDY, chrome=True, wait=True)
        if isinstance(shot, dict):
            raise RuntimeError(shot.get('error', 'no picture'))
        with open(dest, 'wb') as f:
            f.write(base64.b64decode(shot.split(',', 1)[1]))
        return seen
    finally:
        if m:
            try:
                m.cmd('Marionette:Quit')
            except Exception:
                pass
        try:
            fx.wait(timeout=15)
        except subprocess.TimeoutExpired:
            fx.kill()
        time.sleep(1)
        shutil.rmtree(profile, ignore_errors=True)


# --------------------------------------------------------------------------
# Edge and Brave, over the DevTools protocol
# --------------------------------------------------------------------------

class WebSocket:
    """Just enough of a WebSocket client for the DevTools protocol: text messages."""

    def __init__(self, host, port, path):
        self.sock = socket.create_connection((host, port), timeout=60)
        key = base64.b64encode(os.urandom(16)).decode()
        self.sock.sendall((f'GET {path} HTTP/1.1\r\nHost: {host}:{port}\r\nUpgrade: websocket\r\n'
                           f'Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n').encode())
        head = b''
        while not head.endswith(b'\r\n\r\n'):
            head += self._read(1)
        if b' 101 ' not in head.split(b'\r\n')[0]:
            raise RuntimeError('the browser refused the debugging connection: ' + head.split(b'\r\n')[0].decode())

    def _read(self, n):
        data = b''
        while len(data) < n:
            chunk = self.sock.recv(n - len(data))
            if not chunk:
                raise RuntimeError('the browser closed the debugging connection')
            data += chunk
        return data

    def _frame(self, opcode, data):
        n = len(data)
        size = bytes([0x80 | n]) if n < 126 else bytes([0x80 | 126]) + struct.pack('>H', n) if n < 65536 \
            else bytes([0x80 | 127]) + struct.pack('>Q', n)
        mask = os.urandom(4)
        self.sock.sendall(bytes([0x80 | opcode]) + size + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

    def send(self, text):
        self._frame(1, text.encode())

    def recv(self):
        message = b''
        while True:
            first, second = self._read(2)
            n = second & 0x7f
            if n == 126:
                n = struct.unpack('>H', self._read(2))[0]
            elif n == 127:
                n = struct.unpack('>Q', self._read(8))[0]
            data, opcode = self._read(n), first & 0x0f
            if opcode == 9:            # ping
                self._frame(10, data)
            elif opcode == 8:
                raise RuntimeError('the browser closed the debugging connection')
            elif opcode in (0, 1, 2):
                message += data
                if first & 0x80:
                    return message.decode()


class Chromium:
    def __init__(self, exe, profile, ext):
        self.proc = subprocess.Popen(
            [exe, '--headless=new', f'--user-data-dir={profile}', '--remote-debugging-port=0', f'--load-extension={ext}',
             # Recent Chrome-family browsers ignore --load-extension unless told otherwise.
             '--disable-features=DisableLoadExtensionCommandLineSwitch',
             '--no-first-run', '--no-default-browser-check', '--window-size=1280,900'],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        port_file = os.path.join(profile, 'DevToolsActivePort')
        deadline = time.time() + 30
        while not (os.path.exists(port_file) and len(open(port_file).read().split()) >= 2):
            if time.time() > deadline:
                raise RuntimeError('the browser did not open its debugging port')
            time.sleep(0.2)
        port, path = open(port_file).read().split()[:2]
        self.ws = WebSocket('127.0.0.1', int(port), path)
        self.count = 0

    def cmd(self, method, session=None, **params):
        self.count += 1
        message = {'id': self.count, 'method': method, 'params': params}
        if session:
            message['sessionId'] = session
        self.ws.send(json.dumps(message))
        while True:
            reply = json.loads(self.ws.recv())
            if reply.get('id') == self.count:
                if 'error' in reply:
                    raise RuntimeError(f"{method}: {reply['error'].get('message')}")
                return reply['result']

    def close(self):
        try:
            self.cmd('Browser.close')
        except Exception:
            pass
        try:
            self.proc.wait(timeout=15)
        except subprocess.TimeoutExpired:
            self.proc.kill()


def capture_chromium(exe, ext, urls, dest):
    profile = tempfile.mkdtemp(prefix='cookiecutter-chromium-')
    browser = None
    try:
        browser = Chromium(exe, profile, ext)
        print('  ' + browser.cmd('Browser.getVersion')['product'])

        # A new installation opens its panel in a tab.
        page = None
        deadline = time.time() + 20
        while page is None and time.time() < deadline:
            time.sleep(0.5)
            page = next((t for t in browser.cmd('Target.getTargets')['targetInfos']
                         if t['type'] == 'page' and t['url'].endswith('/side-panel.html')), None)
        if page is None:
            raise RuntimeError('the extension did not open its panel: was it loaded?')
        # The browser's own start page makes cookie events too (Edge's loads
        # a news feed): only the websites below should.
        for other in browser.cmd('Target.getTargets')['targetInfos']:
            if other['type'] == 'page' and other['targetId'] != page['targetId']:
                browser.cmd('Target.closeTarget', targetId=other['targetId'])
        browser.cmd('Target.activateTarget', targetId=page['targetId'])
        session = browser.cmd('Target.attachToTarget', targetId=page['targetId'], flatten=True)['sessionId']
        browser.cmd('Emulation.setDeviceMetricsOverride', session, width=WIDTH, height=HEIGHT, deviceScaleFactor=1, mobile=False)
        browser.cmd('Emulation.setEmulatedMedia', session, features=[{'name': 'prefers-color-scheme', 'value': 'light'}])

        def panel(body, arg=None):
            result = browser.cmd('Runtime.evaluate', session, awaitPromise=True, returnByValue=True, expression=f'''
                (async () => {{
                    const api = chrome, arg = {json.dumps(arg)}, d = document;
                    const $ = (s) => document.querySelector(s);
                    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
                    {body}
                }})()''')
            if 'exceptionDetails' in result:
                raise RuntimeError(str(result['exceptionDetails'].get('exception', {}).get('description', result['exceptionDetails'])))
            return result['result'].get('value')

        panel(START)
        ids = panel(OPEN_SITES, {'urls': urls, 'every': OPEN_EVERY})
        time.sleep(LOAD_SECONDS)
        panel(CLOSE_SITES, ids)
        seen = wait_for_the_middle(lambda: panel(BURST))
        panel(TIDY)
        time.sleep(1.2)
        shot = browser.cmd('Page.captureScreenshot', session, format='png')
        with open(dest, 'wb') as f:
            f.write(base64.b64decode(shot['data']))
        return seen
    finally:
        if browser:
            browser.close()
        time.sleep(1)
        shutil.rmtree(profile, ignore_errors=True)


# --------------------------------------------------------------------------

def find_chromium(name):
    return next((shutil.which(p) or (p if os.path.isfile(p) else None) for p in CHROMIUM[name]
                 if shutil.which(p) or os.path.isfile(p)), None)


def unpack(target, into):
    """The packaged extension for `target` (chrome or firefox), unzipped."""
    manifest = json.load(open(os.path.join(ROOT, 'manifest.json'), encoding='utf-8'))
    built = os.path.join(ROOT, 'dist', f"cookiecutter-{manifest['version']}-{target}.zip")
    if not os.path.isfile(built):
        sys.exit(f'{os.path.relpath(built, ROOT)} not found: run package.py first')
    out = os.path.join(into, target)
    with zipfile.ZipFile(built) as z:
        z.extractall(out)
    return out


def main():
    ap = argparse.ArgumentParser(description='Photograph the side panel at work in Firefox, Edge and Brave.')
    ap.add_argument('browsers', nargs='*', help='firefox, edge, brave (default: all three)')
    ap.add_argument('--seed', type=int, default=None, help='choose the same websites as an earlier run')
    args = ap.parse_args()
    wanted = args.browsers or ['firefox', 'edge', 'brave']
    unknown = [b for b in wanted if b not in ('firefox', 'edge', 'brave')]
    if unknown:
        sys.exit(f'unknown browser(s): {", ".join(unknown)}')

    seed = args.seed if args.seed is not None else random.randrange(10000)
    print(f'seed {seed}')
    work = tempfile.mkdtemp(prefix='cookiecutter-ext-')
    failed = False
    try:
        for i, name in enumerate(wanted):
            exe = find_firefox('firefox') if name == 'firefox' else find_chromium(name)
            if not exe:
                print(f'{name}: not installed here, skipped')
                failed = True
                continue
            # Each browser gets its own draw, so the three pictures differ.
            urls = random.Random(f'{seed}/{name}').sample(SITES, SITES_PER_RUN)
            dest = os.path.join(HERE, f'panel-{name}.png')
            print(f'{name}: ' + ' '.join(u.split('//')[1].strip('/') for u in urls))
            try:
                ext  = unpack('firefox' if name == 'firefox' else 'chrome', work)
                seen = (capture_firefox if name == 'firefox' else capture_chromium)(exe, ext, urls, dest)
            except Exception as e:
                print(f'  FAILED: {e}')
                failed = True
                continue
            age = '-' if seen['age'] is None else f"{seen['age']:.0f}s"
            print(f"  {os.path.relpath(dest, ROOT)}  {seen['events']} events in the chart, their middle {age} ago  {seen['stats']}")
    finally:
        shutil.rmtree(work, ignore_errors=True)
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
