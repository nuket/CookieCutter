// @page panel
// Pixel alignment and the footer.
import('./side-panel.js').then(async () => {
    const { $, $$, tick } = T;
    await tick(150);
    const rights = [...$$('.setting-row .unit'), $('#exempt-add'), $('#blocked-add')].map(e => e.getBoundingClientRect().right);
    T.near('unit labels and Add buttons end on one line', Math.max(...rights) - Math.min(...rights), 0, 0.5);
    T.eq('footer shows the manifest version', $('#version').textContent, 'v' + browser.runtime.getManifest().version);
    T.eq('footer by-line keeps its two links', $$('#footer a').length, 2);
    const foot = $('.author').getBoundingClientRect();
    const ctl  = $('.list-controls').getBoundingClientRect();
    T.near('footer is as wide as the list controls', foot.width, ctl.width, 0.5);
    T.done();
});
