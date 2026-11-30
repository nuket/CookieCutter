// @page panel
// Pixel alignment and the footer.
import('./side-panel.js').then(async () => {
    const { $, $$, tick } = T;
    await tick(150);
    const box   = (sel) => $(sel).getBoundingClientRect();
    const word  = (sel) => $(sel).parentElement.querySelector('.unit > :not(.unit-other)').getBoundingClientRect();
    const days  = box('#max-age'), hours = box('#session-max-age');
    T.near('the days and hours boxes start on one line', days.left, hours.left, 0.5);
    T.near('and end on one line', days.right, hours.right, 0.5);
    T.eq('each unit word sits right beside its box',
        [Math.round(word('#max-age').left - days.right), Math.round(word('#session-max-age').left - hours.right)], [8, 8]);
    T.check('the shorter word leaves its spare room on the far side', word('#max-age').right < word('#session-max-age').right - 2,
        `${word('#max-age').right} ${word('#session-max-age').right}`);
    T.eq('only the row\'s own word shows', $$('.unit').map(u => [...u.children].filter(c => getComputedStyle(c).visibility === 'visible').map(c => c.textContent)),
        [['days'], ['hours']]);
    const rights = [...$$('.setting-row .unit'), $('#exempt-add'), $('#blocked-add')].map(e => e.getBoundingClientRect().right);
    T.near('unit labels and Add buttons end on one line', Math.max(...rights) - Math.min(...rights), 0, 0.5);
    T.eq('footer shows the manifest version', $('#version').textContent, 'v' + browser.runtime.getManifest().version);
    T.eq('footer by-line keeps its two links', $$('#footer a').length, 2);
    const foot = $('.author').getBoundingClientRect();
    const ctl  = $('.list-controls').getBoundingClientRect();
    T.near('footer is as wide as the list controls', foot.width, ctl.width, 0.5);
    T.done();
});
