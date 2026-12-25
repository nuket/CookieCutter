#!/usr/bin/env python3
# --------------------------------------------------------------------------
# CookieCutter headless test runner
# --------------------------------------------------------------------------
#
# Stages the extension's runtime files and the harness into a scratch site,
# wraps each test/*.test.js in a page, serves it over localhost and loads it
# in headless Firefox with a fresh profile. The page holds its load until
# the test calls T.done(), so Firefox's --screenshot mode doubles as "run
# until finished, then exit". Checks arrive as PASS/FAIL lines on the
# server and are summarised here. Exit status is non-zero on any failure.
#
#   python3 test/run.py              run everything
#   python3 test/run.py sweep race   run a subset (names without .test.js)
#   python3 test/run.py --keep       keep the scratch dir (screenshots, logs)
#   python3 test/run.py --list       list the tests

import argparse
import functools
import http.server
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse

# A Windows console is rarely UTF-8, and the names of checks carry "∞", "✕"
# and "±": print what it can show rather than stop on what it cannot.
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, 'reconfigure'):
        _stream.reconfigure(errors='replace')

ROOT    = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TESTDIR = os.path.join(ROOT, 'test')
RUNTIME = ['manifest.json', 'service-worker.js', 'cookie-utils.js', 'i18n.js',
           'side-panel.html', 'side-panel.js', 'side-panel.css', 'icons', '_locales']
HOLD    = '<img id="hold" src="/slow" alt="" style="display:none">'
HOLD_SECONDS = 60          # a test that never calls done() ends here
DEFAULT_WINDOW = '520x2400'


# ---- finding Firefox ----
# The Windows and macOS installers do not put it on the PATH.
FIREFOX_PATHS = [
    r'C:\Program Files\Mozilla Firefox\firefox.exe',
    r'C:\Program Files (x86)\Mozilla Firefox\firefox.exe',
    '/Applications/Firefox.app/Contents/MacOS/firefox',
]


def find_firefox(name):
    return shutil.which(name) or next((p for p in FIREFOX_PATHS if os.path.isfile(p)), None)


# ---- scratch location ----
# The snap build of Firefox is confined to the home directory, so /tmp is
# invisible to it; its own data directory is the one place guaranteed to work.
def scratch_base(firefox):
    exe = shutil.which(firefox) or firefox
    is_snap = False
    try:
        is_snap = subprocess.run(['snap', 'list', 'firefox'], capture_output=True).returncode == 0 \
            and os.path.realpath(exe).startswith(('/usr/bin', '/snap'))
    except FileNotFoundError:
        pass
    if is_snap:
        return os.path.join(os.path.expanduser('~'), 'snap', 'firefox', 'common', 'cookiecutter-test')
    return os.path.join(tempfile.gettempdir(), 'cookiecutter-test')


# ---- server ----
class Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        url = urllib.parse.urlparse(self.path)
        if url.path == '/log':
            line = urllib.parse.parse_qs(url.query).get('m', [''])[0]
            with self.server.lock:
                self.server.lines.append(line)
            self.send_response(204); self.end_headers(); return
        if url.path == '/slow':
            self.server.release.wait(HOLD_SECONDS)
            self.send_response(404); self.end_headers(); return
        if url.path == '/release':
            self.server.release.set()
            self.send_response(204); self.end_headers(); return
        super().do_GET()


class Server(http.server.ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, site):
        super().__init__(('127.0.0.1', 0), functools.partial(Handler, directory=site))
        self.lock = threading.Lock()
        self.begin_test()

    def begin_test(self):
        with self.lock:
            self.lines = []
        self.release = threading.Event()

    @property
    def port(self):
        return self.server_address[1]


# ---- pages ----
def build_page(site, name, src):
    kind   = re.search(r'^// @page (\w+)', src, re.M)
    window = re.search(r'^// @window (\d+x\d+)', src, re.M)
    scripts = (f'{HOLD}<script src="assert.js"></script><script src="stub.js"></script>'
               f'<script src="{name}.test.js"></script>')
    if kind and kind.group(1) == 'panel':
        html = open(os.path.join(site, 'side-panel.html'), encoding='utf-8').read()
        tag  = '<script src="side-panel.js" type="module"></script>'
        if tag not in html:
            sys.exit('side-panel.html no longer has the module script tag the runner replaces')
        html = html.replace(tag, scripts)
    else:
        html = f'<!doctype html><meta charset="utf-8"><title>{name}</title>{scripts}'
    with open(os.path.join(site, f'{name}.html'), 'w', encoding='utf-8') as f:
        f.write(html)
    return window.group(1) if window else DEFAULT_WINDOW


# ---- one test ----
def run_test(server, work, name, size, firefox):
    server.begin_test()
    profile = os.path.join(work, 'profile-' + name)
    os.makedirs(profile)
    cmd = [firefox, '--headless', '--no-remote', '--profile', profile, '--window-size=' + size.replace('x', ','),
           '--screenshot', os.path.join(work, name + '.png'),
           f'http://127.0.0.1:{server.port}/{name}.html']
    # A throwaway browser must never put a crash dialog on the desktop: if
    # it crashes, it should just die and fail the test.
    env = {**os.environ, 'MOZ_CRASHREPORTER_DISABLE': '1'}
    started = time.monotonic()
    try:
        done = subprocess.run(cmd, capture_output=True, timeout=HOLD_SECONDS + 60, env=env)
        if done.returncode != 0:
            with server.lock:
                server.lines.append(f'NOTE firefox exited with status {done.returncode}')
    except subprocess.TimeoutExpired:
        with server.lock:
            server.lines.append('FAIL firefox did not exit')
    with server.lock:
        lines = list(server.lines)
    with open(os.path.join(work, name + '.log'), 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines) + '\n')
    return lines, time.monotonic() - started


def summarise(lines):
    passed = sum(1 for l in lines if l.startswith('PASS '))
    fails  = [l[5:] for l in lines if l.startswith('FAIL ')]
    done   = next((l for l in lines if l.startswith('DONE ')), None)
    if done is None:
        fails.append('test did not finish (no DONE line; it threw before T.done() or hung)')
    else:
        m = re.search(r'pass=(\d+) fail=(\d+)', done)
        if m and (int(m.group(1)) != passed or int(m.group(2)) != len(fails)):
            fails.append(f'log lines lost: page counted {done[5:]}, server saw {passed} passed, {len(fails)} failed')
    return passed, fails


# ---- main ----
def main():
    ap = argparse.ArgumentParser(description='Run the CookieCutter headless tests.')
    ap.add_argument('names', nargs='*', help='tests to run (default: all)')
    ap.add_argument('--firefox', default=os.environ.get('FIREFOX', 'firefox'), help='Firefox executable')
    ap.add_argument('--keep', action='store_true', help='keep the scratch directory (screenshots and logs)')
    ap.add_argument('--list', action='store_true', help='list the tests and exit')
    args = ap.parse_args()

    tests = sorted(f[:-len('.test.js')] for f in os.listdir(TESTDIR) if f.endswith('.test.js'))
    if args.list:
        print('\n'.join(tests)); return 0
    if args.names:
        unknown = [n for n in args.names if n not in tests]
        if unknown:
            sys.exit(f'unknown test(s): {", ".join(unknown)}; available: {", ".join(tests)}')
        tests = [t for t in tests if t in args.names]
    firefox = find_firefox(args.firefox)
    if not firefox:
        sys.exit(f'{args.firefox} not found; set --firefox or FIREFOX')

    work = os.path.join(scratch_base(firefox), str(os.getpid()))
    site = os.path.join(work, 'site')
    os.makedirs(site)
    try:
        for item in RUNTIME:
            src = os.path.join(ROOT, item)
            (shutil.copytree if os.path.isdir(src) else shutil.copy)(src, os.path.join(site, item))
        for item in ('assert.js', 'stub.js'):
            shutil.copy(os.path.join(TESTDIR, 'harness', item), site)
        sizes = {}
        for name in tests:
            src = open(os.path.join(TESTDIR, name + '.test.js'), encoding='utf-8').read()
            shutil.copy(os.path.join(TESTDIR, name + '.test.js'), site)
            sizes[name] = build_page(site, name, src)

        server = Server(site)
        threading.Thread(target=server.serve_forever, daemon=True).start()

        total_pass = total_fail = 0
        width = max(len(t) for t in tests)
        for name in tests:
            lines, seconds = run_test(server, work, name, sizes[name], firefox)
            passed, fails = summarise(lines)
            total_pass += passed
            total_fail += len(fails)
            status = 'ok    ' if not fails else 'FAILED'
            print(f'{name:<{width}}  {status}  {passed:3d} passed  {len(fails):2d} failed  {seconds:5.1f}s')
            for f in fails:
                print(f'    FAIL {f}')
            for l in lines:
                if l.startswith('NOTE '):
                    print(f'    note {l[5:]}')
        server.shutdown()

        print(f'\n{total_pass} checks passed, {total_fail} failed'
              + (f'   (scratch kept at {work})' if args.keep else ''))
        return 1 if total_fail else 0
    finally:
        if not args.keep:
            shutil.rmtree(work, ignore_errors=True)


if __name__ == '__main__':
    sys.exit(main())
