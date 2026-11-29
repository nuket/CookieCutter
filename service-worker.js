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

// Cookies this extension re-set itself to cap their expiry. The "explicit"
// add event that write produces is maintenance noise, not site activity, so
// it is swallowed rather than counted. It is recognised by the exact expiry
// we wrote, which a site write landing in the same window will not carry.
// The TTL only guards against a leak if the event never comes.
// key = cookieKey(), value = { ts, expirationDate }.
const selfSets = new Map();
const SELF_SET_TTL_MS = 30 * 1000;

let debounceTimer = null;

const SWEEP_ALARM      = 'sweep';
const SWEEP_PERIOD_MIN = 1;
// A sweep tick arriving this late means the machine was asleep (or the
// browser was closed) in between.
const SLEEP_GAP_MS     = 5 * 60 * 1000;
// A cookie capped by the event handler expires maxAgeDays after its lastSet
// stamp, give or take the milliseconds between the two. Anything further
// out than this was set without us seeing it.
const CAP_SLACK_SEC    = 60;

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

    await ensureSweepAlarm();
    await sweep('startup');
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

// Keep settings in sync when the side panel changes them, and apply the
// new rules to the jar straight away rather than at the next minute tick.
chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    let changed = false;
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
        if (changes[key]) {
            settings[key] = changes[key].newValue ?? DEFAULT_SETTINGS[key];
            console.log(`setting ${key} =`, settings[key]);
            changed = true;
        }
    }
    if (changed) whenReady('sweep', () => sweep('settings changed'));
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
    if (lastSetTimer) clearTimeout(lastSetTimer);
    lastSetTimer = null;
    if (!lastSetDirty) return;
    lastSetDirty = false;
    await chrome.storage.local.set({ lastSet });
}

// Stamp unknown cookies and drop entries whose cookie is gone. An empty jar
// is more likely a missing host permission than a cleared browser, so the
// stamps are kept until cookies are visible again; stale ones go then.
function reconcileLastSet(all, now) {
    if (all.length === 0) return;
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
    selfSets.set(key, { ts: Date.now(), expirationDate: maxExpirySec });
    try {
        await setCookieExpiry(cookie, maxExpirySec);
        return true;
    } catch (e) {
        selfSets.delete(key);
        console.warn('capCookie failed for', cookie.name, 'on', cookie.domain, e);
        return false;
    }
}

// Treat `nowMs` as the moment `cookie` was set: record it, and if the expiry
// lies further out than maxAgeDays past it, cut it back. Never extends a
// cookie. Returns true when a cut was made.
async function capFrom(cookie, nowMs) {
    const key = cookieKey(cookie);
    if (lastSet[key] !== nowMs) { lastSet[key] = nowMs; markLastSetDirty(); }
    if (!exceedsMaxAge(cookie, settings.maxAgeDays, nowMs / 1000)) return false;
    return capCookie(cookie, nowMs / 1000 + settings.maxAgeDays * 86400);
}

// Event path: a site just set this cookie.
async function enforceMaxAge(cookie, nowMs) {
    if (!managed(cookie)) return;
    if (await capFrom(cookie, nowMs)) {
        console.log(`Capped ${cookie.name} on ${cookie.domain} to ${settings.maxAgeDays}d`);
    }
}

// Apply Now: cut every cookie that outlives the limit as of now. Returns the
// count cut.
async function capAllCookies() {
    const all = await getAllCookies();
    const now = Date.now();
    let count = 0;
    for (const cookie of all) {
        if (managed(cookie) && await capFrom(cookie, now)) count++;
    }
    await flushLastSet();
    console.log(`Capped ${count} cookies to ${settings.maxAgeDays}d`);
    return count;
}

// Delete every existing cookie that exceeds the limit. Returns the count removed.
// These removals are user-requested, so they are counted like any other removal.
async function deleteOverMaxAge() {
    const all    = await getAllCookies();
    const nowSec = Date.now() / 1000;
    const count  = await removeCookies(
        all.filter(c => managed(c) && exceedsMaxAge(c, settings.maxAgeDays, nowSec)), 'deleteOverMaxAge');
    console.log(`Deleted ${count} cookies over ${settings.maxAgeDays}d`);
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

// --------------------------------------------------------------------------
// Sweep: the full pass
// --------------------------------------------------------------------------
//
// Everything the event handler enforces is enforced here as well, over the
// whole jar. It runs at worker start, once a minute, when a setting changes
// and when Firefox grants host access. The event handler is the fast path;
// this is what makes the rules hold when an event never reached us: the
// worker was down, the extension was reloaded, or a restored session set
// fifty cookies at once while the worker was still starting.

async function sweep(reason) {
    const now = Date.now();
    let all = await getAllCookies();

    // Blocked domains hold no cookies.
    if (settings.blockedDomains.length > 0) {
        const purged = await removeCookies(all.filter(blocked), `${reason}: blocked`);
        if (purged) console.log(`Purged ${purged} cookies from blocked domains (${reason})`);
        all = all.filter(c => !blocked(c));
    }

    reconcileLastSet(all, now);

    // Persistent cookies expire no later than maxAgeDays after they were set.
    // One that expires later than maxAgeDays past its stamp was set, or re-set,
    // without the event reaching us (or the limit was lowered since), so now
    // stands in for the set time.
    let capped = 0;
    for (const cookie of all) {
        if (!cookie.expirationDate || !managed(cookie)) continue;
        const stampSec = lastSet[cookieKey(cookie)] / 1000;
        if (cookie.expirationDate <= stampSec + settings.maxAgeDays * 86400 + CAP_SLACK_SEC) continue;
        if (await capFrom(cookie, now)) capped++;
    }
    if (capped) console.log(`Capped ${capped} cookies that outlived the limit (${reason})`);

    // Session cookies die sessionMaxAgeHours after they were last set.
    let expired = 0;
    if (settings.sessionMaxAgeEnabled) {
        const limitMs = settings.sessionMaxAgeHours * 3600 * 1000;
        expired = await removeCookies(
            all.filter(c => !c.expirationDate && managed(c) && now - lastSet[cookieKey(c)] >= limitMs), `${reason}: session`);
        if (expired) console.log(`Expired ${expired} session cookies over ${settings.sessionMaxAgeHours}h (${reason})`);
    }

    // Correct any drift in the active count. Removals also trigger a flush
    // through their events, but a sweep that removed nothing would otherwise
    // never write a corrected count.
    const active = all.length - expired;
    if (stats.active !== active) {
        stats.active = active;
        await chrome.storage.local.set({ stats });
    }
    await flushLastSet();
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
    await sweep('tick');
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
            ? await capAllCookies()
            : await deleteOverMaxAge();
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
        await sweep('host permission granted');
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
    for (const [k, v] of map) {
        if (now - v.ts > ttl) map.delete(k);
    }
}

// Browsers store expiry to the second; we write it to the millisecond.
const sameExpiry = (a, b) => Math.abs(a - b) < 1;

function handleCookieChange(details) {
    const { cause, removed, cookie } = details;
    const key = cookieKey(cookie);
    const now = Date.now();

    evictStale(selfSets, SELF_SET_TTL_MS, now);

    // An "overwrite" event is the old cookie being displaced and is always
    // followed by the "explicit" add of the new one, which carries everything
    // we need. Pairing the two is unnecessary: lastSet already says whether
    // the cookie existed, which is what makes an add an update.
    if (cause === 'overwrite') return;

    if (!removed) {
        const self = selfSets.get(key);
        if (self && sameExpiry(cookie.expirationDate, self.expirationDate)) {
            selfSets.delete(key);   // our own cap landing; the site's stamp stands
            return;
        }
        const bucket = getBucket();
        if (key in lastSet) {
            stats.updated++;
            bucket.updated++;
        } else {
            stats.added++;
            bucket.added++;
        }
        lastSet[key] = now;      // sliding clock: any set by the site restarts it
        if (blocked(cookie)) removeCookies([cookie], 'blocked');
        else                 enforceMaxAge(cookie, now);
    } else {
        // Removed by the site (explicit), by the browser (expired,
        // expired_overwrite) or to make room (evicted).
        const bucket = getBucket();
        stats.removed++;
        bucket.removed++;
        if (cause.startsWith('expired')) stats.expired++;
        delete lastSet[key];
    }

    domainLastModified[cookie.domain] = now;
    markLastSetDirty();
    scheduleFlush();
}

chrome.cookies.onChanged.addListener((details) => {
    // Promise callbacks run in registration order, so event order is preserved.
    ready.then(() => handleCookieChange(details));
});
