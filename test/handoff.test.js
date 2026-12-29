// @page panel
// @window 900x600
// A new installation's panel opens as a tab. Continue on its splash hands
// over to the side panel: it asks the browser for the panel at once, within
// the click, and closes the tab when the panel is open. A browser that
// refuses leaves the tab as the panel.
(async () => {
    const { $, tick } = T;
    const B = browser;
    B.storage.local.data.startedAt = null;      // a new installation, waiting
    delete B.storage.local.data.splashSeen;     // that has shown nothing yet
    B.tabs.current = { id: 7, windowId: 3 };    // and this page is its tab
    await import('./side-panel.js');
    await tick(200);

    const splash = $('#splash');
    const FADE   = 400;   // longer than the splash takes to fade out
    const again  = async () => {                // the splash up once more, the stub as new
        B.tabs.opened.length = B.tabs.removed.length = 0;
        await B.storage.local.set({ splashSeen: false }); await tick(100);
    };
    T.eq('the tab opens with the splash', splash.open, true);

    // ---- Escape: not an action a browser opens a side panel for ----
    splash.dispatchEvent(new Event('cancel', { cancelable: true })); await tick(FADE);
    T.eq('Escape closes the splash and leaves the tab as the panel',
        [splash.open, B.sidebarAction.opened, B.tabs.removed, $('#first-run').hidden], [false, 0, [], false]);

    // ---- a browser that refuses ----
    await again();
    const open = B.sidebarAction.open;
    B.sidebarAction.open = async () => { throw new Error('not from a user input handler'); };
    $('#splash-continue').click(); await tick(FADE);
    T.eq('refused the side panel, Continue still closes the splash, and the tab stays',
        [splash.open, B.storage.local.data.splashSeen, B.tabs.removed, $('#first-run').hidden], [false, true, [], false]);
    B.sidebarAction.open = open;

    // ---- Firefox: the sidebar ----
    await again();
    $('#splash-continue').click();
    T.eq('Continue asks for the sidebar within the click, before anything is awaited', B.sidebarAction.opened, 1);
    await tick(FADE);
    T.eq('and with the sidebar open, closes its own tab', B.tabs.removed, [7]);
    T.eq('opening no other, since the window has more tabs', B.tabs.opened, []);
    T.eq('the splash is recorded as seen and nothing has started',
        [B.storage.local.data.splashSeen, B.storage.local.data.startedAt], [true, null]);

    // ---- Chrome: the side panel, here from a window's only tab ----
    await again();
    const asked = [];
    B.sidePanel = { async open(options) { asked.push(options); } };
    B.tabs.others = 0;
    const order = [];
    const { create, remove } = B.tabs;
    B.tabs.create = function (options) { order.push(['create', options?.windowId]); return create.call(this, options); };
    B.tabs.remove = function (id)      { order.push(['remove', id]);                return remove.call(this, id); };
    $('#splash-continue').click();
    T.eq('where there is a side panel, Continue asks for it in the tab\'s window, within the click', asked, [{ windowId: 3 }]);
    await tick(FADE);
    T.eq('the sidebar is not asked for as well', B.sidebarAction.opened, 1);
    T.eq('a window\'s last tab is replaced before it is closed, so the window stays', order, [['create', 3], ['remove', 7]]);
    T.done();
})();
