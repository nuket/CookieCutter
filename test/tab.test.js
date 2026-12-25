// @page panel
// @window 1200x620
// The panel opened as an ordinary tab, wide and short: after installation,
// and wherever the browser has no side panel.
import('./side-panel.js').then(async () => {
    const { $, tick } = T;
    await tick(200);
    const body = document.body.getBoundingClientRect();
    T.check('in a wide window the page stays a column', body.width <= 640, String(body.width));
    // clientWidth, not innerWidth: where scrollbars take up room, the page is centred in what is left.
    T.near('centred', body.left, document.documentElement.clientWidth - body.right, 1);
    T.check('a window too short for everything scrolls rather than cutting the end off',
        getComputedStyle(document.body).overflowY === 'auto' && document.scrollingElement.scrollHeight > innerHeight,
        `${getComputedStyle(document.body).overflowY} ${document.scrollingElement.scrollHeight} ${innerHeight}`);
    T.check('and the cookie list keeps a usable height', $('#cookie-list').getBoundingClientRect().height >= 140);
    scrollTo(0, document.scrollingElement.scrollHeight); await tick(100);
    const foot = $('.author').getBoundingClientRect();
    T.check('the footer can be reached', foot.bottom <= innerHeight + 1 && foot.top > 0, JSON.stringify(foot));
    T.done();
});
