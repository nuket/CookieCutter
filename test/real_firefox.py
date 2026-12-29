#!/usr/bin/env python3
# --------------------------------------------------------------------------
# CookieCutter against a real Firefox
# --------------------------------------------------------------------------
#
# run.py tests the extension's own logic against a stubbed browser API. This
# script checks what a stub cannot: the extension installed in a real
# headless Firefox, with a real page setting real cookies. It is driven over
# Marionette (Firefox's built-in remote protocol), so it needs nothing beyond
# Python 3 and Firefox.
#
#   python3 test/real_firefox.py           run it (about a minute)
#   python3 test/real_firefox.py --keep    keep the scratch profile and site
#
# It is not part of run.py: it is slower, and it waits fixed times for the
# browser to act, so a heavily loaded machine can fail it without a bug.
#
# What it covers:
#   - a new installation opens the panel in a tab, flags the toolbar button
#     and changes no cookie, old or new, until Start is clicked
#   - a new installation opens with the splash; Continue, really clicked,
#     opens the sidebar on the panel and closes the tab
#   - the first-run card counts what the jar holds; Start cuts it
#   - a cookie set and deleted at once stays deleted; one re-set as a session
#     cookie keeps its new value; a tight loop is not counted double
#   - a lowered limit waits for Apply, then cuts the jar and the list follows
#   - cookies in a container tab are cut, keep their stamps and are listed

import argparse
import functools
import http.server
import json
import os
import shutil
import socket
import subprocess
import sys
import threading
import time

from run import ROOT, RUNTIME, find_firefox, scratch_base

YEAR = 31536000
DAY  = 86400


def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


# ---- Marionette client ----
# Messages are "<length>:<json>"; a command is [0, id, name, params] and its
# reply [1, id, error, result].
class Marionette:
    def __init__(self, port, timeout=60):
        deadline = time.time() + timeout
        while True:
            try:
                self.sock = socket.create_connection(('127.0.0.1', port), timeout=5)
                break
            except OSError:
                if time.time() > deadline:
                    raise
                time.sleep(0.3)
        self.sock.settimeout(60)
        self.count = 0
        self._recv()   # the server's hello

    def _recv(self):
        head = b''
        while not head.endswith(b':'):
            ch = self.sock.recv(1)
            if not ch:
                raise RuntimeError('marionette closed the connection')
            head += ch
        size, data = int(head[:-1]), b''
        while len(data) < size:
            data += self.sock.recv(size - len(data))
        return json.loads(data)

    def cmd(self, name, **params):
        self.count += 1
        body = json.dumps([0, self.count, name, params]).encode()
        self.sock.sendall(str(len(body)).encode() + b':' + body)
        while True:
            reply = self._recv()
            if reply[0] == 1 and reply[1] == self.count:
                if reply[2]:
                    raise RuntimeError(f'{name}: {reply[2]}')
                result = reply[3]
                return result.get('value', result) if isinstance(result, dict) else result

    # Run a script in the current tab; with chrome=True, in the browser itself.
    def js(self, script, *args, chrome=False, wait=False):
        if chrome:
            self.cmd('Marionette:SetContext', value='chrome')
        try:
            return self.cmd('WebDriver:ExecuteAsyncScript' if wait else 'WebDriver:ExecuteScript',
                            script=script, args=list(args))
        finally:
            if chrome:
                self.cmd('Marionette:SetContext', value='content')

    def cookies(self):
        return {c['name']: c for c in self.cmd('WebDriver:GetCookies')}


# A script for the panel page: runs `body` as an async function with `b`
# (the extension's browser API), `$` and `$$`, and hands back what it returns.
def in_panel(body):
    return '''
        const done = arguments[arguments.length - 1];
        const b  = window.wrappedJSObject?.browser ?? window.browser;
        const $  = (s) => document.querySelector(s);
        const $$ = (s) => [...document.querySelectorAll(s)];
        const sleep = (ms) => new Promise(r => setTimeout(r, ms));
        (async () => { %s })().then(done, e => done({ error: String(e) }));
    ''' % body


def main():
    ap = argparse.ArgumentParser(description='Run CookieCutter in a real headless Firefox.')
    ap.add_argument('--firefox', default=os.environ.get('FIREFOX', 'firefox'), help='Firefox executable')
    ap.add_argument('--keep', action='store_true', help='keep the scratch directory')
    args = ap.parse_args()
    firefox = find_firefox(args.firefox)
    if not firefox:
        sys.exit(f'{args.firefox} not found; set --firefox or FIREFOX')

    work = os.path.join(scratch_base(firefox) + '-real', str(os.getpid()))
    ext, profile, site = (os.path.join(work, d) for d in ('ext', 'profile', 'site'))
    for d in (ext, profile, os.path.join(site, 'sub')):
        os.makedirs(d)
    for item in RUNTIME:
        src = os.path.join(ROOT, item)
        (shutil.copytree if os.path.isdir(src) else shutil.copy)(src, os.path.join(ext, item))
    for page in ('index.html', 'sub/index.html'):
        with open(os.path.join(site, page), 'w') as f:
            f.write('<!doctype html><title>site</title>ok')

    mport, hport = free_port(), free_port()
    with open(os.path.join(profile, 'user.js'), 'w') as f:
        f.write('\n'.join([
            f'user_pref("marionette.port", {mport});',
            'user_pref("browser.shell.checkDefaultBrowser", false);',
            'user_pref("browser.aboutwelcome.enabled", false);',
            'user_pref("startup.homepage_welcome_url", "");',
            'user_pref("browser.startup.homepage_override.mstone", "ignore");',
            'user_pref("datareporting.policy.dataSubmissionEnabled", false);',
            'user_pref("app.update.enabled", false);',
        ]) + '\n')

    httpd = http.server.ThreadingHTTPServer(('127.0.0.1', hport), functools.partial(QuietHandler, directory=site))
    threading.Thread(target=httpd.serve_forever, daemon=True).start()

    results = []

    def check(name, ok, detail=''):
        results.append(bool(ok))
        print(f'{"PASS" if ok else "FAIL"} {name}' + (f': {detail}' if detail and not ok else ''))

    # A crash must not open a dialog on the desktop; system access lets the
    # script ask the browser for the extension's internal host name.
    env = {**os.environ, 'MOZ_CRASHREPORTER_DISABLE': '1', 'MOZ_REMOTE_ALLOW_SYSTEM_ACCESS': '1'}
    fx = subprocess.Popen([firefox, '--headless', '--no-remote', '--profile', profile, '--marionette',
                           '--remote-allow-system-access'],
                          stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, env=env)
    m = None
    try:
        m = Marionette(mport)
        session = m.cmd('WebDriver:NewSession', capabilities={'alwaysMatch': {'acceptInsecureCerts': True}})
        m.cmd('WebDriver:SetTimeouts', script=30000, pageLoad=30000)
        print('browser: Firefox', session.get('capabilities', {}).get('browserVersion', '?'))

        # ---- cookies that are there before the extension is ----
        origin = f'http://app.test.localhost:{hport}'
        m.cmd('WebDriver:Navigate', url=origin + '/sub/')
        site_tab = m.cmd('WebDriver:GetWindowHandle')
        m.js(f'''
            document.cookie = "oldlong=1; max-age={YEAR}; path=/";
            document.cookie = "oldsess=1; path=/";
        ''')

        addon_id = m.cmd('Addon:Install', path=ext, temporary=True)
        host = m.js('return WebExtensionPolicy.getByID(arguments[0]).mozExtensionHostname;', addon_id, chrome=True)
        panel_url = f'moz-extension://{host}/side-panel.html'
        time.sleep(2.5)

        # ---- a new installation ----
        panel_tab = None
        for handle in m.cmd('WebDriver:GetWindowHandles'):
            if handle == site_tab:
                continue
            m.cmd('WebDriver:SwitchToWindow', handle=handle)
            if m.cmd('WebDriver:GetCurrentURL') == panel_url:
                panel_tab = handle
        check('installing opens the panel in a tab', panel_tab is not None)
        if panel_tab is None:   # carry on regardless: open it ourselves
            m.cmd('WebDriver:SwitchToWindow', handle=site_tab)
            panel_tab = m.cmd('WebDriver:NewWindow', type='tab')['handle']
            m.cmd('WebDriver:SwitchToWindow', handle=panel_tab)
            m.cmd('WebDriver:Navigate', url=panel_url)

        m.cmd('WebDriver:SwitchToWindow', handle=site_tab)
        m.js(f'''
            document.cookie = "base=1; max-age={YEAR}; path=/";
            document.cookie = "dom=1; max-age={YEAR}; path=/; domain=test.localhost";
            document.cookie = "pathy=1; max-age={YEAR}; path=/sub";
            document.cookie = "short=1; max-age=3600; path=/";
            document.cookie = "sess=1; path=/";
        ''')
        time.sleep(3)
        now, jar = time.time(), m.cookies()
        long_names = ['oldlong', 'base', 'dom', 'pathy']
        check('while waiting, no cookie is cut: neither one from before the install nor a new one',
              all(n in jar and jar[n].get('expiry', 0) - now > 300 * DAY for n in long_names),
              str({n: round((jar[n].get('expiry', 0) - now) / DAY) if n in jar else None for n in long_names}))

        m.cmd('WebDriver:SwitchToWindow', handle=panel_tab)
        time.sleep(2)
        splash = m.js(in_panel('''
            const s = $('#splash');
            return { open: s.open, modal: s.matches(':modal'), focus: document.activeElement.id };
        '''), wait=True)
        check('a new installation opens with the splash', splash == {'open': True, 'modal': True, 'focus': 'splash-continue'}, str(splash))

        # Continue, clicked the way a user clicks it: Firefox opens a sidebar
        # for nothing less, and a click() from a script would be refused.
        button = m.cmd('WebDriver:FindElement', using='css selector', value='#splash-continue')
        try:
            m.cmd('WebDriver:ElementClick', id=next(iter(button.values())))
        except RuntimeError:
            pass   # the tab can close under the click
        time.sleep(2.5)
        m.cmd('WebDriver:SwitchToWindow', handle=site_tab)
        sidebar = m.js('''
            const win   = Services.wm.getMostRecentWindow('navigator:browser');
            const bar   = win.SidebarController ?? win.SidebarUI;
            const inner = bar.browser?.contentDocument?.getElementById('webext-panels-browser');
            const found = { open: bar.isOpen, ours: bar.currentID === arguments[0], url: inner?.currentURI?.spec ?? null };
            bar.hide();   // the rest is driven from a tab, as before
            return found;
        ''', ''.join(c if c.isalnum() or c in '_-' else '_' for c in addon_id.lower()) + '-sidebar-action', chrome=True)
        tab_closed = panel_tab not in m.cmd('WebDriver:GetWindowHandles')
        check('Continue opens the sidebar on the panel and closes the tab',
              sidebar == {'open': True, 'ours': True, 'url': panel_url} and tab_closed, f'{sidebar}, tab closed: {tab_closed}')
        if tab_closed:
            panel_tab = m.cmd('WebDriver:NewWindow', type='tab')['handle']
        m.cmd('WebDriver:SwitchToWindow', handle=panel_tab)
        if tab_closed:
            m.cmd('WebDriver:Navigate', url=panel_url)
            time.sleep(2)
        seen = m.js(in_panel('''
            const kept = await b.storage.local.get(['splashSeen', 'startedAt']);
            return { open: $('#splash').open, seen: kept.splashSeen, startedAt: kept.startedAt };
        '''), wait=True)
        check('the splash is not shown again, and nothing has started', seen == {'open': False, 'seen': True, 'startedAt': None}, str(seen))
        first = m.js(in_panel('''
            const all = await b.cookies.getAll({ partitionKey: {} });
            const now = Date.now() / 1000;
            return {
                startedAt: (await b.storage.local.get('startedAt')).startedAt,
                badge:     await b.action.getBadgeText({}),
                access:    $('#perm-banner').hidden,
                card:      !$('#first-run').hidden,
                rows:      $$('#first-run-impact li').map(li => [li.querySelector('.impact-text').textContent, li.querySelector('.group-count').textContent]),
                over:      all.filter(c => c.expirationDate > now + 14 * 86400).length,
                sessions:  all.filter(c => !c.expirationDate).length,
                version:   $('#version').textContent,
            };
        '''), wait=True)
        pointed = m.js(in_panel('''
            const where = () => [$$('.setting-row.pointed').map(r => r.querySelector('input[type="number"]').id), document.activeElement.id];
            const links = $$('#first-run-impact .link');
            links[0].click(); await sleep(100);
            const days = where();
            links[1].click(); await sleep(100);
            return { texts: links.map(l => l.textContent), days, hours: where() };
        '''), wait=True)
        print('extension:', first.get('version'), first.get('error', ''))
        check('it records that it is waiting and flags the toolbar button',
              first.get('startedAt') is None and first.get('badge') == '!', str(first))
        check('the panel has access to cookies and shows the first-run card', first.get('access') and first.get('card'), str(first))
        check('the card counts what starting would do',
              first.get('rows') == [['Persistent cookies to shorten expiry to 14 days', str(first.get('over'))],
                                    ['Session cookies to delete 24 hours after they were last set', str(first.get('sessions'))]]
              and first.get('over') == len(long_names) and first.get('sessions') == 2, str(first))
        check('each "change this" link outlines its row in Settings and puts the cursor in its number',
              pointed == {'texts': ['change this', 'change this'], 'days': [['max-age'], 'max-age'],
                          'hours': [['session-max-age'], 'session-max-age']}, str(pointed))

        # ---- Start ----
        m.js('document.getElementById("start").click();')
        time.sleep(3)
        started = m.js(in_panel('''
            return { startedAt: (await b.storage.local.get('startedAt')).startedAt,
                     badge: await b.action.getBadgeText({}), card: !$('#first-run').hidden };
        '''), wait=True)
        check('Start is recorded, and the card and the badge go',
              isinstance(started.get('startedAt'), (int, float)) and started.get('badge') == '' and not started.get('card'), str(started))
        m.cmd('WebDriver:SwitchToWindow', handle=site_tab)
        now, jar = time.time(), m.cookies()
        check('starting cuts every long cookie to the limit',
              all(13.9 < (jar[n]['expiry'] - now) / DAY <= 14.01 for n in long_names),
              str({n: round((jar[n]['expiry'] - now) / DAY, 2) for n in long_names}))
        check('and leaves short and session cookies as they were',
              'expiry' not in jar['sess'] and 'expiry' not in jar['oldsess'] and jar['short']['expiry'] - now < 3700, str(jar))

        # ---- a site changing a cookie around our write of it ----
        def stats():
            m.cmd('WebDriver:SwitchToWindow', handle=panel_tab)
            try:
                return m.js(in_panel('return (await b.storage.local.get("stats")).stats;'), wait=True)
            finally:
                m.cmd('WebDriver:SwitchToWindow', handle=site_tab)

        before = stats()
        m.js(f'''
            // a cookie-support probe: set long-dated, then deleted
            document.cookie = "probe=1; max-age={YEAR}; path=/";
            document.cookie = "probe=; max-age=0; path=/";
            // long-dated, then at once a session cookie with a new value
            document.cookie = "flip=A; max-age={YEAR}; path=/";
            document.cookie = "flip=B; path=/";
            // a counter rewritten in a tight loop
            for (let i = 0; i < 25; i++) document.cookie = "spin=" + i + "; max-age={YEAR}; path=/";
        ''')
        time.sleep(3)
        now, jar, after = time.time(), m.cookies(), stats()
        check('a cookie set and deleted at once stays deleted', 'probe' not in jar, str(jar.get('probe')))
        check('a cookie re-set as a session cookie keeps its new value and stays a session cookie',
              jar.get('flip', {}).get('value') == 'B' and 'expiry' not in jar.get('flip', {'expiry': 0}), str(jar.get('flip')))
        check('the last write of a tight loop stands, cut to the limit',
              jar.get('spin', {}).get('value') == '24' and (jar['spin']['expiry'] - now) / DAY <= 14.01, str(jar.get('spin')))
        delta = {k: after[k] - before[k] for k in ('added', 'updated', 'removed')}
        check('our own writes are not counted as site activity', delta == {'added': 3, 'updated': 25, 'removed': 1}, str(delta))

        m.js(f'''
            const done = arguments[arguments.length - 1];
            (async () => {{
                for (let i = 0; i < 40; i++) {{
                    document.cookie = "hop" + i + "=1; max-age={YEAR}; path=/";
                    await new Promise(r => setTimeout(r, i % 8));
                    document.cookie = "hop" + i + "=; max-age=0; path=/";
                }}
                done(true);
            }})();
        ''', wait=True)
        time.sleep(3)
        left = sorted(n for n in m.cookies() if n.startswith('hop'))
        check('40 cookies each deleted a few milliseconds after being set all stay deleted', not left, str(left))

        # ---- lowering the limit ----
        m.cmd('WebDriver:SwitchToWindow', handle=panel_tab)
        asked = m.js(in_panel('''
            const field = $('#max-age');
            field.value = '7';
            field.dispatchEvent(new Event('input',  { bubbles: true }));
            field.dispatchEvent(new Event('change', { bubbles: true }));
            await sleep(1500);
            const all = await b.cookies.getAll({ partitionKey: {} });
            const over = all.filter(c => c.expirationDate > Date.now() / 1000 + 7 * 86400).length;
            return { shown: !$('#confirm').hidden, rows: $$('#confirm-impact li').map(li => li.textContent), over,
                     saved: (await b.storage.local.get('maxAgeDays')).maxAgeDays };
        '''), wait=True)
        check('a lowered limit is held back, with the number of cookies it would shorten',
              asked.get('shown') and asked.get('rows') == ['Persistent cookies to shorten expiry to 7 days' + str(asked.get('over'))]
              and asked.get('over', 0) >= 5 and asked.get('saved') is None, str(asked))
        m.js('document.getElementById("confirm-apply").click();')
        time.sleep(3.5)
        applied = m.js(in_panel('''
            const all = await b.cookies.getAll({ partitionKey: {} });
            const days = (exp) => (exp - Date.now() / 1000) / 86400;
            return { saved: (await b.storage.local.get('maxAgeDays')).maxAgeDays, shown: !$('#confirm').hidden,
                     jar:  Math.max(...all.filter(c => c.expirationDate).map(c => days(c.expirationDate))),
                     list: Math.max(...$$('.cookie-expiry').map(e => Number(e.dataset.exp)).filter(Boolean).map(days)) };
        '''), wait=True)
        check('Apply saves it and the jar is cut', applied.get('saved') == 7 and not applied.get('shown')
              and 6.9 < applied.get('jar', 0) <= 7.01, str(applied))
        check('and the list in the panel follows', 6.9 < applied.get('list', 0) <= 7.01, str(applied))

        # ---- a container tab: its cookies live in a store of their own ----
        m.cmd('WebDriver:SwitchToWindow', handle=site_tab)
        known = set(m.cmd('WebDriver:GetWindowHandles'))
        m.js('''
            const tab = gBrowser.addTab(arguments[0], { userContextId: 1,
                triggeringPrincipal: Services.scriptSecurityManager.getSystemPrincipal() });
            gBrowser.selectedTab = tab;
        ''', origin + '/', chrome=True)
        time.sleep(2)
        box_tab = next(h for h in m.cmd('WebDriver:GetWindowHandles') if h not in known)
        m.cmd('WebDriver:SwitchToWindow', handle=box_tab)
        m.js(f'''
            document.cookie = "cont=1; max-age={YEAR}; path=/";
            document.cookie = "contsess=1; path=/";
        ''')
        time.sleep(3)
        # WebDriver's own cookie commands only read the default jar, so the
        # container's is read through the extension.
        m.cmd('WebDriver:SwitchToWindow', handle=panel_tab)
        box = m.js(in_panel('''
            const stamps = async () => Object.keys((await b.storage.local.get('lastSet')).lastSet ?? {}).filter(k => k.startsWith('cont')).length;
            const names  = (list) => list.map(c => c.name).sort();
            const inBox  = await b.cookies.getAll({ storeId: 'firefox-container-1', partitionKey: {} });
            const cont   = inBox.find(c => c.name === 'cont');
            const before = await stamps();
            await b.storage.local.set({ clearOnSleep: true });   // any setting change runs a pass
            await sleep(2500);
            return { box: names(inBox), main: names(await b.cookies.getAll({ partitionKey: {} })).filter(n => n.startsWith('cont')),
                     days: cont ? (cont.expirationDate - Date.now() / 1000) / 86400 : null, before, after: await stamps(),
                     rows: new Set($$('.cookie-name').map(e => e.textContent).filter(n => n.startsWith('cont'))).size };
        '''), wait=True)
        check('a container tab has its own jar, and a cookie set there is cut',
              box.get('box') == ['cont', 'contsess'] and box.get('main') == [] and 6.9 < (box.get('days') or 0) <= 7.01, str(box))
        check('a pass keeps the container cookies\' stamps', box.get('before') == 2 and box.get('after') == 2, str(box))
        check('and the panel lists them', box.get('rows') == 2, str(box))
    finally:
        if m:
            try:
                m.cmd('Marionette:Quit', flags=['eForceQuit'])
            except Exception:
                pass
        try:
            fx.wait(15)
        except Exception:
            fx.kill()
        httpd.shutdown()
        if not args.keep:
            shutil.rmtree(work, ignore_errors=True)

    failed = results.count(False)
    print(f'\n{results.count(True)} checks passed, {failed} failed' + (f'   (scratch kept at {work})' if args.keep else ''))
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
