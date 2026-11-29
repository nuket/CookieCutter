// @page blank
// Counters and chart must reach storage while activity continues, not only
// once it stops: a site setting cookies several times a second for minutes
// would otherwise leave the panel frozen for all of that time.
(async () => {
    const { tick } = T;
    const B = browser;
    B.cookies.jar.length = 0;
    await tick(10);
    await import('./service-worker.js');
    await tick(300);
    const S = () => B.storage.local.data.stats;

    let writes = 0;
    const realStore = B.storage.local.set.bind(B.storage.local);
    B.storage.local.set = (obj) => { if (obj.chartData) writes++; return realStore(obj); };

    let seenDuring = 0;
    for (let i = 0; i < 15; i++) {                 // one event every 200 ms for 3 s
        B.cookies.siteSet('burst' + i, '.b.test', 3 * 86400);
        await tick(200);
        if (i === 9) seenDuring = S().added;
    }
    T.check('counters are written during a long burst', seenDuring >= 6, `2 s in, storage had ${seenDuring} of 10`);
    T.check('at no more than twice a second', writes >= 4 && writes <= 7, `${writes} writes in 3 s`);
    await tick(800);
    T.eq('and the total is right once it stops', [S().added, S().active], [15, 15]);
    T.check('chart buckets cover the burst', Object.keys(B.storage.local.data.chartData).length >= 3);
    T.done();
})();
