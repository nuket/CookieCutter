// --------------------------------------------------------------------------
// CookieCutter
// Copyright (c) 2025 - 2027 Max Vilimpoc, all rights reserved
// --------------------------------------------------------------------------

import {
    getAllCookies, setCookieExpiry, removeCookie, exceedsMaxAge, cookieKey,
    isExempt, DEFAULT_SETTINGS, loadSettings,
} from './cookie-utils.js';

// Firefox exposes the promise-returning API as `browser`; Chrome as `chrome`
// (newer Chrome has both). Prefer `browser` so every call below returns a
// promise in either browser. This shadows the global only in this module.
const chrome = globalThis.browser ?? globalThis.chrome;

console.log('Run service-worker.js');

// --------------------------------------------------------------------------
// State
// --------------------------------------------------------------------------

let stats = { active: 0, added: 0, updated: 0, removed: 0, expired: 0 };
let settings = { ...DEFAULT_SETTINGS };

// chartData: { [secondStr]: { added, updated, removed } }
// Keyed by Unix second string for easy serialization and gap detection.
let chartData = {};

// domainLastModified: { [domain]: timestampMs }
let domainLastModified = {};

// lastSet: { [cookieKey]: timestampMs }
// When each cookie was last set by its site, recorded out of band. This is
// how session cookies get a lifetime without touching their attributes: a
// session cookie stays a true session cookie in Chrome, and the sweep below
// deletes it once the time since it was last set passes the limit. The
// clock slides: every re-set by the site restarts it.
let lastSet = {};
let lastSetDirty = false;
let lastSetTimer = null;

// Pending overwrite map: tracks "overwrite+removed" events waiting for
// the matching "explicit+added" event. key = cookieKey(), value = timestamp.
const pendingOverwrites = new Map();
const OVERWRITE_TTL_MS = 200;

// Cookies this extension re-set itself to cap their expiry. The onChanged
// events those writes produce are maintenance noise, not site activity, so
// they are swallowed rather than counted. key = cookieKey(), value = timestamp.
const selfSets = new Map();
const SELF_SET_TTL_MS = 1000;

let debounceTimer = null;

const SWEEP_ALARM      = 'sweep';
const SWEEP_PERIOD_MIN = 1;
// A sweep tick arriving this late means the machine was asleep (or the
// browser was closed) in between.
const SLEEP_GAP_MS     = 5 * 60 * 1000;

// --------------------------------------------------------------------------
// Startup: restore persisted state
// --------------------------------------------------------------------------

async function init() {
    const stored = await chrome.storage.local.get(['stats', 'chartData', 'domainLastModified', 'lastSet']);
    if (stored.stats)               Object.assign(stats, stored.stats);
    if (stored.chartData)           chartData = stored.chartData;
    if (stored.domainLastModified)  domainLastModified = stored.domainLastModified;
    if (stored.lastSet)              lastSet = stored.lastSet;
    settings = await loadSettings();

    // Recount active cookies to correct any drift, and stamp any cookie not
    // yet in lastSet (pre-install cookies, or events missed at startup).
    const all = await getAllCookies();
    stats.active = all.length;
    reconcileLastSet(all, Date.now());
    await chrome.storage.local.set({ stats, chartData, domainLastModified, lastSet });
    lastSetDirty = false;
    chrome.storage.local.remove('ledger'); // key used by an earlier build

    await ensureSweepAlarm();
    console.log('Initialized:', stats, settings);
}

// MV3 workers are torn down when idle and woken by the next event, so the
// first event always arrives while init() is still loading state. Every
// handler waits on this promise so no event mutates the defaults and gets
// clobbered when the stored values land.
const ready = init().catch((e) => console.error('init failed:', e));

// Keep settings in sync when the side panel changes them.
chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
        if (changes[key]) {
            settings[key] = changes[key].newValue ?? DEFAULT_SETTINGS[key];
            console.log(`setting ${key} =`, settings[key]);
        }
    }
});

// --------------------------------------------------------------------------
// Last-set record
// --------------------------------------------------------------------------

function markLastSetDirty() {
    lastSetDirty = true;
    if (lastSetTimer) clearTimeout(lastSetTimer);
    lastSetTimer = setTimeout(flushLastSet, 2000);
}

async function flushLastSet() {
    lastSetTimer = null;
    if (!lastSetDirty) return;
    lastSetDirty = false;
    await chrome.storage.local.set({ lastSet });
}

// Stamp unknown cookies and drop entries whose cookie is gone.
function reconcileLastSet(all, now) {
    const live = new Set();
    for (const c of all) {
        const key = cookieKey(c);
        live.add(key);
        if (!(key in lastSet)) { lastSet[key] = now; lastSetDirty = true; }
    }
    for (const key of Object.keys(lastSet)) {
        if (!live.has(key)) { delete lastSet[key]; lastSetDirty = true; }
    }
}

// --------------------------------------------------------------------------
// Cookie age enforcement
// --------------------------------------------------------------------------

async function capCookie(cookie, maxExpirySec) {
    const key = cookieKey(cookie);
    selfSets.set(key, Date.now());
    try {
        await setCookieExpiry(cookie, maxExpirySec);
        return true;
    } catch (e) {
        selfSets.delete(key);
        console.warn('capCookie failed for', cookie.name, 'on', cookie.domain, e);
        return false;
    }
}

async function enforceMaxAge(cookie) {
    if (isExempt(cookie.domain, settings.exemptDomains)) return;
    if (!exceedsMaxAge(cookie, settings.maxAgeDays)) return;
    const maxExpirySec = Date.now() / 1000 + settings.maxAgeDays * 86400;
    if (await capCookie(cookie, maxExpirySec)) {
        console.log(`Capped ${cookie.name} on ${cookie.domain} to ${settings.maxAgeDays}d`);
    }
}

// Cap every existing cookie that exceeds the limit. Returns the count capped.
async function capAllCookies(days) {
    const all          = await getAllCookies();
    const nowSec       = Date.now() / 1000;
    const maxExpirySec = nowSec + days * 86400;
    let count = 0;
    for (const cookie of all) {
        if (isExempt(cookie.domain, settings.exemptDomains)) continue;
        if (!exceedsMaxAge(cookie, days, nowSec)) continue;
        if (await capCookie(cookie, maxExpirySec)) count++;
    }
    console.log(`Capped ${count} cookies to ${days}d`);
    return count;
}

// Delete every existing cookie that exceeds the limit. Returns the count removed.
// These removals are user-requested, so they are counted like any other removal.
async function deleteOverMaxAge(days) {
    const all    = await getAllCookies();
    const nowSec = Date.now() / 1000;
    let count = 0;
    for (const cookie of all) {
        if (isExempt(cookie.domain, settings.exemptDomains)) continue;
        if (!exceedsMaxAge(cookie, days, nowSec)) continue;
        try {
            await removeCookie(cookie);
            count++;
        } catch (e) {
            console.warn('deleteOverMaxAge failed for', cookie.name, 'on', cookie.domain, e);
        }
    }
    console.log(`Deleted ${count} cookies over ${days}d`);
    return count;
}

// Delete every session cookie (no expiry) on a non-exempt domain. This is
// what closing the browser was supposed to do. Returns the count removed.
async function clearSessionCookies(reason) {
    const all = await getAllCookies();
    let count = 0;
    for (const cookie of all) {
        if (cookie.expirationDate) continue;
        if (isExempt(cookie.domain, settings.exemptDomains)) continue;
        try {
            await removeCookie(cookie);
            count++;
        } catch (e) {
            console.warn('clearSessionCookies failed for', cookie.name, 'on', cookie.domain, e);
        }
    }
    console.log(`Cleared ${count} session cookies (${reason})`);
    return count;
}

// Periodic sweep: reconcile lastSet and delete session cookies that have
// gone unset for longer than the session max age.
async function sweep() {
    const all = await getAllCookies();
    const now = Date.now();
    reconcileLastSet(all, now);

    let count = 0;
    if (settings.sessionMaxAgeEnabled) {
        const limitMs = settings.sessionMaxAgeHours * 3600 * 1000;
        for (const cookie of all) {
            if (cookie.expirationDate) continue;
            if (isExempt(cookie.domain, settings.exemptDomains)) continue;
            if (now - lastSet[cookieKey(cookie)] < limitMs) continue;
            try {
                await removeCookie(cookie);
                count++;
            } catch (e) {
                console.warn('sweep failed for', cookie.name, 'on', cookie.domain, e);
            }
        }
    }
    if (count) console.log(`Sweep expired ${count} session cookies over ${settings.sessionMaxAgeHours}h`);
    if (lastSetDirty) markLastSetDirty();
}

// --------------------------------------------------------------------------
// Sweep alarm and sleep detection
// --------------------------------------------------------------------------

async function ensureSweepAlarm() {
    const existing = await chrome.alarms.get(SWEEP_ALARM);
    if (!existing) await chrome.alarms.create(SWEEP_ALARM, { periodInMinutes: SWEEP_PERIOD_MIN });
}

async function onSweepAlarm() {
    const now = Date.now();
    // storage.session survives worker restarts but not browser restarts, so a
    // fresh browser never reads a stale tick as a sleep gap.
    const { lastTickMs } = await chrome.storage.session.get('lastTickMs');
    await chrome.storage.session.set({ lastTickMs: now });

    if (lastTickMs && now - lastTickMs > SLEEP_GAP_MS) {
        console.log(`Sweep gap of ${Math.round((now - lastTickMs) / 60000)} min: machine was asleep`);
        if (settings.clearOnSleep) await clearSessionCookies('resume from sleep');
    }
    await sweep();
}

chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== SWEEP_ALARM) return;
    ready.then(onSweepAlarm).catch((e) => console.error('sweep failed:', e));
});

// Screen lock is the closest signal Chrome offers for a laptop going to sleep.
chrome.idle.onStateChanged.addListener((state) => {
    ready.then(async () => {
        if (state === 'locked' && settings.clearOnSleep) await clearSessionCookies('screen lock');
    }).catch((e) => console.error('idle handler failed:', e));
});

// Browser start: defeats "Continue where you left off" restoring session cookies.
chrome.runtime.onStartup.addListener(() => {
    ready.then(async () => {
        if (settings.clearOnSleep) await clearSessionCookies('browser start');
    }).catch((e) => console.error('startup handler failed:', e));
});

chrome.runtime.onInstalled.addListener(() => {
    ready.then(ensureSweepAlarm);
});

// --------------------------------------------------------------------------
// Requests from the side panel
// --------------------------------------------------------------------------

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type !== 'capAll' && msg?.type !== 'deleteOverMaxAge') return false;

    ready.then(async () => {
        const days = Number.isFinite(msg.maxAgeDays) && msg.maxAgeDays >= 1 ? msg.maxAgeDays : settings.maxAgeDays;
        settings.maxAgeDays = days;
        const count = msg.type === 'capAll'
            ? await capAllCookies(days)
            : await deleteOverMaxAge(days);
        sendResponse({ count });
    }).catch((e) => sendResponse({ error: String(e) }));

    return true; // async response
});

// --------------------------------------------------------------------------
// Side panel behavior
// --------------------------------------------------------------------------

if (chrome.sidePanel) {
    // Chrome: the toolbar button opens the side panel.
    chrome.sidePanel
        .setPanelBehavior({ openPanelOnActionClick: true })
        .catch((error) => console.error(error));
} else if (chrome.sidebarAction) {
    // Firefox: toggle the sidebar from the button click (a user gesture).
    chrome.action.onClicked.addListener(() => {
        chrome.sidebarAction.toggle().catch((error) => console.error(error));
    });
}

// Firefox grants host permissions on request rather than at install. Once
// the user grants them, the cookie jar becomes visible: recount and stamp.
chrome.permissions?.onAdded?.addListener(() => {
    ready.then(async () => {
        const all = await getAllCookies();
        stats.active = all.length;
        reconcileLastSet(all, Date.now());
        await chrome.storage.local.set({ stats, lastSet });
        lastSetDirty = false;
        console.log('Host permission granted; active cookies:', stats.active);
    }).catch((e) => console.error('permission handler failed:', e));
});

// --------------------------------------------------------------------------
// Chart bucket helpers
// --------------------------------------------------------------------------

const CHART_BUCKETS = 90;

function getBucket() {
    const key = String(Math.floor(Date.now() / 1000));
    if (!chartData[key]) {
        chartData[key] = { added: 0, updated: 0, removed: 0 };
    }
    return chartData[key];
}

function pruneChartData() {
    const cutoff = Math.floor(Date.now() / 1000) - CHART_BUCKETS;
    for (const key of Object.keys(chartData)) {
        if (Number(key) < cutoff) delete chartData[key];
    }
}

// --------------------------------------------------------------------------
// Debounced storage flush
// --------------------------------------------------------------------------

function scheduleFlush() {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(flush, 500);
}

async function flush() {
    debounceTimer = null;
    pruneChartData();
    const all = await getAllCookies();
    stats.active = all.length;

    // Prune domains that no longer have any active cookies.
    const activeDomains = new Set(all.map(c => c.domain));
    for (const domain of Object.keys(domainLastModified)) {
        if (!activeDomains.has(domain)) delete domainLastModified[domain];
    }

    await chrome.storage.local.set({ stats, chartData, domainLastModified });
    console.log(stats);
}

// --------------------------------------------------------------------------
// Cookie change listener
// --------------------------------------------------------------------------

function evictStale(map, ttl, now) {
    for (const [k, ts] of map) {
        if (now - ts > ttl) map.delete(k);
    }
}

function handleCookieChange(details) {
    const { cause, removed, cookie } = details;
    const key = cookieKey(cookie);
    const now = Date.now();

    evictStale(pendingOverwrites, OVERWRITE_TTL_MS, now);
    evictStale(selfSets, SELF_SET_TTL_MS, now);

    // Our own expiry cap produces "overwrite+removed" then "explicit+added".
    // Swallow both; the add is the final event, so clear the marker there.
    // lastSet keeps the site's own set time.
    if (selfSets.has(key)) {
        if (cause === 'explicit' && removed === false) selfSets.delete(key);
        return;
    }

    if (cause === 'overwrite' && removed === true) {
        // First half of an update: old cookie being displaced.
        pendingOverwrites.set(key, now);
        return; // nothing to persist yet
    }

    const bucket = getBucket();

    if (cause === 'explicit' && removed === false) {
        // Either a new cookie or the second half of an update.
        if (pendingOverwrites.has(key)) {
            pendingOverwrites.delete(key);
            stats.updated++;
            bucket.updated++;
        } else {
            stats.added++;
            bucket.added++;
        }
        domainLastModified[cookie.domain] = now;
        lastSet[key] = now;      // sliding clock: any set by the site restarts it
        markLastSetDirty();
        enforceMaxAge(cookie);
    }
    else if (cause === 'explicit' && removed === true) {
        stats.removed++;
        bucket.removed++;
        domainLastModified[cookie.domain] = now;
        delete lastSet[key];
        markLastSetDirty();
    }
    else if (cause === 'expired' || cause === 'expired_overwrite') {
        stats.removed++;
        stats.expired++;
        bucket.removed++;
        domainLastModified[cookie.domain] = now;
        delete lastSet[key];
        markLastSetDirty();
    }
    else if (cause === 'evicted') {
        stats.removed++;
        bucket.removed++;
        domainLastModified[cookie.domain] = now;
        delete lastSet[key];
        markLastSetDirty();
    }
    else {
        console.log('Unhandled cookie change:', details);
    }

    scheduleFlush();
}

chrome.cookies.onChanged.addListener((details) => {
    // Promise callbacks run in registration order, so event order is preserved.
    ready.then(() => handleCookieChange(details));
});
