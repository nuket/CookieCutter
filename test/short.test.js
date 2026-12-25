// @page panel
// @window 400x640
// A panel on a small screen. While the list would be left less than a
// useful height it is laid out in full and the panel scrolls as one page;
// with room enough it scrolls inside the panel as usual.
import('./side-panel.js').then(async () => {
    const { $, $$, tick } = T;
    await tick(300);

    const list     = $('#cookie-list');
    const paged    = () => document.body.classList.contains('page-scroll');
    const pageRoom = () => document.scrollingElement.scrollHeight - innerHeight;
    const listRoom = () => list.scrollHeight - list.clientHeight;
    const inView   = (node) => { const r = node.getBoundingClientRect(); return r.height > 0 && r.top >= -1 && r.bottom <= innerHeight + 1; };

    // Settings open leaves the list next to nothing here.
    T.eq('with Settings open the panel scrolls as one page', [$('#settings').open, paged()], [true, true]);
    T.check('the page has somewhere to scroll to', pageRoom() > 200, String(pageRoom()));
    T.eq('and the list is laid out in full, with no scrolling of its own', listRoom(), 0);
    T.check('nothing is wider than the panel', document.scrollingElement.scrollWidth <= document.documentElement.clientWidth,
        `${document.scrollingElement.scrollWidth} ${document.documentElement.clientWidth}`);

    // Section headers pin to the top of the panel while their section is in view.
    // (A section with plenty of the list still below it, so the page can scroll that far.)
    const section = $('.group[data-id="unmodified"]');
    scrollTo(0, scrollY + section.getBoundingClientRect().top + 50); await tick(100);
    T.check('the page scrolled the list up past the counters and Settings', !inView($('.stats-row')) && !inView($('#settings')));
    T.near('with the section itself running off the top', section.getBoundingClientRect().top, -50, 1);
    T.near('its header pins to the top of the panel', section.querySelector('.group-header').getBoundingClientRect().top, 0, 1);
    scrollTo(0, document.scrollingElement.scrollHeight); await tick(100);
    T.check('the footer can be reached', inView($('.author')));

    scrollTo(0, 0); await tick(50);
    $('#goto-by-domain').click(); await tick(150);
    T.check('the hint link brings By Domain into view', inView($('.group[data-id="byDomain"] > .group-header')),
        JSON.stringify($('.group[data-id="byDomain"] > .group-header').getBoundingClientRect()));
    $('#expand-all').click(); await tick(100);

    // Folded, Settings leaves the list room enough.
    scrollTo(0, 0);
    $('#settings').open = false; await tick(200);
    T.eq('with Settings folded the list scrolls inside the panel again', paged(), false);
    T.check('at a useful height', list.clientHeight >= 240, String(list.clientHeight));
    T.check('the page itself no longer scrolls', pageRoom() <= 0, String(pageRoom()));
    T.check('and the list does', listRoom() > 0, String(listRoom()));
    T.check('with the footer in view below it', inView($('.author')));

    $('#settings').open = true; await tick(200);
    T.eq('opening Settings goes back to one page', paged(), true);

    // The tutorial's card has to stay in view beside the list, so it keeps the fixed layout.
    $('#tour-open').click(); await tick(200);
    T.eq('the tutorial keeps the list inside the panel', [paged(), inView($('#tour'))], [false, true]);
    for (let i = 0; i < 6; i++) $('#tour-next').click();
    await tick(200);
    T.eq('at its list steps too', [$('#tour-title').textContent, paged(), inView($('#tour')), $$('.tour-mark').every(inView)], ['By Domain', false, true, true]);
    $('#tour-close').click(); await tick(200);
    T.eq('and gives the page back afterwards', paged(), true);
    T.done();
});
