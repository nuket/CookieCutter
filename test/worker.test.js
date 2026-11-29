// @page blank
// The service worker end to end: startup sweep, event counting, capping,
// exemptions, the two panel actions, lock clearing and blocked domains.
(async () => {
    const { tick } = T;
    const B = browser;
    const day = 86400;
    const now = Date.now() / 1000;
    const mk = (name, domain, expDays = 0) => ({
        name, value: 'v', domain, path: '/', secure: true, httpOnly: false, sameSite: 'lax',
        hostOnly: !domain.startsWith('.'), session: !expDays, storeId: '0',
        expirationDate: expDays ? now + expDays * day : undefined,
    });
    B.cookies.jar.length = 0;
    B.cookies.jar.push(
        mk('sid',   'login.example.com'),        // session, last set 30 h ago: past the 24 h limit
        mk('prefs', '.example.com', 3),
        mk('track', '.ads.example.com', 400),    // long-dated, never seen
        mk('kept',  '.keep.me', 700),            // exempt
        mk('cart',  'shop.co.uk'),               // session, fresh
    );
    await B.storage.local.set({ maxAgeDays: 14, exemptDomains: ['keep.me'],
        lastSet: { 'sid||login.example.com||/||0||': Date.now() - 30 * 3600 * 1000 } });
    await tick(10);
    await import('./service-worker.js');
    await tick(300);

    const S    = () => B.storage.local.data.stats;
    const jar  = () => B.cookies.jar.map(c => c.name);
    const days = (name) => Math.round((B.cookies.jar.find(c => c.name === name).expirationDate - Date.now() / 1000) / day);

    T.eq('startup: minute sweep alarm exists', B.alarms.store.sweep?.periodInMinutes, 1);
    T.eq('startup: Firefox sidebar toggle is wired', B.action.onClicked.listeners.length, 1);
    T.eq('startup: stale session cookie expired, the rest remain', jar(), ['prefs', 'track', 'kept', 'cart']);
    T.eq('startup: unobserved long cookie cut to the limit', days('track'), 14);
    T.eq('startup: exempt cookie untouched', days('kept'), 700);
    T.eq('startup: active count persisted', S().active, 4);

    await B.cookies.siteSet('fresh', '.news.example', 400 * day); await tick(600);
    T.eq('new long cookie: counted once as added, cut silently', [S().added, S().updated, days('fresh')], [1, 0, 14]);
    await B.cookies.siteSet('prefs', '.example.com', 3 * day); await tick(600);
    T.eq('re-set cookie counts as an update', [S().added, S().updated], [1, 1]);
    await B.cookies.siteSet('kept2', '.keep.me', 500 * day); await tick(600);
    T.eq('exempt domain is left alone on set', days('kept2'), 500);

    B.cookies.onChanged.fire({ cause: 'expired', removed: true, cookie: B.cookies.jar[0] }); await tick(600);
    T.eq('expiry event counts as removed and expired', [S().removed, S().expired], [2, 1]);   // 1 from the startup sweep

    const stampOf = (name) => Object.entries(B.storage.local.data.lastSet).find(([k]) => k.startsWith(name + '||'))?.[1];
    const cartStamp = stampOf('cart');
    const capped = await B.runtime.sendMessage({ type: 'capAll', maxAgeDays: 7 }); await tick(600);
    T.eq('Apply Now cuts to the requested limit', [capped, days('track'), days('fresh'), days('kept2')], [{ count: 2 }, 7, 7, 500]);
    T.eq('Apply Now does not restart a session cookie\'s clock', stampOf('cart'), cartStamp);
    const deleted = await B.runtime.sendMessage({ type: 'deleteOverMaxAge', maxAgeDays: 1 }); await tick(600);
    T.eq('Delete removes everything over the limit, keeping exempt and session cookies', [deleted, jar()], [{ count: 3 }, ['kept', 'cart', 'kept2']]);

    await B.storage.local.set({ clearOnSleep: true }); await tick(300);
    B.idle.onStateChanged.fire('locked'); await tick(300);
    T.eq('screen lock clears session cookies', jar(), ['kept', 'kept2']);

    await B.cookies.siteSet('track2', '.ads.example.com', 30 * day); await tick(400);
    await B.storage.local.set({ blockedDomains: ['ads.example.com'] }); await tick(300);
    T.eq('blocking purges the domain', jar(), ['kept', 'kept2']);
    await B.cookies.siteSet('track3', '.ads.example.com', 30 * day); await tick(300);
    await B.cookies.siteSet('ok', '.news.example', 3 * day); await tick(300);
    T.eq('blocked domain cannot keep a new cookie; others can', jar(), ['kept', 'kept2', 'ok']);
    T.done();
})();
