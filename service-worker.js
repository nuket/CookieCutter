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
    getAllCookies, setCookieExpiry, removeCookies, exceedsMaxAge, cookieKey,
    domainInList, DEFAULT_SETTINGS, loadSettings,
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
// session cookie stays a true session cookie in the browser, and the sweep
// below deletes it once the time since it was last set passes the limit.
// The clock slides: every re-set by the site restarts it.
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

// Cookies on "leave alone" domains are skipped by every automatic rule.
const managed = (cookie) => !domainInList(cookie.domain, settings.exemptDomains);
// Cookies on blocked domains are deleted the moment they appear.
const blocked = (cookie) => domainInList(cookie.domain, settings.blockedDomains);

// --------------------------------------------------------------------------
// Startup: restore persisted state
// --------------------------------------------------------------------------

async function init() {
    const stored = await chrome.storage.local.get(['stats', 'chartData', 'domainLastModified', 'lastSet']);
    if (stored.stats)               Object.assign(stats, stored.stats);
    if (stored.chartData)           chartData = stored.chartData;
    if (stored.domainLastModified)  domainLastModified = stored.domainLastModified;
    if (stored.lastSet)             lastSet = stored.lastSet;
    settings = await loadSettings();

    await recount();
    await ensureSweepAlarm();
    console.log('Initialized:', stats, settings);
}

// MV3 workers are torn down when idle and woken by the next event, so the
// first event always arrives while init() is still loading state. Every
// handler waits on this promise so no event mutates the defaults and gets
// clobbered when the stored values land.
const ready = init().catch((e) => console.error('init failed:', e));

// Run `fn` once state is loaded, logging rather than dropping any failure.
function whenReady(label, fn) {
    ready.then(fn).catch((e) => console.error(`${label} failed:`, e));
}

// Recount active cookies to correct any drift, and stamp any cookie not yet
// in lastSet (pre-install cookies, or events missed while the worker slept).
async function recount() {
    const all = await getAllCookies();
    stats.active = all.length;
    reconcileLastSet(all, Date.now());
    await chrome.storage.local.set({ stats, lastSet });
    lastSetDirty = false;
}

// Keep settings in sync when the side panel changes them.
chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
        if (changes[key]) {
            settings[key] = changes[key].newValue ?? DEFAULT_SETTINGS[key];
            console.log(`setting ${key} =`, settings[key]);
        }
    }
    if (changes.blockedDomains) whenReady('purge', () => purgeBlocked('domain blocked'));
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
    if (!managed(cookie) || !exceedsMaxAge(cookie, settings.maxAgeDays)) return;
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
        if (!managed(cookie) || !exceedsMaxAge(cookie, days, nowSec)) continue;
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
    const count  = await removeCookies(
        all.filter(c => managed(c) && exceedsMaxAge(c, days, nowSec)), 'deleteOverMaxAge');
    console.log(`Deleted ${count} cookies over ${days}d`);
    return count;
}

// Delete every session cookie (no expiry) on a non-exempt domain. This is
// what closing the browser was supposed to do. Returns the count removed.
async function clearSessionCookies(reason) {
    const all   = await getAllCookies();
    const count = await removeCookies(all.filter(c => !c.expirationDate && managed(c)), reason);
    console.log(`Cleared ${count} session cookies (${reason})`);
    return count;
}

// Delete every cookie on a blocked domain. Returns the count removed.
async function purgeBlocked(reason) {
    if (settings.blockedDomains.length === 0) return 0;
    const all   = await getAllCookies();
    const count = await removeCookies(all.filter(blocked), reason);
    if (count) console.log(`Purged ${count} cookies from blocked domains (${reason})`);
    return count;
}

// Periodic sweep: purge blocked domains, reconcile lastSet and delete
// session cookies that have gone unset for longer than the session max age.
async function sweep() {
    await purgeBlocked('sweep');
    const all = await getAllCookies();
    const now = Date.now();
    reconcileLastSet(all, now);

    if (settings.sessionMaxAgeEnabled) {
        const limitMs = settings.sessionMaxAgeHours * 3600 * 1000;
        const count = await removeCookies(
            all.filter(c => !c.expirationDate && managed(c) && now - lastSet[cookieKey(c)] >= limitMs), 'sweep');
        if (count) console.log(`Sweep expired ${count} session cookies over ${settings.sessionMaxAgeHours}h`);
    }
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
    if (alarm.name === SWEEP_ALARM) whenReady('sweep', onSweepAlarm);
});

// Screen lock is the closest signal the browser offers for a laptop going to sleep.
chrome.idle.onStateChanged.addListener((state) => {
    whenReady('idle handler', async () => {
        if (state === 'locked' && settings.clearOnSleep) await clearSessionCookies('screen lock');
    });
});

// Browser start: defeats "Continue where you left off" restoring session cookies.
chrome.runtime.onStartup.addListener(() => {
    whenReady('startup handler', async () => {
        if (settings.clearOnSleep) await clearSessionCookies('browser start');
    });
});

chrome.runtime.onInstalled.addListener(() => {
    whenReady('install handler', ensureSweepAlarm);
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

// Chrome has sidePanel, Firefox has sidebarAction; each branch only runs
// where its API exists.
const { sidePanel, sidebarAction } = chrome;
if (sidePanel) {
    // Chrome: the toolbar button opens the side panel.
    sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((error) => console.error(error));
} else if (sidebarAction) {
    // Firefox: toggle the sidebar from the button click (a user gesture).
    chrome.action.onClicked.addListener(() => {
        sidebarAction.toggle().catch((error) => console.error(error));
    });
}

// Firefox grants host permissions on request rather than at install. Once
// the user grants them, the cookie jar becomes visible: recount and stamp.
chrome.permissions?.onAdded?.addListener(() => {
    whenReady('permission handler', async () => {
        await recount();
        console.log('Host permission granted; active cookies:', stats.active);
    });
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
        if (cause === 'explicit' && !removed) selfSets.delete(key);
        return;
    }

    if (cause === 'overwrite') {
        // First half of an update: old cookie being displaced.
        pendingOverwrites.set(key, now);
        return; // nothing to persist yet
    }

    const bucket = getBucket();
    domainLastModified[cookie.domain] = now;

    if (!removed) {
        // Either a new cookie or the second half of an update.
        if (pendingOverwrites.delete(key)) {
            stats.updated++;
            bucket.updated++;
        } else {
            stats.added++;
            bucket.added++;
        }
        lastSet[key] = now;      // sliding clock: any set by the site restarts it
        if (blocked(cookie)) removeCookies([cookie], 'blocked');
        else                 enforceMaxAge(cookie);
    } else {
        // Removed by the site (explicit), by the browser (expired,
        // expired_overwrite) or to make room (evicted).
        stats.removed++;
        bucket.removed++;
        if (cause.startsWith('expired')) stats.expired++;
        delete lastSet[key];
    }

    markLastSetDirty();
    scheduleFlush();
}

chrome.cookies.onChanged.addListener((details) => {
    // Promise callbacks run in registration order, so event order is preserved.
    ready.then(() => handleCookieChange(details));
});
