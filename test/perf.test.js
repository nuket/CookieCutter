// @page panel
// @window 520x900
// The panel must do nothing while idle or hidden, and rebuild the list only
// when the jar changed. Canvas clears count redraws; a mutation observer
// counts list rebuilds.
let clears = 0;
const origClear = CanvasRenderingContext2D.prototype.clearRect;
CanvasRenderingContext2D.prototype.clearRect = function (...a) { clears++; return origClear.apply(this, a); };
let renders = 0;
new MutationObserver(() => renders++).observe(document.getElementById('cookie-list'), { childList: true });

import('./side-panel.js').then(async () => {
    const { tick } = T;
    const B = browser;
    await tick(300);
    T.check('empty chart is painted once after layout', clears >= 1, `clears=${clears}`);

    const c0 = clears, r0 = renders;
    await tick(2500);
    T.eq('idle: no redraws and no rebuilds in 2.5 s', [clears - c0, renders - r0], [0, 0]);

    const c1 = clears, r1 = renders;
    for (let i = 0; i < 5; i++) {
        const sec = String(Math.floor(Date.now() / 1000));
        await B.storage.local.set({ chartData: { [sec]: { added: 1 + i, updated: 0, removed: 0 } },
                                    stats: { active: 10, added: i + 1, updated: 0, removed: 0, expired: 0 } });
        await tick(300);
    }
    await tick(1000);
    T.check('activity: chart animates at a capped rate', clears - c1 >= 20 && clears - c1 <= 70, `clears=${clears - c1} in 2.5 s`);
    T.eq('activity: an unchanged jar is not rebuilt', renders - r1, 0);

    const r2 = renders;
    await B.cookies.siteSet('newbie', '.fresh.example', 86400 * 3);
    for (let i = 0; i < 3; i++) {
        await B.storage.local.set({ stats: { active: 11, added: 10 + i, updated: 0, removed: 0, expired: 0 } });
        await tick(300);
    }
    await tick(1800);
    T.eq('a changed jar is rebuilt exactly once per burst', renders - r2, 1);

    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    const c3 = clears;
    await tick(1500);
    T.eq('hidden: no redraws', clears - c3, 0);
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await tick(500);
    T.check('visible again: animating', clears - c3 > 0, `clears=${clears - c3}`);
    T.done();
});
