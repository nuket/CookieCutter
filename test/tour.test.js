// @page panel
// @window 520x900
// The tutorial: a card in place of the counters and chart that goes through
// the settings and the By Domain buttons, outlining what each step is about.
import('./side-panel.js').then(async () => {
    const { $, $$, tick } = T;
    await tick(200);

    const marks   = () => $$('.tour-mark');
    const inView  = (node) => { const r = node.getBoundingClientRect(); return r.height > 0 && r.top >= 0 && r.bottom <= innerHeight; };
    const visible = (sel) => $(sel).offsetHeight > 0;

    T.eq('Settings carries a Tutorial button', [$('#tour-open').textContent, $('#tour').hidden], ['Tutorial', true]);
    const summary = $('#settings summary').getBoundingClientRect();
    const opener  = $('#tour-open').getBoundingClientRect();
    T.check('on the Settings line, clear of its label', opener.top >= summary.top && opener.bottom <= summary.bottom && opener.left > summary.left + 100,
        JSON.stringify([summary, opener]));
    $('#tour-open').click(); await tick(50);
    T.eq('clicking it does not fold Settings', $('#settings').open, true);
    T.eq('the card opens on the first step', [$('#tour').hidden, $('#tour-title').textContent, $('#tour-count').textContent, $('#tour-back').disabled],
        [false, 'How CookieCutter works', '1 / 8', true]);
    T.eq('and takes the place of the counters and chart', [visible('.stats-row'), visible('.chart-section'), visible('.legend')], [false, false, false]);

    // Walk every step.
    const seen = [];
    for (let i = 0; i < 8; i++) {
        if (i > 0) { $('#tour-next').click(); await tick(60); }
        seen.push({
            title: $('#tour-title').textContent, marks: marks().length, shown: marks().every(inView) && inView($('#tour')),
            settings: $('#settings').open, next: $('#tour-next').textContent, text: $('#tour-body').textContent.length,
        });
        if (i === 6) {
            T.eq('the By Domain step opens that section and its first domain', [
                $$('#cookie-list > .group > .group-header[aria-expanded="true"]').map(b => b.closest('.group').dataset.id),
                $$('.domain-subgroup .group-header[aria-expanded="true"]').map(b => b.closest('.domain-subgroup').dataset.id),
            ], [['byDomain'], ['bydomain-embed.net']]);
            $('#expand-all').click(); await tick(60);
            T.eq('a rebuilt list keeps its outline', marks().length, 2);
        }
    }
    T.eq('titles in order', seen.map(s => s.title), [
        'How CookieCutter works', 'Persistent cookie max age', 'Session cookie max age',
        'Clear session cookies on sleep, lock or browser start', 'Leave alone', 'Blocked', 'By Domain', 'Domain buttons']);
    T.eq('each step outlines its controls', seen.map(s => s.marks), [0, 1, 1, 1, 1, 1, 2, 3]);
    T.check('card and outlined controls are in view at every step', seen.every(s => s.shown), JSON.stringify(seen.map(s => s.shown)));
    T.eq('Settings is open for its own steps and folded for the list\'s', seen.map(s => s.settings), [true, true, true, true, true, true, false, false]);
    T.check('every step has text', seen.every(s => s.text > 60), JSON.stringify(seen.map(s => s.text)));
    T.eq('the last step offers Done', seen.map(s => s.next).slice(-2), ['Next', 'Done']);
    T.eq('the buttons step outlines the three buttons of one domain',
        marks().map(b => b.className.replace(' tour-mark', '')), ['domain-keep-btn', 'domain-block-btn', 'domain-delete-btn']);
    T.eq('and shows them in its text', [$$('#tour-body .hint-infinity').length, $$('#tour-body .block-icon').length, $$('#tour-body .hint-delete').length,
        /[{}]/.test($('#tour-body').textContent)], [1, 1, 1, false]);

    $('#tour-back').click(); await tick(60);
    T.eq('Back goes back', $('#tour-count').textContent, '7 / 8');
    $('#tour-next').click(); await tick(60);
    $('#tour-next').click(); await tick(120);
    T.eq('Done closes it and puts everything back', [$('#tour').hidden, visible('.stats-row'), visible('.chart-section'), $('#settings').open, marks().length],
        [true, true, true, true, 0]);
    T.check('the chart has its size again', $('#chart').width > 0);
    let remembered = null;
    try { remembered = localStorage.getItem('settingsOpen'); } catch { /* storage unavailable */ }
    T.check('the folding it did for its steps is not remembered', remembered !== '0', String(remembered));

    $('#tour-open').click(); await tick(50);
    $('#tour-next').click(); await tick(50);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); await tick(50);
    T.eq('Escape closes it', [$('#tour').hidden, marks().length], [true, 0]);
    $('#tour-open').click(); await tick(50);
    T.eq('reopening starts from the first step', $('#tour-count').textContent, '1 / 8');
    $('#tour-close').click(); await tick(50);
    T.eq('✕ closes it', $('#tour').hidden, true);
    T.done();
});
