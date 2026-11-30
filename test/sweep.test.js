// @page blank
// The sweep safety net: the max-age rule must hold for cookies whose set
// event never reached the worker, without ever extending or guessing.
(async () => {
    const { tick } = T;
    const B = browser;
    const day = 86400;
    const nowMs = Date.now();
    const now = nowMs / 1000;
    const mk = (name, domain, expDays) => ({
        name, value: 'v', domain, path: '/', secure: true, httpOnly: false, sameSite: 'lax',
        hostOnly: false, session: false, storeId: '0', expirationDate: now + expDays * day,
    });
    const key = (c) => `${c.name}||${c.domain}||${c.path}||0||`;
    const C = {
        missed: mk('missed', '.site-a.test', 400),   // never seen: no stamp
        stale:  mk('stale',  '.site-b.test', 60),    // re-set to 60 d while we were down; our stamp is 10 d old
        short:  mk('short',  '.site-c.test', 5),     // same, but the site chose 5 d: must not be extended
        proper: mk('proper', '.site-d.test', 14),    // cut by the event path an hour ago
        exempt: mk('exempt', '.keep.me',     700),
    };
    C.proper.expirationDate = (nowMs - 3600e3) / 1000 + 14 * day;
    B.cookies.jar.length = 0;
    B.cookies.jar.push(...Object.values(C));
    // No answer to "start?" on record, but stamps from an earlier version:
    // this installation was already at work and must carry on unasked.
    delete B.storage.local.data.startedAt;
    await B.storage.local.set({ maxAgeDays: 14, exemptDomains: ['keep.me'], lastSet: {
        [key(C.stale)]:  nowMs - 10 * day * 1000,
        [key(C.short)]:  nowMs - 10 * day * 1000,
        [key(C.proper)]: nowMs - 3600e3,
    } });
    await tick(10);
    await import('./service-worker.js');
    await tick(300);

    const days  = (name) => (B.cookies.jar.find(c => c.name === name).expirationDate - Date.now() / 1000) / day;
    const stamp = (name) => Object.entries(B.storage.local.data.lastSet).find(([k]) => k.startsWith(name + '||'))?.[1];

    T.eq('an installation with history carries on without being asked', B.storage.local.data.startedAt, 0);
    T.near('unobserved cookie is cut to the limit at startup', days('missed'), 14, 0.01);
    T.near('stale stamp with a longer expiry is cut, not deleted', days('stale'), 14, 0.01);
    T.near('stale stamp with a shorter expiry is left alone', days('short'), 5, 0.01);
    T.near('properly capped cookie is untouched', days('proper'), 14 - 1 / 24, 0.01);
    T.near('exempt cookie is untouched', days('exempt'), 700, 0.01);
    T.check('cut cookies are stamped now', Date.now() - stamp('missed') < 5000 && Date.now() - stamp('stale') < 5000);
    T.check('short cookie\'s stamp is refreshed too', Date.now() - stamp('short') < 5000);
    T.near('proper cookie keeps its stamp', (Date.now() - stamp('proper')) / 60000, 60, 1);
    T.eq('active count persisted', B.storage.local.data.stats.active, 5);

    const snapshot = Object.fromEntries(B.cookies.jar.map(c => [c.name, c.expirationDate]));
    B.alarms.onAlarm.fire({ name: 'sweep' }); await tick(300);
    B.alarms.onAlarm.fire({ name: 'sweep' }); await tick(300);
    T.eq('no expiry moves on later ticks', B.cookies.jar.filter(c => c.expirationDate !== snapshot[c.name]).map(c => c.name), []);

    await B.storage.local.set({ maxAgeDays: 7 }); await tick(300);
    T.eq('lowering the limit cuts within the same pass', ['missed', 'stale', 'proper'].map(n => Math.round(days(n))), [7, 7, 7]);
    T.near('lowering never touches a shorter cookie', days('short'), 5, 0.01);
    await B.storage.local.set({ maxAgeDays: 30 }); await tick(300);
    T.eq('raising the limit extends nothing', ['missed', 'stale', 'proper', 'short'].map(n => Math.round(days(n))), [7, 7, 7, 5]);
    await B.storage.local.set({ exemptDomains: [] }); await tick(300);
    T.near('dropping an exemption applies the rule', days('exempt'), 30, 0.01);

    const realSet = B.cookies.set;
    B.cookies.set = async () => null;                          // the browser refusing the write
    B.cookies.jar.push(mk('refused', '.site-e.test', 90));
    B.alarms.onAlarm.fire({ name: 'sweep' }); await tick(300);
    B.cookies.set = realSet;
    T.near('a refused write leaves the cookie as it was', days('refused'), 90, 0.01);
    B.alarms.onAlarm.fire({ name: 'sweep' }); await tick(300);
    T.near('and the next pass tries again', days('refused'), 30, 0.01);
    T.done();
})();
