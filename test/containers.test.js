// @page blank
// Firefox containers. Each container keeps its cookies in a store of its
// own, and one getAll() call reads one store, so the passes have to go
// through every store or the rules stop at the default one.
(async () => {
    const { tick } = T;
    const B = browser;
    const day = 86400;
    const now = Date.now() / 1000;
    const BOX1 = 'firefox-container-1', BOX2 = 'firefox-container-2', PRIVATE = 'firefox-private';
    const mk = (name, storeId, expDays = 0) => ({
        name, value: 'v', domain: '.site.test', path: '/', secure: true, httpOnly: false, sameSite: 'lax',
        hostOnly: false, session: !expDays, storeId, expirationDate: expDays ? now + expDays * day : undefined,
    });
    const key = (name, storeId) => `${name}||.site.test||/||${storeId}||`;
    B.cookies.jar.length = 0;
    B.cookies.jar.push(
        mk('plain',   '0',     400),
        mk('long1',   BOX1,    400),   // its store is known from an earlier stamp, no tab open
        mk('sid1',    BOX1),           // session cookie last set 30 h ago
        mk('long2',   BOX2,    400),   // its store is only known because a tab is open in it
        mk('secret',  PRIVATE, 400),   // private window: not ours to list or record
    );
    B.cookies.openStores = ['0', BOX2, PRIVATE];
    await B.storage.local.set({ maxAgeDays: 14, lastSet: { [key('sid1', BOX1)]: Date.now() - 30 * 3600 * 1000 } });
    await tick(10);
    await import('./service-worker.js');
    await tick(400);

    const S      = () => B.storage.local.data.stats;
    const stamps = () => Object.keys(B.storage.local.data.lastSet).sort();
    const find   = (name, storeId) => B.cookies.jar.find(c => c.name === name && c.storeId === storeId);
    const days   = (name, storeId) => Math.round((find(name, storeId).expirationDate - Date.now() / 1000) / day);

    T.eq('startup pass cuts cookies in every container', [days('plain', '0'), days('long1', BOX1), days('long2', BOX2)], [14, 14, 14]);
    T.eq('and expires a stale session cookie in a container', find('sid1', BOX1), undefined);
    T.eq('a private window\'s cookie is not touched', days('secret', PRIVATE), 400);
    T.check('nor recorded', !stamps().some(k => k.includes(PRIVATE)), JSON.stringify(stamps()));
    T.eq('active count covers the containers', S().active, 3);

    await B.cookies.siteSet('fresh', '.site.test', 400 * day, BOX1); await tick(700);
    T.eq('a cookie set in a container is cut on arrival', days('fresh', BOX1), 14);
    B.alarms.onAlarm.fire({ name: 'sweep' }); await tick(300);
    T.check('and keeps its stamp through the next pass', stamps().includes(key('fresh', BOX1)), JSON.stringify(stamps()));

    await B.cookies.siteSet('fresh', '.site.test', 400 * day, '0'); await tick(700);
    T.eq('the same cookie in two stores is two cookies', [S().added, S().updated], [2, 0]);

    await B.cookies.siteSet('hush', '.site.test', 400 * day, PRIVATE); await tick(2600);   // past the stamp write
    T.eq('a cookie set in a private window is cut on arrival', days('hush', PRIVATE), 14);
    T.check('but its name never reaches storage', !JSON.stringify(B.storage.local.data).includes('hush'));

    await B.storage.local.set({ blockedDomains: ['site.test'] }); await tick(400);
    T.eq('blocking purges the domain in every container, not the private window',
        B.cookies.jar.map(c => c.name + '@' + c.storeId), ['secret@' + PRIVATE, 'hush@' + PRIVATE]);

    // A container the user has deleted: asking for its store is an error.
    await B.storage.local.set({ blockedDomains: [] }); await tick(300);
    await B.cookies.siteSet('gone', '.site.test', 3 * day, BOX1);
    await B.cookies.siteSet('stay', '.site.test', 3 * day, '0'); await tick(700);
    B.cookies.jar.splice(B.cookies.jar.findIndex(c => c.name === 'gone'), 1);
    B.cookies.deletedStores.push(BOX1);
    B.alarms.onAlarm.fire({ name: 'sweep' }); await tick(400);
    T.eq('a deleted container does not stop the pass; its stamps go', [stamps(), S().active], [[key('stay', '0')], 1]);
    T.done();
})();
