// @page blank
// A new installation watches and counts but changes no cookie until the
// user has started it: nothing is cut, blocked or expired at startup, on a
// cookie being set, on a tick or on screen lock. Starting applies the rules
// at once, with session clocks running from the start.
(async () => {
    const { tick } = T;
    const B = browser;
    const day = 86400, hour = 3600 * 1000;
    // A clock the test can move forward.
    const realNow = Date.now.bind(Date);
    let skew = 0;
    Date.now = () => realNow() + skew;

    const mk = (name, domain, expDays = 0) => ({
        name, value: 'v', domain, path: '/', secure: true, httpOnly: false, sameSite: 'lax',
        hostOnly: !domain.startsWith('.'), session: !expDays, storeId: '0',
        expirationDate: expDays ? Date.now() / 1000 + expDays * day : undefined,
    });
    B.cookies.jar.length = 0;
    B.cookies.jar.push(mk('long', '.site.test', 400), mk('sess', 'login.site.test'), mk('ad', '.ads.test', 30));
    delete B.storage.local.data.startedAt;   // a new installation: nothing on record
    await B.storage.local.set({ blockedDomains: ['ads.test'], clearOnSleep: true });
    await tick(10);
    await import('./service-worker.js');
    await tick(300);

    const jar  = () => B.cookies.jar.map(c => c.name);
    const days = (name) => Math.round((B.cookies.jar.find(c => c.name === name).expirationDate - Date.now() / 1000) / day);
    const S    = () => B.storage.local.data.stats;

    T.eq('a new installation records that it is waiting', B.storage.local.data.startedAt, null);
    T.eq('and flags its toolbar button', B.action.badge, '!');
    T.eq('startup changes nothing', [jar(), days('long')], [['long', 'sess', 'ad'], 400]);
    T.eq('but counts what is there', S().active, 3);

    B.runtime.onInstalled.fire({ reason: 'install' }); await tick(100);
    T.eq('installing opens the panel in a tab', B.tabs.opened, ['moz-extension://stub/side-panel.html']);
    B.runtime.onInstalled.fire({ reason: 'update' }); await tick(100);
    T.eq('an update does not', B.tabs.opened.length, 1);

    await B.cookies.siteSet('new', '.site.test', 400 * day);
    await B.cookies.siteSet('ad2', '.ads.test', 30 * day);
    await tick(800);
    T.eq('a cookie being set is neither cut nor blocked', [jar(), days('new')], [['long', 'sess', 'ad', 'new', 'ad2'], 400]);
    T.eq('but is counted', [S().added, S().active], [2, 5]);
    B.alarms.onAlarm.fire({ name: 'sweep' }); await tick(300);
    B.idle.onStateChanged.fire('locked'); await tick(300);
    T.eq('a tick and a screen lock change nothing', [jar(), days('long')], [['long', 'sess', 'ad', 'new', 'ad2'], 400]);

    // The user takes a day and a bit to decide, then starts it.
    await B.storage.local.set({ clearOnSleep: false }); await tick(100);
    skew += 30 * hour;
    await B.storage.local.set({ startedAt: Date.now() }); await tick(800);
    T.eq('starting cuts what is over the limit', [days('long'), days('new')], [14, 14]);
    T.eq('and clears the blocked domain, but deletes no session cookie on the spot', jar(), ['long', 'sess', 'new']);
    T.eq('the badge is gone', B.action.badge, '');
    await B.cookies.siteSet('later', '.site.test', 400 * day); await tick(600);
    T.eq('from here a cookie is cut as it is set', days('later'), 14);

    skew += 23 * hour;
    B.alarms.onAlarm.fire({ name: 'sweep' }); await tick(300);
    T.check('a session cookie seen before the start gets the full limit from the start', jar().includes('sess'));
    skew += 2 * hour;
    B.alarms.onAlarm.fire({ name: 'sweep' }); await tick(300);
    T.check('and then expires', !jar().includes('sess'));
    T.done();
})();
