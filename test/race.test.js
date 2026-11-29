// @page blank
// Event-ordering corners: a site write landing between our cap request and
// its own events, and an empty jar seen by the sweep.
(async () => {
    const { tick } = T;
    const B = browser;
    const day = 86400;
    B.cookies.jar.length = 0;
    await B.storage.local.set({ maxAgeDays: 14, sessionMaxAgeEnabled: false });
    await tick(10);
    await import('./service-worker.js');
    await tick(300);
    const S = () => B.storage.local.data.stats;

    // The site sets a long cookie. The worker caps it; the next cookies.set
    // call is that cap, and the interceptor lets the site write again before
    // the cap's events are processed.
    const realSet = B.cookies.set;
    let intercept = false;
    B.cookies.set = async (d) => {
        const r = await realSet(d);
        if (intercept) { intercept = false; await B.cookies.siteSet('race', '.race.test', 300 * day); }
        return r;
    };
    await B.cookies.siteSet('race', '.race.test', 400 * day);
    intercept = true;
    await tick(800);
    B.cookies.set = realSet;
    const c = B.cookies.jar.find(c => c.name === 'race');
    T.eq('both site writes are counted, ours are not', [S().added, S().updated], [1, 1]);
    T.near('final expiry is capped', (c.expirationDate - Date.now() / 1000) / day, 14, 0.01);
    B.alarms.onAlarm.fire({ name: 'sweep' }); await tick(300);
    T.eq('stamp recorded', Object.keys(B.storage.local.data.lastSet).length, 1);

    const saved = B.cookies.jar.splice(0);
    B.alarms.onAlarm.fire({ name: 'sweep' }); await tick(300);
    T.eq('an empty jar keeps the stamps', Object.keys(B.storage.local.data.lastSet).length, 1);
    B.cookies.jar.push(...saved);
    B.alarms.onAlarm.fire({ name: 'sweep' }); await tick(300);
    T.eq('and they are still there when the jar is back', Object.keys(B.storage.local.data.lastSet).length, 1);
    T.done();
})();
