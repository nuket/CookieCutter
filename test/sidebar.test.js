// @page panel
// @window 400x700
// Inside the Firefox sidebar, which names the extension in a title bar of
// its own: the panel leaves its header out and starts with the counters.
(async () => {
    const { $, tick } = T;
    browser.extension.sidebarViews.push(window);
    await import('./side-panel.js');
    await tick(200);
    T.eq('the page knows it is in the sidebar', document.documentElement.classList.contains('in-sidebar'), true);
    T.eq('the header takes no room', $('header').offsetHeight, 0);
    T.near('the counters are the first thing in the panel', $('.stats-row').getBoundingClientRect().top, 0, 0.5);
    T.done();
})();
