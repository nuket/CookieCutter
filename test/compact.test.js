// @page panel
// Stat tiles: three significant digits with a suffix, exact count in the tooltip.
browser.storage.local.data.stats = { active: 999, added: 60123, updated: 16234567, removed: 999500, expired: 1234 };
import('./side-panel.js').then(async () => {
    const { $, tick } = T;
    await tick(300);
    const tile = (k) => [$('#val-' + k).textContent, $('#val-' + k).title];
    T.eq('below 1,000 stays plain', tile('active'), ['999', '999']);
    T.eq('60,123 reads 60.1K', tile('added'), ['60.1K', '60,123']);
    T.eq('16,234,567 reads 16.2M', tile('updated'), ['16.2M', '16,234,567']);
    T.eq('999,500 rounds up into the next unit', tile('removed'), ['1.00M', '999,500']);
    T.eq('1,234 reads 1.23K', tile('expired'), ['1.23K', '1,234']);
    T.done();
});
