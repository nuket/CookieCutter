// @page blank
// Ordering corners. A cookie object is a snapshot, and the site can change
// or delete the cookie at any point around our own write of it. Each case
// below places a site action at one such point and checks that what the
// site did last is what the jar ends up holding.
(async () => {
    const { tick } = T;
    const B = browser;
    const day = 86400;
    B.cookies.jar.length = 0;
    await B.storage.local.set({ maxAgeDays: 14, sessionMaxAgeEnabled: false });
    await tick(10);
    await import('./service-worker.js');
    await tick(300);

    const S     = () => B.storage.local.data.stats;
    const find  = (name) => B.cookies.jar.find(c => c.name === name);
    const days  = (name) => (find(name).expirationDate - Date.now() / 1000) / day;
    const state = (name) => { const c = find(name); return c ? [c.value, c.expirationDate ? Math.round(days(name)) : 'session'] : 'gone'; };
    const stamps = () => Object.keys(B.storage.local.data.lastSet).length;

    // The site acting directly on the jar (no extension in the way).
    const realSet = B.cookies.set;
    const site = {
        set:    (name, value, seconds) => realSet({ url: 'https://race.test/', name, value, domain: '.race.test', path: '/',
                                                    expirationDate: seconds ? Date.now() / 1000 + seconds : undefined }),
        remove: (name) => B.cookies.remove({ url: 'https://race.test/', name }),
    };
    // Run site actions around the worker's next write: `before` lands between
    // its re-read of the jar and the write, `after` right behind the write.
    let writes = 0;
    const aroundNextWrite = ({ before, after }) => {
        B.cookies.set = async (d) => {
            B.cookies.set = counting;
            writes++;
            if (before) await before();
            const r = await realSet(d);
            if (after) await after();
            return r;
        };
    };
    const counting = async (d) => { writes++; return realSet(d); };
    B.cookies.set = counting;

    // ---- before our handler even runs ----
    site.set('probe', 'x', 400 * day);
    site.remove('probe');                       // a cookie-support probe: set, read back, delete
    await tick(600);
    T.eq('set and deleted at once: stays deleted, nothing written', [state('probe'), writes], ['gone', 0]);
    T.eq('and is counted once each way', [S().added, S().removed], [1, 1]);

    site.set('flip', 'A', 400 * day);
    site.set('flip', 'B', 0);                   // long-dated, then at once a session cookie with a new value
    await tick(600);
    T.eq('set long then re-set as session: the newer cookie stands', state('flip'), ['B', 'session']);

    // ---- between our re-read and our write ----
    const counted = [S().added, S().removed];
    aroundNextWrite({ before: () => site.remove('gap-del') });
    await site.set('gap-del', 'A', 400 * day);
    await tick(600);
    T.eq('deleted under our write: our copy is taken out again', state('gap-del'), 'gone');
    T.eq('and only the site\'s own set and removal are counted', [S().added - counted[0], S().removed - counted[1]], [1, 1]);

    aroundNextWrite({ before: () => site.set('gap-long', 'B', 300 * day) });
    await site.set('gap-long', 'A', 400 * day);
    await tick(600);
    T.eq('re-set long under our write: newer value, cut to the limit', state('gap-long'), ['B', 14]);

    aroundNextWrite({ before: () => site.set('gap-sess', 'B', 0) });
    await site.set('gap-sess', 'A', 400 * day);
    await tick(600);
    T.eq('re-set as session under our write: put back as the site set it', state('gap-sess'), ['B', 'session']);

    // ---- right behind our write ----
    const before = [S().added, S().updated];
    aroundNextWrite({ after: () => site.set('after', 'B', 300 * day) });
    await site.set('after', 'A', 400 * day);
    await tick(800);
    T.eq('re-set behind our write: both site writes counted, ours not',
        [S().added - before[0], S().updated - before[1]], [1, 1]);
    T.eq('and the final cookie is the newer one, cut', state('after'), ['B', 14]);

    // ---- a late event: the worker was starting, a pass got to the cookie first ----
    // The pass cuts the cookie; the add event for the set that created it is
    // only handled afterwards, while the pass's write is still in flight.
    const late = (name) => ({ name, value: 'A', domain: '.race.test', path: '/', secure: true, httpOnly: false, sameSite: 'lax',
        hostOnly: false, session: false, storeId: '0', expirationDate: Date.now() / 1000 + 400 * day });
    const lateEvent = (cookie) => B.cookies.onChanged.fire({ cause: 'explicit', removed: false, cookie: structuredClone(cookie) });

    let c = late('late'); B.cookies.jar.push(c);
    writes = 0;
    aroundNextWrite({ before: () => lateEvent(c) });
    B.alarms.onAlarm.fire({ name: 'sweep' }); await tick(600);
    T.eq('late event for a cookie a pass already cut: no second write', [state('late'), writes], [['A', 14], 1]);

    c = late('late2'); B.cookies.jar.push(c);
    aroundNextWrite({ after: async () => { await site.set('late2', 'B', 0); lateEvent(c); } });
    B.alarms.onAlarm.fire({ name: 'sweep' }); await tick(600);
    T.eq('late event after the site moved on: the newer cookie stands', state('late2'), ['B', 'session']);

    // ---- a cookie removed while a pass is working through the jar ----
    B.cookies.jar.length = 0;
    await B.storage.local.set({ maxAgeDays: 30 }); await tick(300);
    await site.set('first', 'A', 20 * day);
    await site.set('second', 'A', 20 * day);
    await tick(700);
    B.cookies.set = async (d) => { await tick(60); return realSet(d); };   // a slow browser
    B.storage.local.set({ maxAgeDays: 5 });
    await tick(30);
    site.remove('second');
    await tick(900);
    B.cookies.set = realSet;
    T.eq('removed mid-pass: not written back', [state('first'), state('second')], [['A', 5], 'gone']);

    // ---- an empty jar seen by the sweep ----
    B.alarms.onAlarm.fire({ name: 'sweep' }); await tick(300);
    T.eq('stamp recorded', stamps(), 1);
    const saved = B.cookies.jar.splice(0);
    B.alarms.onAlarm.fire({ name: 'sweep' }); await tick(300);
    T.eq('an empty jar keeps the stamps', stamps(), 1);
    B.cookies.jar.push(...saved);
    B.alarms.onAlarm.fire({ name: 'sweep' }); await tick(300);
    T.eq('and they are still there when the jar is back', stamps(), 1);
    T.done();
})();
