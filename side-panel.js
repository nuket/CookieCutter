// --------------------------------------------------------------------------
// CookieCutter
// Copyright (c) 2025 - 2027 Max Vilimpoc, all rights reserved
// --------------------------------------------------------------------------

import {
    getAllCookies, removeCookie, exceedsMaxAge, cookieKey,
    isExempt, domainMatches, normalizeDomain, DEFAULT_SETTINGS, loadSettings,
} from './cookie-utils.js';
import { t, dayCount, localizeDocument, fillTemplate } from './i18n.js';

// Firefox exposes the promise-returning API as `browser`; Chrome as `chrome`
// (newer Chrome has both). Prefer `browser` so every call below returns a
// promise in either browser. This shadows the global only in this module.
const chrome = globalThis.browser ?? globalThis.chrome;

console.log('Run side-panel.js');

// --------------------------------------------------------------------------
// Localization (runs first so later code reads translated labels)
// --------------------------------------------------------------------------

localizeDocument();

fillTemplate(document.getElementById('hint'), t('hint'), {
    inf: () => Object.assign(document.createElement('span'), { className: 'hint-infinity', textContent: '∞' }),
    link: () => Object.assign(document.createElement('button'),
        { type: 'button', className: 'link', id: 'goto-by-domain', textContent: t('hintLink') }),
});

fillTemplate(document.getElementById('footer'), t('footer'), {
    author: () => Object.assign(document.createElement('a'),
        { href: 'https://vilimpoc.org', target: '_blank', textContent: 'Max Vilimpoc' }),
    tool: () => Object.assign(document.createElement('a'),
        { href: 'https://claude.ai', target: '_blank', textContent: 'Claude Code' }),
});

// --------------------------------------------------------------------------
// Stats counters
// --------------------------------------------------------------------------

const displayed = { active: 0, added: 0, updated: 0, removed: 0, expired: 0 };
const target    = { active: 0, added: 0, updated: 0, removed: 0, expired: 0 };

const valEls = {
    active:  document.getElementById('val-active'),
    added:   document.getElementById('val-added'),
    updated: document.getElementById('val-updated'),
    removed: document.getElementById('val-removed'),
    expired: document.getElementById('val-expired'),
};

function updateDOM() {
    for (const key of Object.keys(displayed)) {
        valEls[key].textContent = displayed[key].toLocaleString();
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
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', syncColors);

const canvas  = document.getElementById('chart');
const ctx     = canvas.getContext('2d');
let canvasW   = 0;
let canvasH   = 0;

function drawChart() {
    if (canvasW === 0 || canvasH === 0) return;

    const W = canvasW;
    const H = canvasH;

    // Clear to background colour.
    ctx.clearRect(0, 0, W, H);

    const nowMs    = Date.now();
    const nowSec   = Math.floor(nowMs / 1000);
    const fraction = (nowMs % 1000) / 1000;


    // Build visible bucket array: index 0 = newest, index 59 = oldest.
    const buckets = [];
    for (let i = 0; i < CHART_BARS; i++) {
        const key = String(nowSec - i);
        buckets.push(chartData[key] ?? { added: 0, updated: 0, removed: 0 });
    }

    // Find the maximum combined value for y-scaling.
    let maxTotal = 0;
    for (const b of buckets) {
        const t = b.added + b.updated + b.removed;
        if (t > maxTotal) maxTotal = t;
    }
    const { scale, tick } = niceScale(maxTotal);

    // Plot area: a gutter on the left wide enough for the largest tick label,
    // and a band at the top that holds the caption and the upper half of the
    // topmost tick label. Bars and grid lines stay inside the plot area, so
    // no line ever crosses text.
    const fontPx = Math.round(12 * dpr);
    const pad    = Math.round(4 * dpr);
    ctx.font     = `${fontPx}px system-ui, -apple-system, sans-serif`;
    const left   = Math.round(pad + ctx.measureText(String(scale)).width + pad);
    const top    = fontPx + pad;
    const plotW  = W - left;
    const plotH  = H - top;
    const yFor   = (v) => Math.round(top + plotH * (1 - v / scale));

    // Bar width distributes evenly across the plot area.
    const bw = (plotW - BAR_GAP * (CHART_BARS - 1)) / CHART_BARS;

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
        for (const [field, color] of [
            ['removed', COLORS.removed],
            ['updated', COLORS.updated],
            ['added',   COLORS.added],
        ]) {
            const segH = (b[field] / scale) * plotH;
            if (segH < 0.5) continue;
            ctx.fillStyle = color;
            ctx.fillRect(
                Math.round(x),
                Math.round(yBase - segH),
                Math.ceil(bw),
                Math.ceil(segH),
            );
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

    ctx.textAlign    = 'left';
    ctx.textBaseline = 'middle';
    for (let v = tick; v <= scale; v += tick) {
        ctx.fillText(String(v), pad, yFor(v));
    }

    ctx.textAlign    = 'right';
    ctx.textBaseline = 'bottom';
    ctx.fillText(CHART_CAPTION, W - pad - 2, top - 2);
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

function timeAgo(ms) {
    const diff = Date.now() - ms;
    if (diff < 10000)    return t('justNow');
    if (diff < 60000)    return t('agoSeconds', Math.floor(diff / 1000));
    if (diff < 3600000)  return t('agoMinutes', Math.floor(diff / 60000));
    if (diff < 86400000) return t('agoHours',   Math.floor(diff / 3600000));
    return t('agoDays', Math.floor(diff / 86400000));
}

// Time until a cookie's expiry. Session cookies have none.
function timeUntil(expirationSec) {
    if (!expirationSec) return t('untilSession');
    const diff = expirationSec * 1000 - Date.now();
    if (diff <= 0)          return t('untilExpired');
    if (diff < 60000)       return t('untilUnderMinute');
    if (diff < 3600000)     return t('untilMinutes', Math.floor(diff / 60000));
    if (diff < 172800000)   return t('untilHours',   Math.floor(diff / 3600000));    // < 2 days
    if (diff < 5184000000)  return t('untilDays',    Math.floor(diff / 86400000));   // < 60 days
    if (diff < 63072000000) return t('untilMonths',  Math.floor(diff / 2592000000)); // < 2 years
    return t('untilYears', Math.floor(diff / 31536000000));
}

function lastSetOf(c) {
    return lastSet[cookieKey(c)] ?? domainLastModified[c.domain];
}

function timeCell(c) {
    const ts = lastSetOf(c);
    return `<span class="cookie-time" data-key="${escapeHTML(cookieKey(c))}">${ts ? timeAgo(ts) : ''}</span>`;
}

function expiryCell(c) {
    const exp = c.expirationDate ?? 0;
    const tip = exp ? t('expiresAt', new Date(exp * 1000).toLocaleString()) : t('sessionNoExpiry');
    return `<span class="cookie-expiry" data-exp="${exp}" title="${escapeHTML(tip)}">${timeUntil(exp)}</span>`;
}

// Tracks which groups the user has collapsed.
const collapsedGroups = new Set();

// Last fetched cookie list, cached so toggling groups doesn't re-fetch.
let lastCookies = [];

function escapeHTML(str) {
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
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

async function removeCookies(cookies) {
    for (const cookie of cookies) {
        try {
            await removeCookie(cookie);
        } catch (e) {
            console.warn('removeCookies failed for', cookie.name, e);
        }
    }
}

async function deleteDomainCookies(domain) {
    await removeCookies(lastCookies.filter(c => c.domain === domain));
}

async function deleteRootDomainCookies(root) {
    await removeCookies(lastCookies.filter(c => rootDomain(c.domain) === root));
}

function renderCookies(cookies) {
    const nowSec = Date.now() / 1000;

    // Bucket cookies into groups.
    const buckets = Object.fromEntries(GROUPS.map(g => [g.id, []]));

    for (const c of cookies) {
        if (!c.expirationDate) {
            buckets['session'].push(c);
            continue;
        }
        const days = (c.expirationDate - nowSec) / 86400;
        for (const g of GROUPS) {
            if (g.session) continue;
            if (days >= g.minDays && days < g.maxDays) {
                buckets[g.id].push(c);
                break;
            }
        }
    }

    // Sort: expiring groups by soonest first; session by domain then name.
    for (const g of GROUPS) {
        if (g.session) {
            buckets[g.id].sort((a, b) =>
                a.domain.localeCompare(b.domain) || a.name.localeCompare(b.name));
        } else {
            buckets[g.id].sort((a, b) => (a.expirationDate ?? 0) - (b.expirationDate ?? 0));
        }
    }

    // Recently modified: up to 50 cookies from the most recently active domains.
    let recentHtml = '';
    const modifiedDomains = Object.entries(domainLastModified)
        .sort(([, a], [, b]) => b - a);   // newest first

    if (modifiedDomains.length > 0) {
        // Pre-bucket all cookies by domain.
        const cookiesByDomain = {};
        for (const c of cookies) {
            (cookiesByDomain[c.domain] = cookiesByDomain[c.domain] ?? []).push(c);
        }

        const recentDomains = [];
        let recentTotal = 0;
        for (const [domain, ts] of modifiedDomains) {
            if (recentTotal >= 50) break;
            const items = (cookiesByDomain[domain] ?? [])
                .sort((a, b) => a.name.localeCompare(b.name))
                .slice(0, 50 - recentTotal);
            if (items.length === 0) continue;
            recentDomains.push({ domain, ts, items });
            recentTotal += items.length;
        }

        if (recentDomains.length > 0) {
            const outerOpen = !collapsedGroups.has('recent');
            const subgroupsHtml = recentDomains.map(({ domain, ts, items }) => {
                const domId   = 'recent-' + domain;
                const domOpen = !collapsedGroups.has(domId);
                const rows = items.map(c =>
                    `<li class="cookie-item subitem">` +
                    `<span class="cookie-name">${escapeHTML(c.name || t('noName'))}</span>` +
                    timeCell(c) + expiryCell(c) +
                    `</li>`
                ).join('');
                return `<div class="group domain-subgroup" data-id="${escapeHTML(domId)}">` +
                    `<div class="domain-header-row">` +
                        `<button class="group-header" aria-expanded="${domOpen}">` +
                            `<span class="group-toggle"></span>` +
                            `<span class="group-label">${escapeHTML(domain)}</span>` +
                            `<span class="group-time" data-domain="${escapeHTML(domain)}">${timeAgo(ts)}</span>` +
                            `<span class="group-count">${items.length}</span>` +
                        `</button>` +
                        `<button class="domain-delete-btn" data-domain="${escapeHTML(domain)}" title="${escapeHTML(t('deleteDomainTip', domain))}">✕</button>` +
                    `</div>` +
                    (domOpen ? `<ul class="group-items">${rows}</ul>` : '') +
                    `</div>`;
            }).join('');

            recentHtml = `<div class="group" data-id="recent">` +
                `<button class="group-header" aria-expanded="${outerOpen}">` +
                    `<span class="group-toggle"></span>` +
                    `<span class="group-label">${escapeHTML(t('recentlyModified'))}</span>` +
                    `<span class="group-count">${recentTotal}</span>` +
                `</button>` +
                (outerOpen ? `<div class="domain-subgroups">${subgroupsHtml}</div>` : '') +
                `</div>`;
        }
    }

    let html = GROUPS.map(g => {
        const items = buckets[g.id];
        if (items.length === 0) return '';

        const open = !collapsedGroups.has(g.id);
        const rows = items.map(c =>
            `<li class="cookie-item">` +
            `<span class="cookie-name">${escapeHTML(c.name || t('noName'))}</span>` +
            `<span class="cookie-domain">${escapeHTML(c.domain || '')}</span>` +
            timeCell(c) + expiryCell(c) +
            `</li>`
        ).join('');

        return `<div class="group" data-id="${g.id}">` +
            `<button class="group-header" aria-expanded="${open}">` +
                `<span class="group-toggle"></span>` +
                `<span class="group-label">${escapeHTML(g.label)}</span>` +
                `<span class="group-count">${items.length}</span>` +
            `</button>` +
            (open ? `<ul class="group-items">${rows}</ul>` : '') +
            `</div>`;
    }).join('');

    // No activity seen: cookies from domains the extension has never seen
    // set, change or remove anything. Their only "last set" time would be
    // when the extension first saw them, so no time is shown.
    const unmodifiedCookies = cookies.filter(c => !domainLastModified[c.domain]);
    if (unmodifiedCookies.length > 0) {
        // Group by domain, sort domains alphabetically.
        const byDomain = {};
        for (const c of unmodifiedCookies) {
            (byDomain[c.domain] = byDomain[c.domain] ?? []).push(c);
        }
        const domains = Object.keys(byDomain).sort();

        const outerOpen = !collapsedGroups.has('unmodified');

        const subgroupsHtml = domains.map(domain => {
            const items = byDomain[domain].sort((a, b) => a.name.localeCompare(b.name));
            const domId  = 'unmod-' + domain;
            const domOpen = !collapsedGroups.has(domId);
            const rows = items.map(c =>
                `<li class="cookie-item subitem">` +
                `<span class="cookie-name">${escapeHTML(c.name || t('noName'))}</span>` +
                expiryCell(c) +
                `</li>`
            ).join('');
            return `<div class="group domain-subgroup" data-id="${escapeHTML(domId)}">` +
                `<button class="group-header" aria-expanded="${domOpen}">` +
                    `<span class="group-toggle"></span>` +
                    `<span class="group-label">${escapeHTML(domain)}</span>` +
                    `<span class="group-count">${items.length}</span>` +
                `</button>` +
                (domOpen ? `<ul class="group-items">${rows}</ul>` : '') +
                `</div>`;
        }).join('');

        html += `<div class="group" data-id="unmodified">` +
            `<button class="group-header" aria-expanded="${outerOpen}">` +
                `<span class="group-toggle"></span>` +
                `<span class="group-label">${escapeHTML(t('noActivitySeen'))}</span>` +
                `<span class="group-count">${domains.length}</span>` +
            `</button>` +
            (outerOpen ? `<div class="domain-subgroups">${subgroupsHtml}</div>` : '') +
            `</div>`;
    }

    // By Domain: all cookies grouped by root domain (last two labels).
    const byRootMap = {};
    for (const c of cookies) {
        const root = rootDomain(c.domain);
        (byRootMap[root] = byRootMap[root] ?? []).push(c);
    }
    const rootDomains = Object.keys(byRootMap).sort();

    if (rootDomains.length > 0) {
        const outerOpen = !collapsedGroups.has('byDomain');

        const subgroupsHtml = rootDomains.map(root => {
            const items = byRootMap[root].sort((a, b) =>
                a.domain.localeCompare(b.domain) || a.name.localeCompare(b.name));
            const domId   = 'bydomain-' + root;
            const domOpen = !collapsedGroups.has(domId);
            const kept    = isExempt(root, exemptDomains);
            const rows = items.map(c =>
                `<li class="cookie-item subitem">` +
                `<span class="cookie-name">${escapeHTML(c.name || t('noName'))}</span>` +
                `<span class="cookie-domain">${escapeHTML(c.domain)}</span>` +
                timeCell(c) + expiryCell(c) +
                `</li>`
            ).join('');
            return `<div class="group domain-subgroup${kept ? ' kept' : ''}" data-id="${escapeHTML(domId)}">` +
                `<div class="domain-header-row">` +
                    `<button class="group-header" aria-expanded="${domOpen}">` +
                        `<span class="group-toggle"></span>` +
                        `<span class="group-label">${escapeHTML(root)}</span>` +
                        `<span class="group-count">${items.length}</span>` +
                    `</button>` +
                    `<button class="domain-keep-btn" data-root-domain="${escapeHTML(root)}" aria-pressed="${kept}" ` +
                        `title="${escapeHTML(kept ? t('keepOnTip') : t('keepOffTip', root))}">∞</button>` +
                    `<button class="domain-delete-btn" data-root-domain="${escapeHTML(root)}" title="${escapeHTML(t('deleteDomainTip', root))}">✕</button>` +
                `</div>` +
                (domOpen ? `<ul class="group-items">${rows}</ul>` : '') +
                `</div>`;
        }).join('');

        html += `<div class="group" data-id="byDomain">` +
            `<button class="group-header" aria-expanded="${outerOpen}">` +
                `<span class="group-toggle"></span>` +
                `<span class="group-label">${escapeHTML(t('byDomain'))}</span>` +
                `<span class="group-count">${rootDomains.length}</span>` +
            `</button>` +
            (outerOpen ? `<div class="domain-subgroups">${subgroupsHtml}</div>` : '') +
            `</div>`;
    }

    cookieListEl.innerHTML = recentHtml + html;

    for (const btn of cookieListEl.querySelectorAll('.group-header')) {
        btn.addEventListener('click', () => {
            const id = btn.closest('.group').dataset.id;
            if (collapsedGroups.has(id)) {
                collapsedGroups.delete(id);
            } else {
                collapsedGroups.add(id);
            }
            renderCookies(lastCookies);
        });
    }

    for (const btn of cookieListEl.querySelectorAll('.domain-keep-btn')) {
        btn.addEventListener('click', () => toggleExempt(btn.dataset.rootDomain));
    }

    for (const btn of cookieListEl.querySelectorAll('.domain-delete-btn')) {
        btn.addEventListener('click', () => {
            // Delete immediately; the fade is purely cosmetic. A storage update
            // may re-render the list (replacing this element) before any
            // transition finishes, so never gate the delete on transitionend.
            btn.closest('.domain-subgroup').classList.add('deleting');
            if (btn.dataset.rootDomain !== undefined) {
                deleteRootDomainCookies(btn.dataset.rootDomain);
            } else {
                deleteDomainCookies(btn.dataset.domain);
            }
        });
    }
}

async function loadCookies() {
    lastCookies = await getAllCookies();
    renderCookies(lastCookies);
}

document.getElementById('expand-all').addEventListener('click', () => {
    collapsedGroups.clear();
    renderCookies(lastCookies);
});

// Collapse every group and sub-group, including ones not currently
// rendered because their parent is collapsed.
function collapseEverything() {
    for (const g of GROUPS) collapsedGroups.add(g.id);
    for (const id of ['recent', 'unmodified', 'byDomain']) collapsedGroups.add(id);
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
const applyBtn     = document.getElementById('apply-max-age');
const deleteBtn    = document.getElementById('delete-over-max-age');
const statusEl     = document.getElementById('max-age-status');
const exemptInput  = document.getElementById('exempt-input');
const exemptAddBtn = document.getElementById('exempt-add');
const exemptListEl = document.getElementById('exempt-list');
let   statusTimer  = null;

// Number and switch inputs bound 1:1 to a settings key in storage.local.
const numberFields = {
    maxAgeDays:         maxAgeInput,
    sessionMaxAgeHours: document.getElementById('session-max-age'),
};
const switchFields = {
    sessionMaxAgeEnabled: document.getElementById('session-max-age-enabled'),
    clearOnSleep:         document.getElementById('clear-on-sleep'),
};

function readNumber(input, fallback) {
    const val = Math.max(1, parseInt(input.value, 10) || fallback);
    input.value = val;
    return val;
}

function currentMaxAgeDays() {
    return readNumber(maxAgeInput, DEFAULT_SETTINGS.maxAgeDays);
}

// Tooltips on the two action buttons quote the current max age.
function updateActionTitles() {
    const days = dayCount(parseInt(maxAgeInput.value, 10) || DEFAULT_SETTINGS.maxAgeDays);
    applyBtn.title  = t('applyTip', days);
    deleteBtn.title = t('deleteTip', days);
}
maxAgeInput.addEventListener('input', updateActionTitles);

for (const [key, input] of Object.entries(numberFields)) {
    input.addEventListener('change', () => {
        chrome.storage.local.set({ [key]: readNumber(input, DEFAULT_SETTINGS[key]) });
    });
}
for (const [key, input] of Object.entries(switchFields)) {
    input.addEventListener('change', () => {
        chrome.storage.local.set({ [key]: input.checked });
    });
}

function applySettingsToForm(s) {
    for (const [key, input] of Object.entries(numberFields)) {
        if (s[key] !== undefined) input.value = s[key];
    }
    updateActionTitles();
    for (const [key, input] of Object.entries(switchFields)) {
        if (s[key] !== undefined) input.checked = Boolean(s[key]);
    }
    if (s.exemptDomains !== undefined) {
        exemptDomains = s.exemptDomains;
        renderExemptList();
    }
}

loadSettings().then((s) => {
    applySettingsToForm(s);
    renderCookies(lastCookies);
});

// Remember whether the settings block is open (per-viewer convenience only).
try {
    const saved = localStorage.getItem('settingsOpen');
    if (saved !== null) settingsEl.open = saved === '1';
} catch { /* storage unavailable */ }
settingsEl.addEventListener('toggle', () => {
    try { localStorage.setItem('settingsOpen', settingsEl.open ? '1' : '0'); } catch { /* ignore */ }
});

// ---- Leave-alone domains ----

function renderExemptList() {
    exemptListEl.innerHTML = exemptDomains.map(d =>
        `<li class="exempt-chip">` +
        `<span>${escapeHTML(d)}</span>` +
        `<button class="exempt-remove" data-domain="${escapeHTML(d)}" title="${escapeHTML(t('stopLeavingAloneTip', d))}">✕</button>` +
        `</li>`
    ).join('');
    for (const btn of exemptListEl.querySelectorAll('.exempt-remove')) {
        btn.addEventListener('click', () => removeExempt(btn.dataset.domain));
    }
}

function saveExempt(list) {
    exemptDomains = [...new Set(list)].sort();
    chrome.storage.local.set({ exemptDomains });
    renderExemptList();
    renderCookies(lastCookies);
}

function addExempt(raw) {
    const d = normalizeDomain(raw);
    if (!d) return;
    saveExempt([...exemptDomains, d]);
}

function removeExempt(d) {
    saveExempt(exemptDomains.filter(e => e !== d));
}

// Toggle from the By Domain list: add the root, or drop every entry that
// currently makes it exempt.
function toggleExempt(root) {
    if (isExempt(root, exemptDomains)) {
        saveExempt(exemptDomains.filter(e => !domainMatches(root, e)));
    } else {
        addExempt(root);
    }
}

exemptAddBtn.addEventListener('click', () => {
    addExempt(exemptInput.value);
    exemptInput.value = '';
    exemptInput.focus();
});
exemptInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); exemptAddBtn.click(); }
});

// ---- Max age actions ----

function showStatus(text, isError = false) {
    statusEl.textContent = text;
    statusEl.classList.toggle('error', isError);
    if (statusTimer) clearTimeout(statusTimer);
    statusTimer = setTimeout(() => { statusEl.textContent = ''; }, 4000);
}

// The service worker owns all cookie rewriting so the logic lives in one
// place and its own writes can be excluded from the activity counters.
async function requestMaxAgeAction(type, doneKey) {
    const maxAgeDays = currentMaxAgeDays();
    applyBtn.disabled = deleteBtn.disabled = true;
    showStatus(t('working'));
    try {
        const res = await chrome.runtime.sendMessage({ type, maxAgeDays });
        if (res?.error) throw new Error(res.error);
        showStatus(t(doneKey, res.count.toLocaleString()));
        loadCookies();
    } catch (e) {
        console.warn(type, 'failed:', e);
        showStatus(t('failed'), true);
    } finally {
        applyBtn.disabled = deleteBtn.disabled = false;
    }
}

applyBtn.addEventListener('click', () => requestMaxAgeAction('capAll', 'capped'));

// Two-step confirm: the first click arms the button and shows the count,
// a second click within a few seconds deletes. (Modal dialogs are not
// reliable inside the side panel, so the confirmation lives in the button.)
const DELETE_LABEL = deleteBtn.textContent;
let   deleteArmTimer = null;

function disarmDelete() {
    if (deleteArmTimer) clearTimeout(deleteArmTimer);
    deleteArmTimer = null;
    deleteBtn.textContent = DELETE_LABEL;
    deleteBtn.classList.remove('confirming');
}

deleteBtn.addEventListener('click', () => {
    if (deleteBtn.classList.contains('confirming')) {
        disarmDelete();
        requestMaxAgeAction('deleteOverMaxAge', 'deleted');
        return;
    }
    const days  = currentMaxAgeDays();
    const count = lastCookies.filter(c =>
        exceedsMaxAge(c, days) && !isExempt(c.domain, exemptDomains)).length;
    if (count === 0) {
        showStatus(t('nothingToDelete'));
        return;
    }
    deleteBtn.textContent = t('deleteConfirm', count.toLocaleString());
    deleteBtn.classList.add('confirming');
    showStatus(t('clickToConfirm'));
    deleteArmTimer = setTimeout(disarmDelete, 4000);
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
chrome.storage.local.get(['stats', 'chartData', 'domainLastModified', 'lastSet']).then((result) => {
    if (result.stats) {
        applyStats(result.stats);
        Object.assign(displayed, target);
        updateDOM();
    }
    if (result.chartData)          chartData = result.chartData;
    if (result.domainLastModified) domainLastModified = result.domainLastModified;
    if (result.lastSet)            lastSet = result.lastSet;
    loadCookies();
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
}

permGrant.addEventListener('click', async () => {
    try {
        if (await chrome.permissions.request(ALL_SITES)) {
            permBanner.hidden = true;
            loadCookies();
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
    if (changes.stats || changes.chartData) loadCookies();

    // Settings changed (possibly from another side panel window).
    const changedSettings = {};
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
        if (changes[key]) changedSettings[key] = changes[key].newValue ?? DEFAULT_SETTINGS[key];
    }
    if (Object.keys(changedSettings).length) applySettingsToForm(changedSettings);
    if (changedSettings.exemptDomains) renderCookies(lastCookies);
});

// --------------------------------------------------------------------------
// Canvas resize
// --------------------------------------------------------------------------

let dpr = window.devicePixelRatio || 1;

function resizeCanvas() {
    dpr = window.devicePixelRatio || 1;
    const cssW = canvas.offsetWidth;
    const cssH = canvas.offsetHeight;
    canvasW = Math.round(cssW * dpr);
    canvasH = Math.round(cssH * dpr);
    canvas.width  = canvasW;
    canvas.height = canvasH;
}

new ResizeObserver(resizeCanvas).observe(canvas);

// --------------------------------------------------------------------------
// Animation loop
// --------------------------------------------------------------------------

let lastTimeTick = 0;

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

function rafLoop() {
    // Re-rasterize if the window moved to a display with a different pixel ratio.
    if ((window.devicePixelRatio || 1) !== dpr) resizeCanvas();
    if (stepCounters()) updateDOM();
    tickTimeElements();
    drawChart();
    requestAnimationFrame(rafLoop);
}

requestAnimationFrame(rafLoop);
