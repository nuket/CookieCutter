// @page panel
// Pixel alignment, the slim header, the chart's key and the footer.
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
    T.near('the two limits\' switches line up', box('#max-age-enabled + .slider').left, box('#session-max-age-enabled + .slider').left, 0.5);
    T.eq('each switch is named by its row\'s label', ['#max-age-enabled', '#session-max-age-enabled'].map(s =>
        document.getElementById($(s).getAttribute('aria-labelledby'))?.textContent), ['Persistent cookie max age', 'Session cookie max age']);

    // Outside the Firefox sidebar the header stays, as one slim line.
    const head = box('header');
    T.check('the header is one slim line', head.height > 0 && head.height <= 34, String(head.height));
    T.check('with the icon and the name inside it', box('header img').width === 20 && box('header h1').bottom <= head.bottom, JSON.stringify(box('header h1')));
    T.check('and the chart is no taller than four lines of text', box('#chart').height <= 64, String(box('#chart').height));

    // The chart's key: Added, Updated and Removed each carry a swatch, and
    // the three are filled differently, not only coloured differently.
    T.eq('the three counters the chart draws carry its key', $$('.stat canvas.swatch').map(c => c.closest('.stat').id),
        ['stat-added', 'stat-updated', 'stat-removed']);
    // How much of a swatch is colour at more than half strength (the tint
    // under an outline or a hatch is well below that): all of it when
    // solid, the rim when outlined, about half in stripes when hatched.
    const fill = (series) => {
        const c = $(`canvas.swatch[data-series="${series}"]`);
        const { data, width, height } = c.getContext('2d').getImageData(0, 0, c.width, c.height);
        const opaque = (x, y) => data[(y * width + x) * 4 + 3] > 128;
        let full = 0, runs = 0;
        for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (opaque(x, y)) full++;
        const mid = Math.floor(height / 2);
        for (let x = 1; x < width; x++) if (opaque(x, mid) !== opaque(x - 1, mid)) runs++;
        return { share: full / (width * height), edges: runs, centre: opaque(Math.floor(width / 2), mid), blank: data.every(v => v === 0) };
    };
    const [added, updated, removed] = ['added', 'updated', 'removed'].map(fill);
    T.check('added is solid', added.share === 1, JSON.stringify(added));
    T.check('updated is an outline around a tint', !updated.blank && !updated.centre && updated.edges === 2 && updated.share < 0.5, JSON.stringify(updated));
    T.check('removed is hatched', !removed.blank && removed.edges >= 3 && removed.share > 0.25 && removed.share < 0.75, JSON.stringify(removed));

    const rights = [...$$('.setting-row .unit'), $('#exempt-add'), $('#blocked-add')].map(e => e.getBoundingClientRect().right);
    T.near('unit labels and Add buttons end on one line', Math.max(...rights) - Math.min(...rights), 0, 0.5);
    T.eq('footer shows the manifest version', $('#version').textContent, 'v' + browser.runtime.getManifest().version);
    T.eq('footer by-line keeps its two links', $$('#footer a').length, 2);
    const foot = $('.author').getBoundingClientRect();
    const ctl  = $('.list-controls').getBoundingClientRect();
    T.near('footer is as wide as the list controls', foot.width, ctl.width, 0.5);
    T.done();
});
