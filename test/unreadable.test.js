// @page blank
// Stored state that cannot be read must not turn into default rules: with
// the leave-alone list unknown, cutting or deleting anything would be a
// guess, and counting from zero would overwrite the stored counters.
(async () => {
    const { tick } = T;
    const B = browser;
    const day = 86400;
    const now = Date.now() / 1000;
    B.cookies.jar.length = 0;
    B.cookies.jar.push(
        { name: 'kept', value: 'v', domain: '.keep.me', path: '/', secure: true, httpOnly: false,
          sameSite: 'lax', hostOnly: false, session: false, storeId: '0', expirationDate: now + 700 * day },
        { name: 'sid', value: 'v', domain: '.keep.me', path: '/', secure: true, httpOnly: false,
          sameSite: 'lax', hostOnly: false, session: true, storeId: '0' });
    await B.storage.local.set({ maxAgeDays: 365, exemptDomains: ['keep.me'], blockedDomains: ['ads.test'],
        stats: { active: 2, added: 500, updated: 900, removed: 40, expired: 7 },
        lastSet: { 'sid||.keep.me||/||0||': Date.now() - 48 * 3600 * 1000 } });
    await tick(10);
    const realGet = B.storage.local.get;
    B.storage.local.get = async () => { throw new Error('IO error: LOCK'); };
    await import('./service-worker.js');
    await tick(300);
    await B.cookies.siteSet('fresh', '.keep.me', 500 * day);
    await B.cookies.siteSet('other', '.x.test', 300 * day);
    await tick(800);
    B.alarms.onAlarm.fire({ name: 'sweep' }); await tick(300);
    B.runtime.onInstalled.fire({ reason: 'install' }); await tick(300);
    B.storage.local.get = realGet;

    const days = (name) => Math.round((B.cookies.jar.find(c => c.name === name).expirationDate - Date.now() / 1000) / day);
    T.eq('exempt cookies keep their expiry', [days('kept'), days('fresh')], [700, 500]);
    T.eq('nothing is cut to a default limit', days('other'), 300);
    T.check('no session cookie is expired on a default clock', B.cookies.jar.some(c => c.name === 'sid'));
    T.eq('stored counters are not overwritten', B.storage.local.data.stats, { active: 2, added: 500, updated: 900, removed: 40, expired: 7 });
    T.eq('nor does it take itself for a new installation: no first-run tab, no badge, the start on record untouched',
        [B.tabs.opened, B.action.badge, B.storage.local.data.startedAt], [[], '', 0]);
    T.done();
})();
