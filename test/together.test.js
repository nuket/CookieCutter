// @page panel
// @window 520x1600
// Worker and panel in one page, talking through storage as they do in the
// browser. The panel must follow what the worker does to the jar even when
// that produces no counted activity.
(async () => {
    const { $, $$, tick } = T;
    const B = browser;
    // One cookie in a Firefox container, with a tab open in it.
    B.cookies.jar.push({ ...B.cookies.jar.find(c => c.name === 'theme'), name: 'boxed', storeId: 'firefox-container-3' });
    B.cookies.openStores.push('firefox-container-3');
    await import('./service-worker.js');
    await tick(400);
    await import('./side-panel.js');
    await tick(600);

    const longest = (dates) => Math.max(...dates.filter(Boolean).map(exp => (exp - Date.now() / 1000) / 86400));
    const listed  = () => longest($$('.cookie-expiry').map(e => Number(e.dataset.exp)));
    const inJar   = () => longest(B.cookies.jar.map(c => c.expirationDate));
    T.near('list shows the caps made at startup', listed(), 14, 0.1);
    T.eq('a container\'s cookie is listed with the rest', $$('.group[data-id="byDomain"] .cookie-name').filter(e => e.textContent === 'boxed').length, 1);

    let rebuilds = 0;
    new MutationObserver(() => rebuilds++).observe($('#cookie-list'), { childList: true });

    // Lowering the limit: the worker cuts the jar, which counts as no activity.
    $('#max-age').value = '7';
    $('#max-age').dispatchEvent(new Event('change'));
    await tick(3000);
    T.near('worker cut the jar to the new limit', inJar(), 7, 0.1);
    T.near('and the list follows', listed(), 7, 0.1);
    T.eq('groups that emptied are gone', $$('#cookie-list > .group').map(g => g.dataset.id).filter(id => ['month', '2mo', '3mo', 'rest'].includes(id)), []);

    // One click on a toggle rebuilds the list once, not once more for the storage echo.
    rebuilds = 0;
    $('.domain-keep-btn[title*="shop.co.uk"]').click(); await tick(400);
    T.eq('one click, one rebuild', rebuilds, 1);

    // Apply Now through the real message path.
    $('#max-age').value = '3';
    $('#apply-max-age').click(); await tick(2500);
    T.near('Apply Now with a typed limit cuts the jar', longest(B.cookies.jar.filter(c => !c.domain.endsWith('shop.co.uk')).map(c => c.expirationDate)), 3, 0.1);
    T.near('and leaves the exempt domain alone', longest(B.cookies.jar.filter(c => c.domain.endsWith('shop.co.uk')).map(c => c.expirationDate)), 7, 0.1);
    T.check('status reports a count', /^Capped \d+$/.test($('#max-age-status').textContent), $('#max-age-status').textContent);
    T.done();
})();
