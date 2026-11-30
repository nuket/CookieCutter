// @page blank
// A waiting installation records activity like any other. On its next
// worker start that record must not be taken for proof that it was already
// at work: only a missing answer is decided by the record, and a waiting
// installation has "not yet" on file.
(async () => {
    const { tick } = T;
    const B = browser;
    const day = 86400;
    B.cookies.jar.length = 0;
    B.cookies.jar.push({ name: 'long', value: 'v', domain: '.site.test', path: '/', secure: true, httpOnly: false,
        sameSite: 'lax', hostOnly: false, session: false, storeId: '0', expirationDate: Date.now() / 1000 + 400 * day });
    await B.storage.local.set({ startedAt: null,
        stats: { active: 1, added: 12, updated: 30, removed: 4, expired: 1 },
        lastSet: { 'long||.site.test||/||0||': Date.now() - 3 * day * 1000 } });
    await tick(10);
    await import('./service-worker.js');
    await tick(300);
    B.alarms.onAlarm.fire({ name: 'sweep' }); await tick(300);

    const days = Math.round((B.cookies.jar[0].expirationDate - Date.now() / 1000) / day);
    T.eq('still waiting after a restart', [B.storage.local.data.startedAt, B.action.badge], [null, '!']);
    T.eq('and still changing nothing', days, 400);
    T.eq('counters carry on from the record', B.storage.local.data.stats.added, 12);
    T.done();
})();
