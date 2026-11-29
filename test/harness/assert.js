// --------------------------------------------------------------------------
// CookieCutter test harness: assertions
// --------------------------------------------------------------------------
//
// Each check posts one line to the test server (PASS/FAIL/NOTE). done()
// waits for every post to land, reports the totals, then releases the page
// so Firefox finishes loading, takes its screenshot and exits.

(() => {
    const pending = [];
    let pass = 0;
    let fail = 0;

    function post(line) {
        const p = fetch('/log?m=' + encodeURIComponent(line)).catch(() => {});
        pending.push(p);
        return p;
    }

    const T = {
        check(name, ok, detail = '') {
            if (ok) pass++; else fail++;
            post(`${ok ? 'PASS' : 'FAIL'} ${name}${ok || !detail ? '' : ': ' + detail}`);
            return ok;
        },
        eq(name, actual, expected) {
            const a = JSON.stringify(actual);
            const e = JSON.stringify(expected);
            return T.check(name, a === e, `got ${a}, expected ${e}`);
        },
        near(name, actual, expected, tolerance) {
            return T.check(name, Math.abs(actual - expected) <= tolerance,
                `got ${actual}, expected ${expected} ± ${tolerance}`);
        },
        note(text) { post('NOTE ' + text); },
        async done() {
            post(`DONE pass=${pass} fail=${fail}`);
            await Promise.allSettled(pending);
            fetch('/release').catch(() => {});
        },
        tick: (ms = 50) => new Promise(r => setTimeout(r, ms)),
        $:  (s) => document.querySelector(s),
        $$: (s) => [...document.querySelectorAll(s)],
    };

    window.addEventListener('error', (e) =>
        T.check('no uncaught error', false, `${e.message} at ${e.filename}:${e.lineno}`));
    window.addEventListener('unhandledrejection', (e) =>
        T.check('no unhandled rejection', false, `${e.reason} ${e.reason?.stack ?? ''}`.trim()));

    globalThis.T = T;
})();
