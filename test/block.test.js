// @page panel
// @window 400x1000
// Blocking from the list and the field, exclusivity with leave-alone, the
// Blocked section, and long domain names at a narrow width.
import('./side-panel.js').then(async () => {
    const { $, $$, tick } = T;
    const B = browser;
    await tick(150);

    T.eq('hint shows the ∞ and block icons', [$$('#hint .hint-infinity').length, $$('#hint .block-icon').length], [1, 1]);
    T.eq('each By Domain row has toggle, ∞, block and ✕',
        [...$('.group[data-id="byDomain"] .domain-header-row').children].map(c => c.className), ['group-header', 'domain-keep-btn', 'domain-block-btn', 'domain-delete-btn']);

    const long = $('.domain-subgroup[data-id^="bydomain-extremely"] .domain-header-row');
    T.check('long domain keeps all buttons inside the viewport',
        [...long.querySelectorAll('button')].every(b => { const r = b.getBoundingClientRect(); return r.width > 0 && r.right <= innerWidth; }));
    T.eq('long domain label carries the full name', long.querySelector('.group-label').title, 'extremely-long-registrable-domain-name-example.com');

    $('.domain-keep-btn[title*="shop.co.uk"]').click(); await tick(100);
    $('.domain-block-btn[title*="shop.co.uk"]').click(); await tick(100);
    T.eq('blocking drops the exemption', [B.storage.local.data.exemptDomains, B.storage.local.data.blockedDomains], [[], ['shop.co.uk']]);
    T.check('blocked row is marked', $('.domain-subgroup[data-id="bydomain-shop.co.uk"]').classList.contains('blocked'));
    T.eq('block button reads as pressed with the undo tooltip',
        [$('.domain-subgroup.blocked .domain-block-btn').getAttribute('aria-pressed'), $('.domain-subgroup.blocked .domain-block-btn').title],
        ['true', 'Blocked: click to let this domain set cookies again']);
    T.eq('Blocked section lists it with its cookie count',
        $$('.group[data-id="blocked"] .domain-entry').map(r => [r.querySelector('.cookie-name').textContent, r.querySelector('.group-count').textContent]), [['shop.co.uk', '2']]);

    $('.domain-keep-btn[title*="shop.co.uk"]').click(); await tick(100);
    T.eq('leaving alone again drops the block', [B.storage.local.data.exemptDomains, B.storage.local.data.blockedDomains], [['shop.co.uk'], []]);

    $('#blocked-input').value = 'co.uk';
    $('#blocked-add').click(); await tick(100);
    T.eq('blocking a parent drops an exempt child', [B.storage.local.data.exemptDomains, B.storage.local.data.blockedDomains], [[], ['co.uk']]);
    T.eq('rows under the parent are marked', $$('.domain-subgroup.blocked').map(n => n.dataset.id), ['bydomain-shop.co.uk']);

    $('.group[data-id="blocked"] .domain-entry .domain-block-btn').click(); await tick(100);
    T.eq('section button unblocks and the section goes',
        [B.storage.local.data.blockedDomains, $$('.domain-subgroup.blocked').length, $$('.group[data-id="blocked"]').length], [[], 0, 0]);

    $('#exempt-input').value = 'keep.me';
    $('#exempt-add').click(); await tick(100);
    $('#collapse-all').click(); await tick();
    T.eq('collapse all includes the Left Alone section', $$('#cookie-list .group-header[aria-expanded="true"]').length, 0);
    T.done();
});
