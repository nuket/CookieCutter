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

    // Lowering the limit: nothing happens until it is confirmed, then the
    // worker cuts the jar, which counts as no activity.
    const type = (value) => { $('#max-age').value = value; $('#max-age').dispatchEvent(new Event('input')); $('#max-age').dispatchEvent(new Event('change')); };
    const asked = () => $('#confirm').hidden ? null : $$('#confirm-impact li').map(li => li.textContent);
    const over  = (days) => B.cookies.jar.filter(c => c.expirationDate > Date.now() / 1000 + days * 86400).length;
    const over7 = over(7);
    type('7'); await tick(1500);
    T.eq('a lower limit says how many cookies it shortens', asked(), ['Persistent cookies to shorten expiry to 7 days' + over7]);
    T.eq('and is not saved, nor is any cookie touched', [B.storage.local.data.maxAgeDays, over(7)], [undefined, over7]);
    $('#confirm-apply').click();
    await tick(3000);
    T.eq('confirming saves it', [B.storage.local.data.maxAgeDays, asked()], [7, null]);
    T.near('worker cut the jar to the new limit', inJar(), 7, 0.1);
    T.near('and the list follows', listed(), 7, 0.1);
    T.eq('groups that emptied are gone', $$('#cookie-list > .group').map(g => g.dataset.id).filter(id => ['month', '2mo', '3mo', 'rest'].includes(id)), []);

    // One click on a toggle rebuilds the list once, not once more for the storage echo.
    rebuilds = 0;
    $('.domain-keep-btn[title*="shop.co.uk"]').click(); await tick(400);
    T.eq('one click, one rebuild', rebuilds, 1);

    // Lower again with a domain left alone: its cookies are not counted, and not cut.
    const ruled = B.cookies.jar.filter(c => !c.domain.endsWith('shop.co.uk') && c.expirationDate > Date.now() / 1000 + 3 * 86400).length;
    type('3'); await tick(200);
    T.eq('the count leaves out the domain left alone', asked(), ['Persistent cookies to shorten expiry to 3 days' + ruled]);
    $('#confirm-cancel').click(); await tick(1500);
    T.eq('cancelling restores the field and changes nothing', [$('#max-age').value, B.storage.local.data.maxAgeDays, asked()], ['7', 7, null]);
    T.near('the jar is as it was', inJar(), 7, 0.1);
    type('3'); await tick(200);
    $('#confirm-apply').click(); await tick(2500);
    T.near('confirming cuts the jar', longest(B.cookies.jar.filter(c => !c.domain.endsWith('shop.co.uk')).map(c => c.expirationDate)), 3, 0.1);
    T.near('and leaves the exempt domain alone', longest(B.cookies.jar.filter(c => c.domain.endsWith('shop.co.uk')).map(c => c.expirationDate)), 7, 0.1);
    T.done();
})();
