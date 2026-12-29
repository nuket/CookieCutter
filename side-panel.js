// --------------------------------------------------------------------------
// CookieCutter
// Copyright (c) 2025 - 2027 Max Vilimpoc
//
// MIT License
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.
// --------------------------------------------------------------------------

import {
    getAllCookies, storeIdsIn, removeCookies, exceedsMaxAge, cookieKey,
    domainInList, domainMatches, normalizeDomain, DEFAULT_SETTINGS, loadSettings,
} from './cookie-utils.js';
import { t, dayCount, hourCount, localizeDocument, fillTemplate } from './i18n.js';

// Firefox exposes the promise-returning API as `browser`; Chrome as `chrome`
// (newer Chrome has both). Prefer `browser` so every call below returns a
// promise in either browser. This shadows the global only in this module.
const chrome = globalThis.browser ?? globalThis.chrome;

console.log('Run side-panel.js');

// --------------------------------------------------------------------------
// Localization (runs first so later code reads translated labels)
// --------------------------------------------------------------------------

localizeDocument();

// The Firefox sidebar shows the extension's name in a title bar of its own,
// so the panel's header is left out there. Opened as a tab, it stays.
function inFirefoxSidebar() {
    if (!chrome.sidebarAction) return false;   // elsewhere 'sidebar' is not a view type, and asking is an error
    try {
        return chrome.extension.getViews({ type: 'sidebar' }).includes(window);
    } catch {
        return false;
    }
}

document.documentElement.classList.toggle('in-sidebar', inFirefoxSidebar());

// The By Domain buttons as they appear inside a sentence.
const ICONS = {
    inf:   () => Object.assign(document.createElement('span'), { className: 'hint-infinity', textContent: '∞' }),
    block: () => Object.assign(document.createElement('span'), { className: 'block-icon hint-block' }),
    x:     () => Object.assign(document.createElement('span'), { className: 'hint-delete', textContent: '✕' }),
};

fillTemplate(document.getElementById('hint'), t('hint'), {
    ...ICONS,
    link: () => Object.assign(document.createElement('button'),
        { type: 'button', className: 'link', id: 'goto-by-domain', textContent: t('hintLink') }),
});

fillTemplate(document.getElementById('footer'), t('footer'), {
    author: () => Object.assign(document.createElement('a'),
        { href: 'https://vilimpoc.org', target: '_blank', textContent: 'Max Vilimpoc' }),
    tool: () => Object.assign(document.createElement('a'),
        { href: 'https://claude.ai', target: '_blank', textContent: 'Claude Code' }),
});

// Version from the manifest, so the footer can never disagree with it.
const version = chrome.runtime.getManifest?.()?.version;
if (version) document.getElementById('version').textContent = 'v' + version;

// --------------------------------------------------------------------------
// DOM builder
// --------------------------------------------------------------------------

// el('span', { className, title, dataset: {...}, 'aria-x': v, on: { click } }, ...children)
// Children are nodes or strings; null and undefined are skipped. Text only
// ever lands via textContent / text nodes, never via innerHTML.
function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
        if (k === 'dataset')       Object.assign(node.dataset, v);
        else if (k === 'on')       for (const [ev, fn] of Object.entries(v)) node.addEventListener(ev, fn);
        else if (k.includes('-'))  node.setAttribute(k, v);
        else                       node[k] = v;
    }
    node.append(...children.filter(c => c != null));
    return node;
}

// --------------------------------------------------------------------------
// Stats counters
// --------------------------------------------------------------------------

const displayed = { active: 0, added: 0, updated: 0, removed: 0, expired: 0 };
const target    = { active: 0, added: 0, updated: 0, removed: 0, expired: 0 };

const valEls = Object.fromEntries(
    Object.keys(displayed).map(key => [key, document.getElementById('val-' + key)]));

// Counters reach the millions on a long-lived profile, so the tiles show
// three significant digits with a suffix (60.1K, 16.0M) and keep the exact
// count in the tooltip. The decimal separator follows the UI locale.
const COMPACT_UNITS = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']];

function compactNumber(n) {
    for (const [div, suffix] of COMPACT_UNITS) {
        if (Math.abs(n) < div * 0.9995) continue;   // would not round up to 1.00 of this unit
        const v      = n / div;
        const digits = Math.abs(v) >= 99.95 ? 0 : Math.abs(v) >= 9.995 ? 1 : 2;
        return v.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits }) + suffix;
    }
    return n.toLocaleString();
}

function updateDOM() {
    for (const key of Object.keys(displayed)) {
        valEls[key].textContent = compactNumber(displayed[key]);
        valEls[key].title       = displayed[key].toLocaleString();
    }
}

// Step displayed counters toward target, returning true if any changed.
function stepCounters() {
    let changed = false;
    for (const key of Object.keys(displayed)) {
        const gap = target[key] - displayed[key];
        if (gap === 0) continue;
        const step = gap > 0
            ? Math.max(1, Math.ceil(gap / 8))
            : Math.min(-1, Math.floor(gap / 8));
        displayed[key] += step;
        // Clamp to target to avoid overshoot.
        displayed[key] = gap > 0
            ? Math.min(displayed[key], target[key])
            : Math.max(displayed[key], target[key]);
        changed = true;
    }
    return changed;
}

// --------------------------------------------------------------------------
// Chart
// --------------------------------------------------------------------------

// chartData: { [secondStr]: { added, updated, removed } }
let chartData = {};

const CHART_BARS = 60;
const BAR_GAP    = 1;

const COLORS = { added: '', updated: '', removed: '', grid: '', marker: '', label: '' };
const CHART_CAPTION = t('chartCaption');

function syncColors() {
    const s = getComputedStyle(document.documentElement);
    COLORS.added   = s.getPropertyValue('--green').trim();
    COLORS.updated = s.getPropertyValue('--blue').trim();
    COLORS.removed = s.getPropertyValue('--red').trim();
    COLORS.grid    = s.getPropertyValue('--chart-grid').trim();
    COLORS.marker  = s.getPropertyValue('--chart-marker').trim();
    COLORS.label   = s.getPropertyValue('--dim').trim();
}

// Y-axis scale held at round steps so the axis doesn't rescale on every bar
// that enters or leaves the window. Returns { scale, tick }: the value at the
// top of the chart and the spacing of the labelled grid lines (both integers,
// at most four lines).
const NICE_STEPS = [1, 2, 5];

function niceScale(maxValue) {
    const target = Math.max(maxValue, 1) / 4;
    let tick = 1;
    outer:
    for (let mag = 1; mag < 1e9; mag *= 10) {
        for (const step of NICE_STEPS) {
            tick = step * mag;
            if (tick >= target) break outer;
        }
    }
    const scale = tick * Math.ceil(Math.max(maxValue, 1) / tick);
    return { scale, tick };
}

syncColors();
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { syncColors(); buildFills(); repaintChart(); });

const canvas  = document.getElementById('chart');
const ctx     = canvas.getContext('2d');
let canvasW   = 0;
let canvasH   = 0;

// Each kind of event has a fill of its own as well as a colour, so the bars
// can be told apart without telling the colours apart: added is solid,
// updated outlined, removed hatched. Outlined and hatched bars sit on a
// light tint of their colour, which keeps the bar's mass and its hue. The
// key is a swatch beside each of the three counters, drawn by the same code
// as the bars. Listed in drawing order, from the baseline up.
const SERIES = [
    { field: 'removed', fill: 'hatch'   },
    { field: 'updated', fill: 'outline' },
    { field: 'added',   fill: 'solid'   },
];
const TINT_ALPHA = 0.3;
const SWATCH_PX  = 12;   // as .swatch in the stylesheet
const swatches   = [...document.querySelectorAll('canvas.swatch')];

let hatch = null;   // the "removed" colour as diagonal lines
let lineW = 1;      // outline thickness, device pixels

// Rebuilt when the colours or the pixel ratio change.
function buildFills() {
    lineW = Math.max(1, Math.round(dpr));
    // A square tile with one "/" stroke through it, and the same stroke
    // through two of its corners so that neighbouring tiles join up.
    const size = Math.max(4, Math.round(5 * dpr));
    const tile = Object.assign(document.createElement('canvas'), { width: size, height: size });
    const c    = tile.getContext('2d');
    c.strokeStyle = COLORS.removed;
    c.lineWidth   = 1.6 * dpr;
    for (const x of [-size, 0, size]) {
        c.beginPath();
        c.moveTo(x - 1, size + 1);
        c.lineTo(x + size + 1, -1);
        c.stroke();
    }
    hatch = ctx.createPattern(tile, 'repeat');

    // The key follows: resizing a canvas also wipes it.
    const side = Math.round(SWATCH_PX * dpr);
    for (const swatch of swatches) {
        const { field, fill } = SERIES.find(s => s.field === swatch.dataset.series);
        swatch.width = swatch.height = side;
        fillSegment(swatch.getContext('2d'), fill, COLORS[field], 0, 0, side, side, side);
    }
}

// One segment of a bar, or a swatch of the key, on the 2D context `c`.
// Coordinates are whole device pixels; `baseY` is the bar's baseline.
function fillSegment(c, fill, color, x, y, w, h, baseY) {
    c.fillStyle = color;
    if (fill === 'solid') {
        c.fillRect(x, y, w, h);
        return;
    }
    c.globalAlpha = TINT_ALPHA;
    c.fillRect(x, y, w, h);
    c.globalAlpha = 1;
    if (fill === 'outline') {
        const t = Math.min(lineW, w / 2, h / 2);
        c.fillRect(x, y, w, t);
        c.fillRect(x, y + h - t, w, t);
        c.fillRect(x, y, t, h);
        c.fillRect(x + w - t, y, t, h);
    } else {
        // The lines are anchored to the bar and its baseline, so they
        // travel with the bar instead of the bar sliding across them.
        c.save();
        c.translate(x, baseY);
        c.fillStyle = hatch ?? color;
        c.fillRect(0, y - baseY, w, h);
        c.restore();
    }
}

const EMPTY_BUCKET = Object.freeze({ added: 0, updated: 0, removed: 0 });
const buckets      = new Array(CHART_BARS);   // reused each frame: 0 = newest

// True when any bucket inside the visible window has activity.
function chartHasData() {
    const cutoff = Math.floor(Date.now() / 1000) - CHART_BARS;
    for (const [key, b] of Object.entries(chartData)) {
        if (Number(key) > cutoff && b.added + b.updated + b.removed > 0) return true;
    }
    return false;
}

// Plot geometry depends only on the canvas size, pixel ratio and the width
// of the largest tick label, so it is measured once per distinct scale
// rather than on every frame.
let geomKey = '';
let geom    = null;

function chartGeometry(scale) {
    const key = `${canvasW}x${canvasH}@${dpr}/${scale}`;
    if (key === geomKey) return geom;
    const fontPx = Math.round(12 * dpr);
    const pad    = Math.round(4 * dpr);
    ctx.font     = `${fontPx}px system-ui, -apple-system, sans-serif`;
    const left   = Math.round(pad + ctx.measureText(String(scale)).width + pad);
    const top    = fontPx + pad;
    const plotW  = canvasW - left;
    const plotH  = canvasH - top;
    geomKey = key;
    geom = { fontPx, pad, left, top, plotW, plotH, bw: (plotW - BAR_GAP * (CHART_BARS - 1)) / CHART_BARS };
    return geom;
}

// Returns false when the canvas has no size yet (before the first layout).
function drawChart() {
    if (canvasW === 0 || canvasH === 0) return false;

    const W = canvasW;
    const H = canvasH;

    ctx.clearRect(0, 0, W, H);

    const nowMs    = Date.now();
    const nowSec   = Math.floor(nowMs / 1000);
    const fraction = (nowMs % 1000) / 1000;

    // Fill the visible window and find the maximum combined value for y-scaling.
    let maxTotal = 0;
    for (let i = 0; i < CHART_BARS; i++) {
        const b = chartData[String(nowSec - i)] ?? EMPTY_BUCKET;
        buckets[i] = b;
        const total = b.added + b.updated + b.removed;
        if (total > maxTotal) maxTotal = total;
    }
    const { scale, tick } = niceScale(maxTotal);

    // Plot area: a gutter on the left wide enough for the largest tick label,
    // and a band at the top that holds the caption and the upper half of the
    // topmost tick label. Bars and grid lines stay inside the plot area, so
    // no line ever crosses text.
    const { fontPx, pad, left, top, plotW, plotH, bw } = chartGeometry(scale);
    const yFor = (v) => Math.round(top + plotH * (1 - v / scale));

    // Grid lines at every tick, including the top of the scale.
    ctx.strokeStyle = COLORS.grid;
    ctx.lineWidth = 1;
    for (let v = tick; v <= scale; v += tick) {
        const y = yFor(v) + 0.5;
        ctx.beginPath();
        ctx.moveTo(left, y);
        ctx.lineTo(W, y);
        ctx.stroke();
    }

    // Bars never draw into the label gutter.
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, 0, plotW, H);
    ctx.clip();

    // Draw bars: i=0 is newest (rightmost), i=59 is oldest (leftmost).
    // Smooth-scroll formula: as `fraction` goes 0→1, bars shift one
    // full bar-slot to the left, then a new bar snaps in at the right.
    for (let i = 0; i < CHART_BARS; i++) {
        const x = W - (fraction + i + 1) * (bw + BAR_GAP);
        if (x + bw < left) break; // remaining bars are off the left edge
        if (x > W)      continue; // bar is off the right edge

        const b = buckets[i];
        const total = b.added + b.updated + b.removed;
        if (total === 0) continue;

        // Draw segments from bottom up: removed, updated, added.
        let yBase = H;
        for (const { field, fill } of SERIES) {
            const segH = (b[field] / scale) * plotH;
            if (segH < 0.5) continue;
            fillSegment(ctx, fill, COLORS[field], Math.round(x), Math.round(yBase - segH), Math.ceil(bw), Math.ceil(segH), H);
            yBase -= segH;
        }
    }

    ctx.restore();

    // "Now" marker — subtle vertical line at the right edge.
    ctx.strokeStyle = COLORS.marker;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(W - 1, 0);
    ctx.lineTo(W - 1, H);
    ctx.stroke();

    // Axis labels: tick values in the left gutter, caption in the top band.
    ctx.fillStyle    = COLORS.label;

    // The plot is only a few lines of text high. When the grid lines are
    // closer together than that, every second or third is labelled, counting
    // down from the top of the scale.
    const every = Math.max(1, Math.ceil((fontPx + pad / 2) / (plotH * tick / scale)));
    ctx.textAlign    = 'left';
    ctx.textBaseline = 'middle';
    for (let v = scale; v > 0; v -= tick * every) {
        ctx.fillText(String(v), pad, yFor(v));
    }

    ctx.textAlign    = 'right';
    ctx.textBaseline = 'bottom';
    ctx.fillText(CHART_CAPTION, W - pad - 2, top - 2);
    return true;
}

// --------------------------------------------------------------------------
// Cookie list
// --------------------------------------------------------------------------

const cookieListEl = document.getElementById('cookie-list');

const GROUPS = [
    { id: 'week',    label: t('groupWeek'),    minDays: 0,  maxDays: 7        },
    { id: 'month',   label: t('groupMonth'),   minDays: 7,  maxDays: 30       },
    { id: '2mo',     label: t('group2mo'),     minDays: 30, maxDays: 60       },
    { id: '3mo',     label: t('group3mo'),     minDays: 60, maxDays: 90       },
    { id: 'rest',    label: t('groupRest'),    minDays: 90, maxDays: Infinity },
    { id: 'session', label: t('groupSession'), session: true                  },
];

// domainLastModified: { [domain]: timestampMs }
let domainLastModified = {};

// lastSet: { [cookieKey]: timestampMs } — per-cookie last-set time kept by
// the service worker. Falls back to the domain time for cookies it hasn't
// stamped yet.
let lastSet = {};

// "Leave alone" domains: never aged or cleared automatically.
let exemptDomains = [];

// Blocked domains: their cookies are deleted the moment they are set.
let blockedDomains = [];

const isManaged = (c) => !domainInList(c.domain, exemptDomains);
const isBlocked = (c) => domainInList(c.domain, blockedDomains);
// Cookies the max-age and session rules apply to.
const isRuled   = (c) => isManaged(c) && !isBlocked(c);

// When the user started the extension: undefined until storage has been
// read, null while they have not (the worker changes nothing until they
// do), otherwise the time.
let startedAt;
const waiting = () => startedAt === null;

// The tutorial step on show, or -1.
let tourAt = -1;

// Relative times ("3d", "12m ago") are rewritten for every row once a
// second, and there are only a few hundred distinct ones, so each is looked
// up in the message catalogue once.
const relCache = new Map();

function rel(key, n) {
    const id = n === undefined ? key : key + n;
    let text = relCache.get(id);
    if (text === undefined) relCache.set(id, text = t(key, n));
    return text;
}

function timeAgo(ms) {
    const diff = Date.now() - ms;
    if (diff < 10000)    return rel('justNow');
    if (diff < 60000)    return rel('agoSeconds', Math.floor(diff / 1000));
    if (diff < 3600000)  return rel('agoMinutes', Math.floor(diff / 60000));
    if (diff < 86400000) return rel('agoHours',   Math.floor(diff / 3600000));
    return rel('agoDays', Math.floor(diff / 86400000));
}

// Time until a cookie's expiry. Session cookies have none.
function timeUntil(expirationSec) {
    if (!expirationSec) return rel('untilSession');
    const diff = expirationSec * 1000 - Date.now();
    if (diff <= 0)          return rel('untilExpired');
    if (diff < 60000)       return rel('untilUnderMinute');
    if (diff < 3600000)     return rel('untilMinutes', Math.floor(diff / 60000));
    if (diff < 172800000)   return rel('untilHours',   Math.floor(diff / 3600000));    // < 2 days
    if (diff < 5184000000)  return rel('untilDays',    Math.floor(diff / 86400000));   // < 60 days
    if (diff < 63072000000) return rel('untilMonths',  Math.floor(diff / 2592000000)); // < 2 years
    return rel('untilYears', Math.floor(diff / 31536000000));
}

function lastSetOf(c) {
    return lastSet[cookieKey(c)] ?? domainLastModified[c.domain];
}

// One list row. The time and expiry cells carry data attributes so the
// ticker can refresh them in place each second.
function cookieRow(c, { sub = false, domain = false, time = true } = {}) {
    const ts  = lastSetOf(c);
    const exp = c.expirationDate ?? 0;
    return el('li', { className: sub ? 'cookie-item subitem' : 'cookie-item' },
        el('span', { className: 'cookie-name' }, c.name || t('noName')),
        domain ? el('span', { className: 'cookie-domain' }, c.domain || '') : null,
        time   ? el('span', { className: 'cookie-time', dataset: { key: cookieKey(c) } }, ts ? timeAgo(ts) : '') : null,
        el('span', {
            className: 'cookie-expiry',
            dataset:   { exp },
            title:     exp ? t('expiresAt', new Date(exp * 1000).toLocaleString()) : t('sessionNoExpiry'),
        }, timeUntil(exp)),
    );
}

// Tracks which groups the user has collapsed.
const collapsedGroups = new Set();

// Last fetched cookie list, cached so toggling groups doesn't re-fetch.
let lastCookies = [];

function toggleGroup(id) {
    if (!collapsedGroups.delete(id)) collapsedGroups.add(id);
    renderCookies(lastCookies);
}

// A collapsible group: a header button (chevron, label, optional time,
// count) plus the body when open. Sub-groups get extra buttons beside the
// header. `body` is a function so a collapsed group builds nothing.
function group(id, label, count, body, { sub = false, time = null, buttons = [] } = {}) {
    const open   = !collapsedGroups.has(id);
    const header = el('button', { className: 'group-header', 'aria-expanded': open, on: { click: () => toggleGroup(id) } },
        el('span', { className: 'group-toggle' }),
        el('span', { className: 'group-label', title: label }, label),
        time ? el('span', { className: 'group-time', dataset: { domain: time.domain } }, timeAgo(time.ts)) : null,
        el('span', { className: 'group-count' }, String(count)),
    );
    return el('div', { className: sub ? 'group domain-subgroup' : 'group', dataset: { id } },
        sub ? el('div', { className: 'domain-header-row' }, header, ...buttons) : header,
        open ? body() : null,
    );
}

const rowList   = (cookies, opts) => el('ul',  { className: 'group-items' },      ...cookies.map(c => cookieRow(c, opts)));
const subgroups = (nodes)         => el('div', { className: 'domain-subgroups' }, ...nodes);

function byName(a, b)       { return a.name.localeCompare(b.name); }
function byDomainName(a, b) { return a.domain.localeCompare(b.domain) || byName(a, b); }

// Collect cookies into { key: [cookies] } by the given key function.
function groupBy(cookies, keyOf) {
    const out = {};
    for (const c of cookies) (out[keyOf(c)] ??= []).push(c);
    return out;
}

// Delete button on a domain sub-group. The delete runs immediately; the
// fade is purely cosmetic. A storage update may re-render the list
// (replacing this element) before any transition finishes, so the delete
// is never gated on transitionend.
function deleteButton(label, cookiesOf) {
    return el('button', {
        className: 'domain-delete-btn',
        title:     t('deleteDomainTip', label),
        on: { click: (e) => {
            e.currentTarget.closest('.domain-subgroup').classList.add('deleting');
            removeCookies(cookiesOf(), 'side panel');
        } },
    }, '✕');
}

// Known two-part TLDs that need three labels to identify a registrable domain.
const MULTI_PART_TLDS = new Set([
    'co.uk','org.uk','me.uk','net.uk','ltd.uk','plc.uk',
    'com.au','net.au','org.au','edu.au','gov.au','id.au',
    'co.jp','ne.jp','or.jp','ac.jp','go.jp','ad.jp','ed.jp',
    'co.nz','net.nz','org.nz','govt.nz','ac.nz',
    'co.in','net.in','org.in','firm.in','gen.in',
    'com.br','net.br','org.br','gov.br','edu.br',
    'com.cn','net.cn','org.cn','gov.cn','edu.cn',
    'co.za','org.za','net.za','gov.za','ac.za',
    'com.mx','net.mx','org.mx','gob.mx','edu.mx',
    'co.kr','or.kr','ne.kr','go.kr','ac.kr',
    'co.il','net.il','org.il','ac.il','gov.il',
    'com.ar','net.ar','org.ar','gov.ar','edu.ar',
    'com.sg','net.sg','org.sg','gov.sg','edu.sg',
    'com.hk','net.hk','org.hk','gov.hk','edu.hk',
    'com.tw','net.tw','org.tw','gov.tw','edu.tw',
    'co.id','net.id','or.id','ac.id','go.id',
    'com.my','net.my','org.my','gov.my','edu.my',
    'com.ph','net.ph','org.ph','gov.ph','edu.ph',
    'com.pk','net.pk','org.pk','gov.pk','edu.pk',
    'com.tr','net.tr','org.tr','gov.tr','edu.tr',
    'co.ke','or.ke','ne.ke','go.ke','ac.ke',
    'com.ng','net.ng','org.ng','gov.ng','edu.ng',
]);

function rootDomain(domain) {
    const d = domain.startsWith('.') ? domain.slice(1) : domain;
    const parts = d.split('.');
    if (parts.length <= 2) return d;
    const lastTwo = parts.slice(-2).join('.');
    const take = MULTI_PART_TLDS.has(lastTwo) ? 3 : 2;
    return parts.slice(-take).join('.');
}

function renderCookies(cookies) {
    const nowSec   = Date.now() / 1000;
    const sections = [];

    // Recently modified: up to 50 cookies from the most recently active domains.
    const cookiesByDomain = groupBy(cookies, c => c.domain);
    const recentDomains   = [];
    let   recentTotal     = 0;
    for (const [domain, ts] of Object.entries(domainLastModified).sort(([, a], [, b]) => b - a)) {
        if (recentTotal >= 50) break;
        const items = (cookiesByDomain[domain] ?? []).sort(byName).slice(0, 50 - recentTotal);
        if (items.length === 0) continue;
        recentDomains.push({ domain, ts, items });
        recentTotal += items.length;
    }
    if (recentDomains.length > 0) {
        sections.push(group('recent', t('recentlyModified'), recentTotal, () => subgroups(
            recentDomains.map(({ domain, ts, items }) =>
                group('recent-' + domain, domain, items.length, () => rowList(items, { sub: true }), {
                    sub: true, time: { domain, ts },
                    buttons: [deleteButton(domain, () => lastCookies.filter(c => c.domain === domain))],
                })))));
    }

    // Expiry groups: soonest first; session cookies by domain then name.
    const buckets = Object.fromEntries(GROUPS.map(g => [g.id, []]));
    for (const c of cookies) {
        const days = c.expirationDate ? (c.expirationDate - nowSec) / 86400 : null;
        const g = GROUPS.find(g => days === null ? g.session : !g.session && days >= g.minDays && days < g.maxDays);
        if (g) buckets[g.id].push(c);
    }
    for (const g of GROUPS) {
        const items = buckets[g.id];
        if (items.length === 0) continue;
        items.sort(g.session ? byDomainName : (a, b) => a.expirationDate - b.expirationDate);
        sections.push(group(g.id, g.label, items.length, () => rowList(items, { domain: true })));
    }

    // No activity seen: cookies from domains the extension has never seen
    // set, change or remove anything. Their only "last set" time would be
    // when the extension first saw them, so no time is shown.
    const unmodified = groupBy(cookies.filter(c => !domainLastModified[c.domain]), c => c.domain);
    const unmodifiedDomains = Object.keys(unmodified).sort();
    if (unmodifiedDomains.length > 0) {
        sections.push(group('unmodified', t('noActivitySeen'), unmodifiedDomains.length, () => subgroups(
            unmodifiedDomains.map(domain => {
                const items = unmodified[domain].sort(byName);
                return group('unmod-' + domain, domain, items.length,
                    () => rowList(items, { sub: true, time: false }), { sub: true });
            }))));
    }

    // By Domain: all cookies grouped by registrable domain, with the
    // "leave alone" toggle and a delete button per domain.
    const byRoot      = groupBy(cookies, c => rootDomain(c.domain));
    const rootDomains = Object.keys(byRoot).sort();
    if (rootDomains.length > 0) {
        sections.push(group('byDomain', t('byDomain'), rootDomains.length, () => subgroups(
            rootDomains.map(root => {
                const items   = byRoot[root].sort(byDomainName);
                const kept    = domainInList(root, exemptDomains);
                const blocked = domainInList(root, blockedDomains);
                const node    = group('bydomain-' + root, root, items.length,
                    () => rowList(items, { sub: true, domain: true }), {
                        sub: true,
                        buttons: [
                            el('button', {
                                className:      'domain-keep-btn',
                                'aria-pressed': kept,
                                title:          kept ? t('keepOnTip') : t('keepOffTip', root),
                                on:             { click: () => toggleExempt(root) },
                            }, '∞'),
                            el('button', {
                                className:      'domain-block-btn',
                                'aria-pressed': blocked,
                                title:          blocked ? t('blockOnTip') : t('blockOffTip', root),
                                on:             { click: () => toggleBlocked(root) },
                            }, el('span', { className: 'block-icon' })),
                            deleteButton(root, () => lastCookies.filter(c => rootDomain(c.domain) === root)),
                        ],
                    });
                node.classList.toggle('kept', kept);
                node.classList.toggle('blocked', blocked);
                return node;
            }))));
    }

    // Left Alone and Blocked: the domain lists themselves. Each entry shows
    // how many cookies it currently covers and the button that undoes it.
    const listSection = (id, label, domains, cls, btnClass, tip, icon, undo) => {
        if (domains.length === 0) return;
        sections.push(group(id, label, domains.length, () => el('ul', { className: 'group-items' },
            ...domains.map(d => el('li', { className: 'domain-entry ' + cls },
                el('span', { className: 'cookie-name', title: d }, d),
                el('span', { className: 'group-count' }, String(cookies.filter(c => domainMatches(c.domain, d)).length)),
                el('button', { className: btnClass, 'aria-pressed': true, title: tip, on: { click: () => undo(d) } }, icon()),
            )))));
    };
    listSection('leftAlone', t('leftAlone'), exemptDomains, 'kept', 'domain-keep-btn', t('keepOnTip'),
        () => '∞', removeExempt);
    listSection('blocked', t('blockedLabel'), blockedDomains, 'blocked', 'domain-block-btn', t('blockOnTip'),
        () => el('span', { className: 'block-icon' }), removeBlocked);

    cookieListEl.replaceChildren(...sections);
    markTourTargets();   // the rows a tutorial step points at are new elements now
}

// What the list looks like depends on the set of cookies, their expiry
// dates, and the order domains were last touched in. Anything else (the
// "ago" and "until" texts) is refreshed in place by the ticker, so a reload
// that leaves this signature unchanged skips the rebuild. Expiry is taken
// to the minute: a site re-setting the same cookie every few seconds moves
// its expiry by seconds, which no displayed value can show.
let listSignature = '';

function computeSignature(cookies) {
    const keys = cookies.map(c => cookieKey(c) + '@' + Math.floor((c.expirationDate ?? 0) / 60)).sort();
    const recent = Object.entries(domainLastModified).sort(([, a], [, b]) => b - a).map(([d]) => d);
    return keys.join('\n') + '\n--\n' + recent.join('\n');
}

async function loadCookies() {
    lastCookies = await getAllCookies(storeIdsIn(lastSet));
    refreshPrompts();   // their counts follow the jar
    const sig = computeSignature(lastCookies);
    if (sig === listSignature) return;
    listSignature = sig;
    renderCookies(lastCookies);
}

// Storage updates arrive on every cookie event a site produces, twice a
// second on a busy page. Coalesce them: reload at once if the last reload
// is old, otherwise once the burst has settled. Hidden panels only mark
// themselves stale and reload when shown again.
const RELOAD_MIN_MS = 1500;
let reloadTimer = null;
let reloadStale = false;
let lastReloadMs = 0;

function scheduleReload() {
    if (document.hidden) { reloadStale = true; return; }
    if (reloadTimer) return;
    const wait = Math.max(0, lastReloadMs + RELOAD_MIN_MS - Date.now());
    reloadTimer = setTimeout(() => {
        reloadTimer = null;
        lastReloadMs = Date.now();
        loadCookies();
    }, wait);
}

document.getElementById('expand-all').addEventListener('click', () => {
    collapsedGroups.clear();
    renderCookies(lastCookies);
});

// Collapse every group and sub-group, including ones not currently
// rendered because their parent is collapsed.
function collapseEverything() {
    for (const g of GROUPS) collapsedGroups.add(g.id);
    for (const id of ['recent', 'unmodified', 'byDomain', 'leftAlone', 'blocked']) collapsedGroups.add(id);
    for (const c of lastCookies) {
        collapsedGroups.add('recent-' + c.domain);
        collapsedGroups.add('unmod-' + c.domain);
        collapsedGroups.add('bydomain-' + rootDomain(c.domain));
    }
}

document.getElementById('collapse-all').addEventListener('click', () => {
    collapseEverything();
    renderCookies(lastCookies);
});

// Hint link in Settings: collapse everything, open By Domain, scroll to it.
document.getElementById('goto-by-domain').addEventListener('click', () => {
    collapseEverything();
    collapsedGroups.delete('byDomain');
    renderCookies(lastCookies);
    cookieListEl.querySelector('.group[data-id="byDomain"]')?.scrollIntoView({ block: 'start' });
});

// --------------------------------------------------------------------------
// Settings
// --------------------------------------------------------------------------

const settingsEl   = document.getElementById('settings');
const maxAgeInput  = document.getElementById('max-age');
const exemptInput   = document.getElementById('exempt-input');
const exemptAddBtn  = document.getElementById('exempt-add');
const blockedInput  = document.getElementById('blocked-input');
const blockedAddBtn = document.getElementById('blocked-add');

// Number and switch inputs bound 1:1 to a settings key in storage.local.
const numberFields = {
    maxAgeDays:         maxAgeInput,
    sessionMaxAgeHours: document.getElementById('session-max-age'),
};
const switchFields = {
    maxAgeEnabled:        document.getElementById('max-age-enabled'),
    sessionMaxAgeEnabled: document.getElementById('session-max-age-enabled'),
    clearOnSleep:         document.getElementById('clear-on-sleep'),
};

// Those settings as stored. The form can run ahead of them: a limit that
// would change cookies already in the browser is not saved until the user
// has seen how many and agreed (see "Confirming a limit" below).
const saved = {};
for (const key of [...Object.keys(numberFields), ...Object.keys(switchFields)]) saved[key] = DEFAULT_SETTINGS[key];

function save(values) {
    Object.assign(saved, values);
    chrome.storage.local.set(values);
}

function readNumber(input, fallback) {
    const val = Math.max(1, parseInt(input.value, 10) || fallback);
    input.value = val;
    return val;
}

for (const [key, input] of Object.entries(numberFields)) {
    input.addEventListener('input', () => {
        reviewLimits(false);   // still typing: show what it would do, save nothing
        renderFirstRun();
    });
    input.addEventListener('change', () => {
        readNumber(input, saved[key]);
        refreshPrompts(true);
    });
    // Enter commits without leaving the field, so leaving it may be the
    // first chance to save a value whose effect has dropped to nothing.
    input.addEventListener('blur', () => refreshPrompts(true));
}
for (const [key, input] of Object.entries(switchFields)) {
    input.addEventListener('change', () => {
        if (LIMIT_KEYS.includes(key)) refreshPrompts(true);
        else                          save({ [key]: input.checked });
    });
}

// Show stored settings in the form.
function applySettingsToForm(s) {
    for (const [key, input] of Object.entries(numberFields)) {
        if (s[key] !== undefined) input.value = saved[key] = s[key];
    }
    for (const [key, input] of Object.entries(switchFields)) {
        if (s[key] !== undefined) input.checked = saved[key] = Boolean(s[key]);
    }
    if (s.exemptDomains  !== undefined) exemptDomains  = s.exemptDomains;
    if (s.blockedDomains !== undefined) blockedDomains = s.blockedDomains;
}

// Defaults until storage answers, so the form never disagrees with `saved`
// (a difference between the two reads as a change the user typed).
applySettingsToForm(saved);

loadSettings().then((s) => {
    applySettingsToForm(s);
    renderCookies(lastCookies);
    refreshPrompts();
});

// Remember whether the settings block is open (per-viewer convenience only).
try {
    const remembered = localStorage.getItem('settingsOpen');
    if (remembered !== null) settingsEl.open = remembered === '1';
} catch { /* storage unavailable */ }
settingsEl.addEventListener('toggle', () => {
    if (tourAt >= 0) return;   // the tutorial opens and closes it for its own steps
    try { localStorage.setItem('settingsOpen', settingsEl.open ? '1' : '0'); } catch { /* ignore */ }
});

// ---- Leave-alone and blocked domains ----

// Both lists are shown as sections of the cookie list, so a change
// re-renders it.
function setDomainLists(next) {
    const clean = (list) => [...new Set(list)].sort();
    exemptDomains  = clean(next.exemptDomains  ?? exemptDomains);
    blockedDomains = clean(next.blockedDomains ?? blockedDomains);
    chrome.storage.local.set({ exemptDomains, blockedDomains });
    renderCookies(lastCookies);
    refreshPrompts();   // which cookies the rules cover has changed
}

// Entries that cover `d`.
const covering  = (list, d) => list.filter(e => domainMatches(d, e));
// Entries unrelated to `d`: neither covering it nor covered by it.
const unrelated = (list, d) => list.filter(e => !domainMatches(d, e) && !domainMatches(e, d));

// The two lists are exclusive: a domain is left alone or blocked, never
// both, so adding to one drops any related entry from the other.
function addExempt(raw) {
    const d = normalizeDomain(raw);
    if (d) setDomainLists({ exemptDomains: [...exemptDomains, d], blockedDomains: unrelated(blockedDomains, d) });
}

function addBlocked(raw) {
    const d = normalizeDomain(raw);
    if (d) setDomainLists({ blockedDomains: [...blockedDomains, d], exemptDomains: unrelated(exemptDomains, d) });
}

function removeExempt(d)  { setDomainLists({ exemptDomains:  exemptDomains.filter(e => e !== d) }); }
function removeBlocked(d) { setDomainLists({ blockedDomains: blockedDomains.filter(e => e !== d) }); }

// Toggles from the By Domain list: add the root, or drop every entry that
// currently covers it.
function toggleExempt(root) {
    if (domainInList(root, exemptDomains)) {
        setDomainLists({ exemptDomains: exemptDomains.filter(e => !covering([e], root).length) });
    } else {
        addExempt(root);
    }
}

function toggleBlocked(root) {
    if (domainInList(root, blockedDomains)) {
        setDomainLists({ blockedDomains: blockedDomains.filter(e => !covering([e], root).length) });
    } else {
        addBlocked(root);
    }
}

function bindAddField(input, button, add) {
    button.addEventListener('click', () => {
        add(input.value);
        input.value = '';
        input.focus();
    });
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); button.click(); }
    });
}
bindAddField(exemptInput,  exemptAddBtn,  addExempt);
bindAddField(blockedInput, blockedAddBtn, addBlocked);

// --------------------------------------------------------------------------
// Confirming a limit
// --------------------------------------------------------------------------
//
// Switching on or lowering either limit acts on cookies that are already in
// the browser the moment it is saved, and cannot be undone. Such a change is
// held in the form until the user has been shown how many cookies it touches
// and has agreed. A change that touches none is saved as before.

const confirmEl       = document.getElementById('confirm');
const confirmImpactEl = document.getElementById('confirm-impact');

// The limits whose change can alter cookies that are already there.
const MAX_AGE_KEYS = ['maxAgeDays', 'maxAgeEnabled'];
const SESSION_KEYS = ['sessionMaxAgeHours', 'sessionMaxAgeEnabled'];
const LIMIT_KEYS   = [...MAX_AGE_KEYS, ...SESSION_KEYS];

function formValue(key) {
    if (key in switchFields) return switchFields[key].checked;
    const n = parseInt(numberFields[key].value, 10);
    return n >= 1 ? n : saved[key];   // an empty field is not a change yet
}

function unsavedLimits() {
    const out = {};
    for (const key of LIMIT_KEYS) {
        const value = formValue(key);
        if (value !== saved[key]) out[key] = value;
    }
    return out;
}

const typingALimit = () => Object.values(numberFields).includes(document.activeElement);

// What saving `next` over the stored limits would do to the listed cookies,
// by the tests the worker's pass applies. A raised max age extends nothing,
// so only one that is lowered or switched on shortens. A session cookie
// counts if it is past the new limit and was not already past the old one.
function impactOfLimits(next) {
    const now = Date.now();
    const tighter = next.maxAgeEnabled && (!saved.maxAgeEnabled || next.maxAgeDays < saved.maxAgeDays);
    const shorten = tighter
        ? lastCookies.filter(c => isRuled(c) && exceedsMaxAge(c, next.maxAgeDays)).length
        : 0;
    const stale = (c, limits) => limits.sessionMaxAgeEnabled
        && now - Math.max(lastSet[cookieKey(c)] ?? now, startedAt ?? 0) >= limits.sessionMaxAgeHours * 3600 * 1000;
    const expire = lastCookies.filter(c =>
        !c.expirationDate && isRuled(c) && stale(c, next) && !stale(c, saved)).length;
    return { shorten, expire };
}

// Rows of "what happens: to how many cookies". A row may name the number
// field in Settings that decides it, which adds a "change this" link to
// that field. Rows are only rebuilt when they differ, so that a refresh
// arriving in the middle of a click cannot swallow it.
function impactRows(listEl, rows) {
    const signature = JSON.stringify(rows.map(([label, count, field]) => [label, count, field?.id]));
    if (listEl.dataset.rows === signature) return;
    listEl.dataset.rows = signature;
    listEl.replaceChildren(...rows.map(([label, count, field]) => el('li', {},
        el('span', { className: 'impact-label' },
            el('span', { className: 'impact-text' }, label),
            field ? ' ' : null,
            field ? el('button', { type: 'button', className: 'link', on: { click: () => pointAt(field) } }, t('changeThis')) : null),
        el('span', { className: 'group-count' }, count.toLocaleString()))));
}

// "change this": show where a rule is set. Settings opens if it was folded,
// the rule's whole row is outlined and the cursor lands in its number. The
// outline goes when the focus leaves the row.
let pointedRow = null;

function pointAt(field) {
    pointedRow?.classList.remove('pointed');
    settingsEl.open = true;
    pointedRow = field.closest('.setting-row');
    pointedRow.classList.add('pointed');
    pointedRow.scrollIntoView({ block: 'nearest' });
    field.focus();
    field.select();
}

settingsEl.addEventListener('focusout', (e) => {
    if (!pointedRow || pointedRow.contains(e.relatedTarget)) return;
    pointedRow.classList.remove('pointed');
    pointedRow = null;
});

// Look at the limits in the form. With `commit`, save those that touch no
// cookie; ask about the rest. Without it (a number is still being typed)
// only show what the value would do.
function reviewLimits(commit) {
    const diff = unsavedLimits();
    // Until the extension is started no rule runs, so no limit can touch a cookie.
    const { shorten, expire } = waiting() ? { shorten: 0, expire: 0 } : impactOfLimits({ ...saved, ...diff });
    if (commit) {
        const harmless = {};
        for (const key of [...(shorten ? [] : MAX_AGE_KEYS), ...(expire ? [] : SESSION_KEYS)]) {
            if (key in diff) harmless[key] = diff[key];
        }
        if (Object.keys(harmless).length > 0) save(harmless);
    }
    impactRows(confirmImpactEl, [
        [t('impactShorten', dayCount(formValue('maxAgeDays'))), shorten],
        [t('impactSessionDelete'), expire],
    ].filter(([, count]) => count > 0));
    confirmEl.hidden = shorten + expire === 0;
}

document.getElementById('confirm-apply').addEventListener('click', () => {
    save(unsavedLimits());
    refreshPrompts(true);
});

document.getElementById('confirm-cancel').addEventListener('click', () => {
    applySettingsToForm(saved);
    refreshPrompts(true);
});

// --------------------------------------------------------------------------
// Splash
// --------------------------------------------------------------------------
//
// The first thing a new installation shows, once: the name and what the
// extension is for, over the whole panel, until Continue or Escape. It is a
// modal dialog, so the panel underneath cannot be clicked or tabbed into
// while it is up. An installation that was already at work never sees it.

const splashEl       = document.getElementById('splash');
const SPLASH_FADE_MS = 180;    // as .splash.leaving in the stylesheet
let   splashSeen     = true;   // until storage says otherwise

function renderSplash() {
    const show = !splashSeen && waiting();
    if (show && !splashEl.open) {
        splashEl.classList.remove('leaving');
        splashEl.showModal();
    } else if (!show && splashEl.open && !splashEl.classList.contains('leaving')) {
        // It fades into the panel, unless the reader has asked for no motion.
        const fade = matchMedia('(prefers-reduced-motion: no-preference)').matches ? SPLASH_FADE_MS : 0;
        splashEl.classList.add('leaving');
        setTimeout(() => {
            splashEl.close();
            splashEl.classList.remove('leaving');
        }, fade);
    }
}

function dismissSplash() {
    splashSeen = true;
    const stored = chrome.storage.local.set({ splashSeen });   // another open panel closes its own
    renderSplash();
    return stored;
}

// A new installation's panel opens as a tab, because a browser only opens
// its side panel on the user's own action. Continue is one: from a tab it
// opens the side panel and closes the tab, so that the first-run card is
// met where the panel will live from then on.
let ownTab;   // the tab this page is in; there is none in the side panel
chrome.tabs?.getCurrent?.().then((tab) => { ownTab = tab; }).catch(() => {});

// To be called straight from the click, before anything is awaited: after
// that the browser no longer takes it for the user's action and refuses.
function openSidePanel() {
    if (!ownTab) return null;
    // Chrome has sidePanel, Firefox has sidebarAction; each branch only runs
    // where its API exists. Taken out of `chrome` first, as in the service
    // worker: written as chrome.sidePanel.open(), Mozilla's validator takes
    // it for a call Firefox will make and warns that it is not supported.
    const { sidePanel, sidebarAction } = chrome;
    try {
        if (sidePanel?.open)     return sidePanel.open({ windowId: ownTab.windowId });
        if (sidebarAction?.open) return sidebarAction.open();
    } catch (error) {
        return Promise.reject(error);
    }
    return null;   // neither (Firefox for Android): the tab is the panel
}

async function leaveTab() {
    // Closing a window's last tab would close the window, and the side panel with it.
    const tabs = await chrome.tabs.query({ windowId: ownTab.windowId });
    if (tabs.length < 2) await chrome.tabs.create({ windowId: ownTab.windowId });
    await chrome.tabs.remove(ownTab.id);
}

document.getElementById('splash-continue').addEventListener('click', () => {
    const opening = openSidePanel();
    const stored  = dismissSplash();
    if (!opening) return;
    // Refused or failed: this tab stays, and is the panel.
    Promise.all([opening, stored]).then(leaveTab).catch((error) => console.error(error));
});
// Escape closes a dialog by itself: that counts as having seen it too. It
// is not an action a browser opens a side panel for, so a tab stays a tab.
splashEl.addEventListener('cancel', (e) => {
    e.preventDefault();
    dismissSplash();
});

// --------------------------------------------------------------------------
// First run
// --------------------------------------------------------------------------
//
// A new installation changes nothing until the user starts it. The card
// says what starting would do with the settings and lists as they stand,
// so they can be adjusted first.

const firstRunEl       = document.getElementById('first-run');
const firstRunImpactEl = document.getElementById('first-run-impact');

function renderFirstRun() {
    // Access comes first (Firefox): without it the jar looks empty and every
    // count would be zero. The tutorial takes the card's place while open.
    const show = waiting() && permBanner.hidden && tourAt < 0;
    firstRunEl.hidden = !show;
    if (!show) return;

    const days  = formValue('maxAgeDays');
    const ruled = lastCookies.filter(isRuled);
    const rows  = [];
    if (formValue('maxAgeEnabled')) {
        rows.push([t('impactShorten', dayCount(days)), ruled.filter(c => exceedsMaxAge(c, days)).length, maxAgeInput]);
    }
    const purge = lastCookies.filter(isBlocked).length;
    if (purge > 0) rows.push([t('impactBlocked'), purge]);
    if (formValue('sessionMaxAgeEnabled')) {
        rows.push([t('impactSessionTimer', hourCount(formValue('sessionMaxAgeHours'))),
            ruled.filter(c => !c.expirationDate).length, numberFields.sessionMaxAgeHours]);
    }
    impactRows(firstRunImpactEl, rows);
}

document.getElementById('start').addEventListener('click', () => {
    startedAt = Date.now();
    chrome.storage.local.set({ startedAt });   // the worker's cue: it applies the rules at once
    refreshPrompts(true);
});

// Both prompts count cookies, so both follow the jar, the lists and the
// stored settings. Limits are only saved from here while nobody is typing
// one, unless the caller knows the typing is done.
function refreshPrompts(commit = !typingALimit()) {
    reviewLimits(commit);
    renderFirstRun();
}

// --------------------------------------------------------------------------
// Tutorial
// --------------------------------------------------------------------------
//
// A card that takes the place of the counters and chart and goes through
// the settings and the By Domain buttons one step at a time, outlining the
// control each step is about. The panel stays fully usable underneath.

const tourEl      = document.getElementById('tour');
const tourTitleEl = document.getElementById('tour-title');
const tourBodyEl  = document.getElementById('tour-body');
const tourCountEl = document.getElementById('tour-count');
const tourBackBtn = document.getElementById('tour-back');
const tourNextBtn = document.getElementById('tour-next');
const tourCloseBtn = document.getElementById('tour-close');
tourCloseBtn.setAttribute('aria-label', tourCloseBtn.title);

const settingRow     = (input) => input.closest('.setting-row');
const byDomainGroup  = () => cookieListEl.querySelector('.group[data-id="byDomain"]');
const firstDomainRow = () => byDomainGroup()?.querySelector('.domain-header-row');

// `marks` returns the elements to outline. Steps with `list` are about the
// cookie list: Settings folds away to give it room, and By Domain opens.
const TOUR = [
    { title: t('tourIntroTitle'),     body: t('tourIntro'),      marks: () => [] },
    { title: t('maxAgeLabel'),        body: t('tourMaxAge'),     marks: () => [settingRow(maxAgeInput)] },
    { title: t('sessionMaxAgeLabel'), body: t('tourSession'),    marks: () => [settingRow(numberFields.sessionMaxAgeHours)] },
    { title: t('clearOnSleepLabel'),  body: t('tourSleep'),      marks: () => [settingRow(switchFields.clearOnSleep)] },
    { title: t('leaveAloneLabel'),    body: t('tourLeaveAlone'), marks: () => [settingRow(exemptInput)] },
    { title: t('blockedLabel'),       body: t('tourBlocked'),    marks: () => [settingRow(blockedInput)] },
    { title: t('byDomain'),           body: t('tourByDomain'),   list: true,
      marks: () => [byDomainGroup()?.querySelector('.group-header'), firstDomainRow()] },
    { title: t('tourButtonsTitle'),   body: t('tourButtons'),    list: true,
      marks: () => [...(firstDomainRow()?.querySelectorAll('button:not(.group-header)') ?? [])] },
];

let settingsOpenBeforeTour = true;

function markTourTargets() {
    for (const node of document.querySelectorAll('.tour-mark')) node.classList.remove('tour-mark');
    if (tourAt < 0) return;
    for (const node of TOUR[tourAt].marks()) node?.classList.add('tour-mark');
}

function showTourStep(i) {
    if (tourAt < 0) settingsOpenBeforeTour = settingsEl.open;
    tourAt = i;
    const step = TOUR[i];

    document.body.classList.add('touring');
    tourEl.hidden = false;
    renderFirstRun();   // makes way for the card
    fitList();          // the card stays put, so the list scrolls inside the panel

    tourTitleEl.textContent = step.title;
    fillTemplate(tourBodyEl, step.body, ICONS);
    tourCountEl.textContent = `${i + 1} / ${TOUR.length}`;
    tourBackBtn.disabled    = i === 0;
    tourNextBtn.textContent = i === TOUR.length - 1 ? t('tourDone') : t('tourNext');

    settingsEl.open = !step.list;
    if (step.list) {
        // By Domain alone, with its first domain open to show the rows.
        collapseEverything();
        collapsedGroups.delete('byDomain');
        const first = lastCookies.map(c => rootDomain(c.domain)).sort()[0];
        if (first !== undefined) collapsedGroups.delete('bydomain-' + first);
        renderCookies(lastCookies);   // also outlines this step's rows
        byDomainGroup()?.scrollIntoView({ block: 'start' });
    } else {
        markTourTargets();
    }
}

function endTour() {
    if (tourAt < 0) return;
    tourAt = -1;
    document.body.classList.remove('touring');
    tourEl.hidden = true;
    settingsEl.open = settingsOpenBeforeTour;
    markTourTargets();
    renderFirstRun();
    fitList();
}

function startTour() {
    showTourStep(0);
    tourNextBtn.focus();
}

document.getElementById('tour-open').addEventListener('click', startTour);
document.getElementById('first-run-tour').addEventListener('click', startTour);
tourBackBtn.addEventListener('click', () => showTourStep(tourAt - 1));
tourNextBtn.addEventListener('click', () => {
    if (tourAt === TOUR.length - 1) endTour();
    else                            showTourStep(tourAt + 1);
});
tourCloseBtn.addEventListener('click', endTour);
document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') endTour();
});

// --------------------------------------------------------------------------
// Storage
// --------------------------------------------------------------------------

function applyStats(newStats) {
    for (const key of Object.keys(target)) {
        if (newStats[key] !== undefined) {
            target[key] = newStats[key];
        }
    }
}

// Initial load: set displayed and target to the same values (no animation).
chrome.storage.local.get(['stats', 'chartData', 'domainLastModified', 'lastSet', 'startedAt', 'splashSeen']).then((result) => {
    if (result.stats) {
        applyStats(result.stats);
        Object.assign(displayed, target);
        updateDOM();
    }
    if (result.chartData)          chartData = result.chartData;
    if (result.domainLastModified) domainLastModified = result.domainLastModified;
    if (result.lastSet)            lastSet = result.lastSet;
    startedAt  = result.startedAt;
    splashSeen = result.splashSeen === true;
    renderSplash();
    loadCookies();
}).finally(() => {
    // The page was blank until now, so that the splash is not preceded by a
    // glimpse of the panel.
    document.documentElement.classList.remove('loading');
});

// --------------------------------------------------------------------------
// Host permission (Firefox grants it on request, not at install)
// --------------------------------------------------------------------------

const permBanner = document.getElementById('perm-banner');
const permGrant  = document.getElementById('perm-grant');
const ALL_SITES  = { origins: ['<all_urls>'] };

async function checkHostPermission() {
    try {
        permBanner.hidden = await chrome.permissions.contains(ALL_SITES);
    } catch {
        permBanner.hidden = true;   // API unavailable: nothing to ask for
    }
    renderFirstRun();
}

permGrant.addEventListener('click', async () => {
    try {
        if (await chrome.permissions.request(ALL_SITES)) {
            permBanner.hidden = true;
            loadCookies();   // and with the jar in view, the first-run card
        }
    } catch (e) {
        console.warn('permission request failed:', e);
    }
});

checkHostPermission();

// Subsequent updates: animate counters, update chart data, refresh cookie list.
chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.stats)               applyStats(changes.stats.newValue ?? {});
    if (changes.chartData)           chartData = changes.chartData.newValue ?? {};
    if (changes.domainLastModified)  domainLastModified = changes.domainLastModified.newValue ?? {};
    if (changes.lastSet)             lastSet = changes.lastSet.newValue ?? {};   // picked up by the ticker
    if (changes.startedAt)           startedAt = changes.startedAt.newValue;
    if (changes.splashSeen)          splashSeen = changes.splashSeen.newValue === true;
    if (changes.startedAt || changes.splashSeen) renderSplash();
    if (changes.stats || changes.chartData) wake();
    // The worker's own cuts are not counted as activity, so a pass that
    // shortened cookies changes neither stats nor chart: the stamps it wrote
    // are the only sign that the jar may look different now.
    if (changes.stats || changes.chartData || changes.lastSet) scheduleReload();

    // Settings changed, here or in another side panel window. What this
    // window saved itself is already in the form and the list, and writing
    // it into the form again could land on top of newer typing.
    const changedSettings = {};
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
        if (!changes[key]) continue;
        const value = changes[key].newValue ?? DEFAULT_SETTINGS[key];
        if (!(key in saved && saved[key] === value)) changedSettings[key] = value;
    }
    const listsBefore = JSON.stringify([exemptDomains, blockedDomains]);
    if (Object.keys(changedSettings).length) applySettingsToForm(changedSettings);
    if (JSON.stringify([exemptDomains, blockedDomains]) !== listsBefore) renderCookies(lastCookies);
    if (changes.startedAt || Object.keys(changedSettings).length) refreshPrompts();
});

// --------------------------------------------------------------------------
// Short panels
// --------------------------------------------------------------------------
//
// The list scrolls inside whatever height the rest of the panel leaves it.
// On a small screen that can be next to nothing, above all with Settings
// open. When it would be less than LIST_MIN_PX the list is laid out in full
// instead and the panel scrolls as one page (body.page-scroll in the
// stylesheet). The tutorial keeps the fixed layout, because its card has to
// stay in view beside the list.

const LIST_MIN_PX = 240;
const aroundList  = [...document.body.children].filter(node => node !== cookieListEl);

function fitList() {
    let rest = 0;
    for (const node of aroundList) rest += node.offsetHeight;
    document.body.classList.toggle('page-scroll', tourAt < 0 && window.innerHeight - rest < LIST_MIN_PX);
}

// Whatever changes the room for the list changes the height of something
// around it (Settings folding, a notice appearing, text wrapping), or the
// height of the window. Switching layout can itself resize what is being
// watched, by adding or removing the page's scrollbar, so the observer only
// asks for a fit on the next frame.
let fitPending = false;
const listFit = new ResizeObserver(() => {
    if (fitPending) return;
    fitPending = true;
    requestAnimationFrame(() => { fitPending = false; fitList(); });
});
for (const node of aroundList) listFit.observe(node);
window.addEventListener('resize', fitList);
fitList();

// --------------------------------------------------------------------------
// Canvas resize
// --------------------------------------------------------------------------

let dpr = window.devicePixelRatio || 1;

function resizeCanvas() {
    const ratio = window.devicePixelRatio || 1;
    if (ratio !== dpr || !hatch) { dpr = ratio; buildFills(); }
    const cssW = canvas.offsetWidth;
    const cssH = canvas.offsetHeight;
    canvasW = Math.round(cssW * dpr);
    canvasH = Math.round(cssH * dpr);
    canvas.width  = canvasW;
    canvas.height = canvasH;
    repaintChart();
}

new ResizeObserver(resizeCanvas).observe(canvas);

// --------------------------------------------------------------------------
// Animation loop
// --------------------------------------------------------------------------
//
// The panel only animates while there is something to animate: counters
// stepping toward a new value, or bars sliding across the chart. An idle
// chart is drawn once and then left alone, and a hidden panel does
// nothing at all. Relative times in the list are refreshed once a second
// by a timer, not by the frame loop.

const FRAME_MIN_MS = 50;   // bars move ~7px/s, so 20 fps is already smooth

let rafId        = null;
let lastDrawMs   = 0;
let lastTimeTick = 0;
let chartDirty   = true;   // the canvas needs a draw even with no data in view

function setText(el, text) {
    if (el.textContent !== text) el.textContent = text;
}

function tickTimeElements() {
    const nowSec = Math.floor(Date.now() / 1000);
    if (nowSec === lastTimeTick) return;
    lastTimeTick = nowSec;
    for (const el of cookieListEl.querySelectorAll('.group-time[data-domain]')) {
        const ts = domainLastModified[el.dataset.domain];
        setText(el, ts ? timeAgo(ts) : '');
    }
    for (const el of cookieListEl.querySelectorAll('.cookie-time[data-key]')) {
        const ts = lastSet[el.dataset.key];
        if (ts) setText(el, timeAgo(ts));
    }
    for (const el of cookieListEl.querySelectorAll('.cookie-expiry[data-exp]')) {
        setText(el, timeUntil(Number(el.dataset.exp)));
    }
}

function frame() {
    rafId = null;
    if (document.hidden) return;

    const now = performance.now();
    if (now - lastDrawMs < FRAME_MIN_MS) { rafId = requestAnimationFrame(frame); return; }
    lastDrawMs = now;

    // Re-rasterize if the window moved to a display with a different pixel ratio.
    if ((window.devicePixelRatio || 1) !== dpr) resizeCanvas();

    const counting = stepCounters();
    if (counting) updateDOM();

    // Draw while bars are in the window. A frame with data leaves the
    // chart dirty so one more draw clears it after the last bar leaves;
    // a draw that could not happen (no layout yet) keeps it dirty too.
    const hasData = chartHasData();
    if (hasData || chartDirty) {
        if (drawChart()) chartDirty = hasData;
    }

    if (counting || hasData) rafId = requestAnimationFrame(frame);
}

// Request a frame unless one is already pending.
function wake() {
    if (rafId === null && !document.hidden) rafId = requestAnimationFrame(frame);
}

// Force a redraw: the canvas was resized (which blanks it) or recoloured.
function repaintChart() {
    chartDirty = true;
    wake();
}

// Once a second: refresh relative times, and give the chart a chance to
// redraw (a no-op when it is idle).
setInterval(() => {
    if (document.hidden) return;
    tickTimeElements();
    wake();
}, 1000);

document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    tickTimeElements();
    if (reloadStale) { reloadStale = false; scheduleReload(); }
    wake();
});

wake();
