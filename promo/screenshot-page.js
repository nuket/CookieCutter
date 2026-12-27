// @page panel
// The side panel filled with sample data, for make-screenshots.py. It runs
// the way a test does (see test/README.md): the real panel page against the
// stubbed browser API. Every domain is under the reserved .example name.
(async () => {
    const { $, tick } = T;
    const B   = browser;
    const now = Date.now();
    const day = 86400;

    // ---- the jar ----
    // [domain, seconds since the site last set a cookie (0: no activity seen), [name, days to expiry (0: session)]...]
    const SITES = [
        ['.shop.example',         12,     ['_shop_analytics', 13], ['_shop_essential', 13], ['_shop_marketing', 13],
                                          ['cart_currency', 13], ['cart_id', 0], ['localization', 13], ['recently_viewed', 6]],
        ['.news.example',         47,     ['ab_bucket', 9], ['consent', 13], ['paywall_meter', 2], ['session_id', 0]],
        ['.video.example',        190,    ['autoplay', 13], ['player_prefs', 13], ['visitor_id', 13], ['watch_session', 0]],
        ['.mail.example',         760,    ['locale', 13], ['mailbox_view', 13], ['sid', 0]],
        ['accounts.mail.example', 760,    ['login_hint', 13]],
        ['.social.example',       4000,   ['feed_order', 11], ['guest_id', 13], ['theme', 13]],
        ['.maps.example',         9000,   ['last_position', 4], ['units', 12]],
        ['.forum.example',        30000,  ['forum_session', 0], ['last_visit', 8], ['unread_marker', 8]],
        ['.weather.example',      90000,  ['home_city', 10], ['units', 10]],
        ['.bank.example',         5000,   ['device_trust', 300], ['language', 180], ['session', 0]],
        ['.travel.example',       0,      ['currency', 5], ['recent_searches', 3]],
        ['.music.example',        0,      ['player_volume', 6], ['queue_id', 0]],
        ['.wiki.example',         0,      ['skin', 2]],
        ['.docs.example',         0,      ['editor_prefs', 9], ['workspace', 0]],
        ['.jobs.example',         0,      ['saved_search', 1]],
        ['.games.example',        0,      ['guest_token', 5], ['region', 5]],
        ['.metrics.example',      0,      ['_uid', 12], ['_visit', 1]],
    ];

    const lastSet = {}, domainLastModified = {};
    B.cookies.jar.length = 0;
    for (const [domain, ago, ...cookies] of SITES) {
        if (ago) domainLastModified[domain] = now - ago * 1000;
        cookies.forEach(([name, days], i) => {
            B.cookies.jar.push({
                name, value: 'v', domain, path: '/', secure: true, httpOnly: false, sameSite: 'lax',
                hostOnly: !domain.startsWith('.'), session: !days, storeId: '0',
                expirationDate: days ? now / 1000 + days * day - ago : undefined,
            });
            // Cookies of one domain were not all set at the same moment.
            lastSet[`${name}||${domain}||/||0||`] = now - (ago + (ago ? i * 37 % 300 : 86400 * 3)) * 1000;
        });
    }

    // ---- the last minute of activity, newest first ----
    const sec = Math.floor(now / 1000), chartData = {};
    [[2, 0, 3, 0], [3, 1, 4, 0], [4, 0, 2, 0], [9, 0, 1, 0], [15, 2, 6, 1], [16, 5, 8, 0], [17, 1, 12, 0], [18, 0, 5, 2],
     [19, 0, 2, 0], [26, 0, 0, 7], [27, 0, 1, 0], [33, 3, 0, 0], [34, 1, 4, 0], [35, 0, 3, 0], [41, 0, 0, 2], [46, 0, 6, 0],
     [47, 2, 9, 1], [48, 0, 3, 0], [55, 1, 1, 0]].forEach(([ago, added, updated, removed]) => {
        chartData[String(sec - ago)] = { added, updated, removed };
    });

    Object.assign(B.storage.local.data, {
        stats: { active: B.cookies.jar.length, added: 212, updated: 3480, removed: 187, expired: 164 },
        chartData, lastSet, domainLastModified,
        exemptDomains: ['bank.example'], blockedDomains: ['ads.tracker.example'],
    });

    await import('./side-panel.js');
    await tick(300);

    // Recently Modified alone, with its most recent domain open.
    $('#collapse-all').click(); await tick(50);
    $('.group[data-id="recent"] > .group-header').click(); await tick(50);
    $('.group[data-id="recent"] .domain-subgroup .group-header').click();
    // A slim scrollbar, where the system's own would be a wide one with arrows.
    $('#cookie-list').style.scrollbarWidth = 'thin';
    await tick(600);   // the chart has drawn, and the list has settled
    // Where Settings and the list begin: make-screenshots.py cuts the picture there.
    T.note('parts ' + ['.settings-block', '.list-controls'].map(s => Math.round($(s).getBoundingClientRect().top)).join(' '));
    // The chart's key, as the panel drew it: make-screenshots.py saves each square.
    for (const c of document.querySelectorAll('canvas.swatch')) T.note(`key ${c.dataset.series} ${c.toDataURL()}`);
    T.done();
})();
