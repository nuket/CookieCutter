// @page panel
// @window 400x600
// The splash: what a new installation shows the first time its panel
// opens, over the whole panel, until Continue or Escape. Once only, and
// never to an installation that is already at work.
(async () => {
    const { $, tick } = T;
    const B = browser;
    B.storage.local.data.startedAt = null;      // a new installation, waiting
    delete B.storage.local.data.splashSeen;     // that has shown nothing yet
    await import('./side-panel.js');
    await tick(200);

    const splash = $('#splash');
    const stored = () => B.storage.local.data.splashSeen;
    const FADE   = 400;   // longer than the splash takes to fade out

    // ---- first opening ----
    T.eq('a new installation opens with the splash, as a modal dialog', [splash.open, splash.matches(':modal')], [true, true]);
    T.eq('the page is no longer held blank', document.documentElement.classList.contains('loading'), false);
    const box = splash.getBoundingClientRect();
    T.eq('it covers the whole panel', [box.left, box.top, box.width, box.height], [0, 0, innerWidth, innerHeight]);
    T.check('the panel underneath cannot be reached with the pointer',
        splash.contains(document.elementFromPoint(innerWidth / 2, innerHeight - 4)));
    T.eq('it names the extension and says what it is for',
        [$('#splash-name').textContent, $('#splash-tagline').textContent],
        ['CookieCutter', 'Drop cookies faster and reduce your tracking footprint.']);
    T.eq('the keyboard starts on Continue', [document.activeElement.id, document.activeElement.textContent], ['splash-continue', 'Continue']);
    const art = $('.splash-cookie');
    T.check('the cookie is drawn, and fits above the name',
        art.complete && art.naturalWidth === 256 && art.getBoundingClientRect().bottom <= $('#splash-name').getBoundingClientRect().top,
        `${art.naturalWidth}px, bottom ${art.getBoundingClientRect().bottom}`);
    T.check('nothing in it is cut off', splash.scrollHeight <= splash.clientHeight && splash.scrollWidth <= splash.clientWidth,
        `${splash.scrollWidth}x${splash.scrollHeight} in ${splash.clientWidth}x${splash.clientHeight}`);
    T.eq('nothing has started', B.storage.local.data.startedAt, null);

    // ---- Continue ----
    $('#splash-continue').click(); await tick(FADE);
    T.eq('Continue closes it and records that it was seen', [splash.open, stored()], [false, true]);
    T.eq('the first-run card is what comes next, and nothing has started', [$('#first-run').hidden, B.storage.local.data.startedAt], [false, null]);
    T.check('the panel can be reached again', !splash.contains(document.elementFromPoint(innerWidth / 2, innerHeight - 4)));
    T.eq('in the side panel itself, Continue opens no panel and closes no tab', [B.sidebarAction.opened, B.tabs.removed], [0, []]);

    // ---- several panels, and Escape ----
    // The panel follows the stored flag, which is how one open panel hears of another.
    await B.storage.local.set({ splashSeen: false }); await tick(100);
    T.eq('a panel shows it for as long as the flag says it is unseen', splash.open, true);
    await B.storage.local.set({ splashSeen: true }); await tick(FADE);
    T.eq('dismissing it in another panel closes it here', splash.open, false);

    await B.storage.local.set({ splashSeen: false }); await tick(100);
    const escape = new Event('cancel', { cancelable: true });   // what Escape sends a dialog
    splash.dispatchEvent(escape); await tick(FADE);
    T.eq('Escape closes it and counts as seen too', [splash.open, stored(), escape.defaultPrevented], [false, true, true]);

    // ---- an installation at work ----
    await B.storage.local.set({ splashSeen: false, startedAt: Date.now() }); await tick(100);
    T.eq('an installation that has started never shows it', splash.open, false);
    T.done();
})();
