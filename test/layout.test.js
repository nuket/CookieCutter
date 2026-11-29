// @page panel
// Pixel alignment and the footer.
import('./side-panel.js').then(async () => {
    const { $, $$, tick } = T;
    await tick(150);
    $('#delete-over-max-age').click(); await tick(50);   // arms it, which shows the status text
    const btn  = $('#delete-over-max-age').getBoundingClientRect();
    const unit = $('#session-max-age').parentElement.querySelector('.unit').getBoundingClientRect();
    T.near('delete button is flush with the unit labels', btn.right, unit.right, 0.5);
    T.eq('footer shows the manifest version', $('#version').textContent, 'v' + browser.runtime.getManifest().version);
    T.eq('footer by-line keeps its two links', $$('#footer a').length, 2);
    const foot = $('.author').getBoundingClientRect();
    const ctl  = $('.list-controls').getBoundingClientRect();
    T.near('footer is as wide as the list controls', foot.width, ctl.width, 0.5);
    T.done();
});
