// @page panel
// @window 520x1800
// The two prompts that stand between a setting and the cookies already in
// the browser: the first-run card of a new installation, and the
// confirmation of a limit that would shorten or delete cookies. Panel only.
(async () => {
    const { $, $$, tick } = T;
    const B = browser;
    B.storage.local.data.startedAt = null;                  // a new installation, waiting
    B.storage.local.data.lastSet = { 'sid||login.example.com||/||0||': Date.now() - 30 * 3600 * 1000 };
    B.permissions.granted = false;                          // Firefox before access is granted
    await import('./side-panel.js');
    await tick(200);

    const rows    = (id) => $$(`#${id} li`).map(li => [li.querySelector('.impact-text').textContent, li.querySelector('.group-count').textContent]);
    const links   = (id) => $$(`#${id} li`).map(li => li.querySelector('.link')?.textContent ?? null);
    const type    = (id, value, events = ['input', 'change']) => { $(id).value = value; for (const e of events) $(id).dispatchEvent(new Event(e)); };
    const flip    = (id) => { $(id).checked = !$(id).checked; $(id).dispatchEvent(new Event('change')); };
    const stored  = (key) => B.storage.local.data[key];
    const asked   = () => $('#confirm').hidden ? null : rows('confirm-impact');
    const pointed = () => $$('.setting-row.pointed').map(r => r.querySelector('input[type="number"]').id);
    const shorten = (days) => `Persistent cookies to shorten expiry to ${days}`;
    const TIMER   = 'Session cookies to delete 24 hours after they were last set';

    // ---- first run ----
    T.eq('without access the card waits behind the access banner', [$('#perm-banner').hidden, $('#first-run').hidden], [false, true]);
    $('#perm-grant').click(); await tick(200);
    T.eq('with access it shows', [$('#perm-banner').hidden, $('#first-run').hidden], [true, false]);
    T.eq('it counts what starting would do', rows('first-run-impact'), [[shorten('14 days'), '6'], [TIMER, '2']]);
    T.eq('each of the two rules has a link to its setting', links('first-run-impact'), ['change this', 'change this']);

    // "change this" shows where the rule is set.
    $('#settings').open = false;
    $$('#first-run-impact .link')[0].click(); await tick(50);
    T.eq('the first link opens Settings, outlines the max-age row and puts the cursor in its number',
        [$('#settings').open, pointed(), document.activeElement.id], [true, ['max-age'], 'max-age']);
    $$('#first-run-impact .link')[1].click(); await tick(50);
    T.eq('the second outlines the session row instead, switch and all',
        [pointed(), document.activeElement.id, $('.setting-row.pointed').contains($('#session-max-age-enabled'))], [['session-max-age'], 'session-max-age', true]);
    // A headless window is never the active one, so it fires no focus
    // events of its own: the move is announced the way the browser would.
    const move = (from, to) => { to.focus(); from.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: to })); };
    move($('#session-max-age'), $('#session-max-age-enabled'));
    T.eq('the outline stays while the focus is inside the row', pointed(), ['session-max-age']);
    move($('#session-max-age-enabled'), $('#exempt-input'));
    T.eq('and goes when the focus leaves it', pointed(), []);
    const link = $('#first-run-impact .link');
    $('#max-age').dispatchEvent(new Event('input')); await tick(30);
    T.check('a refresh that changes nothing leaves the links in place', link.isConnected);

    type('#max-age', '30', ['input']);
    T.eq('the counts follow a number as it is typed', rows('first-run-impact')[0], [shorten('30 days'), '5']);
    $('#max-age').dispatchEvent(new Event('change')); await tick(50);
    T.eq('before the start a limit is saved without asking', [stored('maxAgeDays'), asked()], [30, null]);

    $('.domain-keep-btn[title*="keep.me"]').click(); await tick(100);
    T.eq('a domain left alone drops out of the count', rows('first-run-impact')[0], [shorten('30 days'), '4']);
    $('#blocked-input').value = 'ads.example.com'; $('#blocked-add').click(); await tick(100);
    T.eq('a blocked domain is counted as deleted, not shortened', rows('first-run-impact').slice(0, 2),
        [[shorten('30 days'), '3'], ['Cookies on blocked domains to delete', '1']]);
    T.eq('that row has no setting to point at', links('first-run-impact'), ['change this', null, 'change this']);
    $('.group[data-id="blocked"] .domain-block-btn').click(); await tick(100);
    flip('#session-max-age-enabled'); await tick(50);
    T.eq('with the session limit off its row goes', [rows('first-run-impact'), stored('sessionMaxAgeEnabled')], [[[shorten('30 days'), '4']], false]);
    flip('#session-max-age-enabled'); await tick(50);
    flip('#max-age-enabled'); await tick(50);
    T.eq('with the max age off its row goes instead', [rows('first-run-impact'), stored('maxAgeEnabled')], [[[TIMER, '2']], false]);
    flip('#max-age-enabled'); await tick(50);
    T.eq('and comes back with it', [rows('first-run-impact')[0], stored('maxAgeEnabled')], [[shorten('30 days'), '4'], true]);

    $('#first-run-tour').click(); await tick(50);
    T.eq('the tutorial opens from the card and takes its place', [$('#tour').hidden, $('#first-run').hidden], [false, true]);
    $('#tour-close').click(); await tick(50);
    T.eq('and gives it back', [$('#tour').hidden, $('#first-run').hidden], [true, false]);

    const before = Date.now();
    $('#start').click(); await tick(100);
    T.check('Start records the time', stored('startedAt') >= before && stored('startedAt') <= Date.now(), String(stored('startedAt')));
    T.eq('and the card goes', $('#first-run').hidden, true);

    // ---- confirming a limit, once started ----
    type('#max-age', '14', ['input']);
    T.eq('a lower max age says how many cookies it shortens', asked(), [[shorten('14 days'), '5']]);
    T.eq('with nothing to point at: the field is right there', links('confirm-impact'), [null]);
    $('#max-age').dispatchEvent(new Event('change')); await tick(50);
    T.eq('and is held back', [stored('maxAgeDays'), asked()?.length], [30, 1]);
    type('#max-age', '1', ['input']);
    T.eq('the count follows the typing', asked(), [[shorten('1 day'), '7']]);
    $('#confirm-cancel').click(); await tick(50);
    T.eq('Cancel puts the saved limit back', [$('#max-age').value, stored('maxAgeDays'), asked()], ['30', 30, null]);
    type('#max-age', '14'); await tick(50);
    $('#confirm-apply').click(); await tick(50);
    T.eq('Apply saves it', [stored('maxAgeDays'), asked()], [14, null]);

    type('#max-age', '60', ['input']);
    T.eq('a higher max age shortens nothing, so nothing is asked', asked(), null);
    $('#max-age').dispatchEvent(new Event('change')); await tick(50);
    T.eq('and is saved at once', stored('maxAgeDays'), 60);
    type('#max-age', ''); await tick(50);
    T.eq('an emptied field goes back to the saved limit', [$('#max-age').value, stored('maxAgeDays')], ['60', 60]);

    // The max age has a switch of its own. Off shortens nothing; on is a
    // limit arriving, so it asks like a lowered one.
    flip('#max-age-enabled'); await tick(50);
    T.eq('switching the max age off shortens nothing: saved at once', [stored('maxAgeEnabled'), asked()], [false, null]);
    type('#max-age', '1'); await tick(50);
    T.eq('while it is off, a lower number touches nothing either', [stored('maxAgeDays'), asked()], [1, null]);
    type('#max-age', '60'); await tick(50);
    flip('#max-age-enabled'); await tick(50);
    T.eq('switching it on says how many cookies that shortens', asked(), [[shorten('60 days'), '3']]);
    T.eq('and is held back', stored('maxAgeEnabled'), false);
    $('#confirm-cancel').click(); await tick(50);
    T.eq('Cancel leaves it off', [$('#max-age-enabled').checked, stored('maxAgeEnabled'), asked()], [false, false, null]);
    flip('#max-age-enabled'); await tick(50);
    $('#confirm-apply').click(); await tick(50);
    T.eq('Apply switches it on', [$('#max-age-enabled').checked, stored('maxAgeEnabled'), asked()], [true, true, null]);

    // Session limit. The one stale session cookie was last set 30 h ago, but
    // before the start, so its clock runs from the start.
    flip('#session-max-age-enabled'); await tick(50);
    T.eq('switching the session limit off deletes nothing: saved at once', [stored('sessionMaxAgeEnabled'), asked()], [false, null]);
    flip('#session-max-age-enabled'); await tick(50);
    T.eq('back on, a cookie from before the start is not yet due', [stored('sessionMaxAgeEnabled'), asked()], [true, null]);
    flip('#session-max-age-enabled'); await tick(50);
    await B.storage.local.set({ startedAt: 0 }); await tick(50);          // as if started long ago
    flip('#session-max-age-enabled'); await tick(50);
    T.eq('a session limit that deletes cookies now says how many', asked(), [['Session cookies to delete now', '1']]);
    T.eq('and is held back', stored('sessionMaxAgeEnabled'), false);
    type('#max-age', '14', ['input']);
    T.eq('two held changes are asked about together', asked(), [[shorten('14 days'), '5'], ['Session cookies to delete now', '1']]);
    $('#clear-on-sleep').click(); await tick(50);
    T.eq('a setting that touches no cookie is saved meanwhile', stored('clearOnSleep'), true);
    $('#confirm-apply').click(); await tick(50);
    T.eq('Apply saves both', [stored('maxAgeDays'), stored('sessionMaxAgeEnabled'), asked()], [14, true, null]);
    type('#session-max-age', '12'); await tick(50);
    T.eq('lowering it further deletes nothing new: saved at once', [stored('sessionMaxAgeHours'), asked()], [12, null]);

    // A limit changed in another window is shown, not asked about.
    await B.storage.local.set({ maxAgeDays: 3 }); await tick(50);
    T.eq('a limit saved elsewhere is taken as it is', [$('#max-age').value, asked()], ['3', null]);
    T.done();
})();
