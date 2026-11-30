// @page panel
// @window 520x2400
// The side panel on its own against the stub's default jar; no worker.
import('./side-panel.js').then(async () => {
    const { $, $$, tick } = T;
    const B = browser;
    await tick(150);

    T.eq('document language and direction', [document.documentElement.lang, document.documentElement.dir], ['en-US', 'ltr']);
    T.eq('hint carries the By Domain link', $('#hint #goto-by-domain')?.textContent, 'By Domain list');

    const groups = () => $$('#cookie-list > .group').map(g => g.dataset.id + ':' + g.querySelector('.group-count').textContent);
    T.eq('sections and counts', groups(), ['week:1', 'month:2', '2mo:1', '3mo:1', 'rest:3', 'session:2', 'unmodified:9', 'byDomain:6']);
    T.eq('every cookie appears in three sections', $$('.cookie-item').length, 30);
    T.eq('markup in a cookie name creates no elements', $$('.cookie-name b').length, 0);
    T.check('markup in a cookie name is shown verbatim', $$('.cookie-name').some(e => e.textContent === '<b>x</b>&"'));
    T.eq('By Domain roots', $$('.group[data-id="byDomain"] .domain-subgroup').map(g => g.dataset.id), [
        'bydomain-embed.net', 'bydomain-example.com', 'bydomain-extremely-long-registrable-domain-name-example.com',
        'bydomain-keep.me', 'bydomain-shop.co.uk', 'bydomain-weird.test']);
    const expiry = $('.group[data-id="week"] .cookie-expiry');
    T.eq('expiry cell rounds down to whole days', expiry.textContent, '2d');
    T.check('expiry cell tooltip gives the date', expiry.title.startsWith('Expires '), expiry.title);

    // Collapse and expand one section.
    $('.group[data-id="byDomain"] > .group-header').click(); await tick();
    T.eq('collapsed section hides its sub-groups',
        [$$('.group[data-id="byDomain"] .domain-subgroup').length, $('.group[data-id="byDomain"] > .group-header').getAttribute('aria-expanded')], [0, 'false']);
    $('.group[data-id="byDomain"] > .group-header').click(); await tick();
    T.eq('expanded again', $$('.group[data-id="byDomain"] .domain-subgroup').length, 6);

    // Leave alone from the list, undo from the section.
    $('.domain-keep-btn[title*="shop.co.uk"]').click(); await tick(100);
    T.eq('∞ stores the root domain', B.storage.local.data.exemptDomains, ['shop.co.uk']);
    T.check('kept row is marked', $('.domain-subgroup[data-id="bydomain-shop.co.uk"]').classList.contains('kept'));
    T.eq('∞ reads as pressed', $('.domain-subgroup.kept .domain-keep-btn').getAttribute('aria-pressed'), 'true');
    T.eq('Left Alone section lists it with its cookie count',
        $$('.group[data-id="leftAlone"] .domain-entry').map(r => [r.querySelector('.cookie-name').textContent, r.querySelector('.group-count').textContent]), [['shop.co.uk', '2']]);
    $('.group[data-id="leftAlone"] .domain-entry .domain-keep-btn').click(); await tick(100);
    T.eq('section ∞ removes the entry and the empty section', [B.storage.local.data.exemptDomains, $$('.group[data-id="leftAlone"]').length], [[], 0]);

    // Add through the field, with junk around the name.
    $('#exempt-input').value = ' https://Keep.Me/path?x=1 ';
    $('#exempt-add').click(); await tick(100);
    T.eq('field input is normalised to a bare host', B.storage.local.data.exemptDomains, ['keep.me']);
    T.eq('field is cleared after adding', $('#exempt-input').value, '');

    // ✕ deletes every cookie under a root domain.
    const before = B.cookies.jar.length;
    $('.group[data-id="byDomain"] .domain-delete-btn[title*="embed.net"]').click(); await tick(200);
    T.eq('✕ removed the root domain\'s cookies', before - B.cookies.jar.length, 1);

    // Hint link, expand all, collapse all.
    $('#goto-by-domain').click(); await tick();
    T.eq('hint link opens By Domain alone', $$('#cookie-list > .group > .group-header[aria-expanded="true"]').map(b => b.closest('.group').dataset.id), ['byDomain']);
    T.eq('its sub-groups stay collapsed', $$('.group[data-id="byDomain"] .domain-subgroup .group-items').length, 0);
    $('#expand-all').click(); await tick();
    T.eq('expand all opens everything', $$('.group-header[aria-expanded="false"]').length, 0);
    $('#collapse-all').click(); await tick();
    T.eq('collapse all closes everything', $$('.group-header[aria-expanded="true"]').length, 0);

    // Settings holds the two limits, the sleep switch and the two domain fields, and no action buttons.
    T.eq('Settings rows', $$('#settings .setting-row').map(r => (r.querySelector('input:not([type="checkbox"])') ?? r.querySelector('input')).id),
        ['max-age', 'session-max-age', 'clear-on-sleep', 'exempt-input', 'blocked-input']);
    T.eq('the only buttons in Settings add a domain, answer a held limit or follow the hint',
        $$('#settings button').map(b => b.id), ['confirm-cancel', 'confirm-apply', 'exempt-add', 'blocked-add', 'goto-by-domain']);

    // Tooltips belong to the row, so they show wherever in it the pointer rests.
    T.eq('every Settings row has its tooltip', $$('#settings .setting-row').map(r => r.title), [
        'Cookies with an expiry date are cut down to expire this many days after being set.',
        'Delete session cookies this long after the site last set them',
        'Delete all session cookies when the screen locks, the machine wakes from sleep, or the browser starts',
        'Cookies on these domains are never aged or cleared automatically',
        'Cookies from these domains are deleted the moment they are set',
    ]);
    // Walk the pointer across each row: whatever it is over, the tooltip that would show is the row's.
    const strays = [];
    let probed = 0;
    for (const row of $$('#settings .setting-row')) {
        const r = row.getBoundingClientRect();
        for (let x = r.left + 2; x < r.right - 1; x += 6) {
            const hit = document.elementFromPoint(x, r.top + r.height / 2);
            probed++;
            if (hit?.closest('[title]') !== row) strays.push(`${row.title.slice(0, 24)}… at x=${Math.round(x)}: ${hit?.tagName}`);
        }
    }
    T.check('and shows it across its whole width, over label, switch, box, unit and button alike', probed > 300 && strays.length === 0,
        `${probed} points, ${strays.slice(0, 5).join('; ')}`);
    T.done();
});
