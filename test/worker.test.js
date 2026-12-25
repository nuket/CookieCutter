// @page blank
// The service worker end to end: startup sweep, event counting, capping,
// exemptions, a lowered limit, lock clearing and blocked domains.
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
    B.runtime.onInstalled.fire({ reason: 'update' }); await tick(100);
    T.eq('an installation already at work shows no badge and opens no tab', [B.action.badge, B.tabs.opened], ['', []]);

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
    await B.storage.local.set({ maxAgeDays: 7 }); await tick(600);
    T.eq('a lowered limit cuts to it, leaving the exempt domain alone', [days('track'), days('fresh'), days('kept2')], [7, 7, 500]);
    T.eq('a pass that cuts cookies does not restart a session cookie\'s clock', stampOf('cart'), cartStamp);
    T.eq('nothing listens for requests from the panel any more', B.runtime.onMessage.listeners.length, 0);

    // The max age switched off: persistent cookies keep the expiry their site gave them.
    await B.storage.local.set({ maxAgeEnabled: false }); await tick(400);
    await B.cookies.siteSet('free', '.news.example', 400 * day); await tick(600);
    T.eq('with the max age switched off a new long cookie is not cut', days('free'), 400);
    B.alarms.onAlarm.fire({ name: 'sweep' }); await tick(400);
    T.eq('nor by the minute sweep, and cookies cut earlier are not extended', [days('free'), days('track')], [400, 7]);
    await B.storage.local.set({ maxAgeEnabled: true }); await tick(600);
    T.eq('switched back on, it is cut to the limit', days('free'), 7);

    await B.storage.local.set({ clearOnSleep: true }); await tick(300);
    B.idle.onStateChanged.fire('locked'); await tick(300);
    T.eq('screen lock clears session cookies', jar(), ['prefs', 'track', 'kept', 'fresh', 'kept2', 'free']);

    await B.cookies.siteSet('track2', '.ads.example.com', 30 * day); await tick(400);
    await B.storage.local.set({ blockedDomains: ['ads.example.com'] }); await tick(300);
    T.eq('blocking purges the domain', jar(), ['prefs', 'kept', 'fresh', 'kept2', 'free']);
    await B.cookies.siteSet('track3', '.ads.example.com', 30 * day); await tick(300);
    await B.cookies.siteSet('ok', '.news.example', 3 * day); await tick(300);
    T.eq('blocked domain cannot keep a new cookie; others can', jar(), ['prefs', 'kept', 'fresh', 'kept2', 'free', 'ok']);
    T.done();
})();
