// --------------------------------------------------------------------------
// CookieCutter
// Copyright (c) 2025 - 2027 Max Vilimpoc, all rights reserved
// --------------------------------------------------------------------------

import { getAllCookies, setCookieExpiry, removeCookie, exceedsMaxAge } from './cookie-utils.js';

console.log('Run service-worker.js');

// --------------------------------------------------------------------------
// State
// --------------------------------------------------------------------------

let stats = { active: 0, added: 0, updated: 0, removed: 0, expired: 0 };
let maxAgeDays = 14;

// chartData: { [secondStr]: { added, updated, removed } }
// Keyed by Unix second string for easy serialization and gap detection.
let chartData = {};

// domainLastModified: { [domain]: timestampMs }
let domainLastModified = {};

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

function cookieKey(c) {
    return `${c.name}||${c.domain}||${c.path}||${c.storeId}`;
}

// --------------------------------------------------------------------------
// Startup: restore persisted state
// --------------------------------------------------------------------------

async function init() {
    const stored = await chrome.storage.local.get(['stats', 'chartData', 'domainLastModified', 'maxAgeDays']);
    if (stored.stats)               Object.assign(stats, stored.stats);
    if (stored.chartData)           chartData = stored.chartData;
    if (stored.domainLastModified)  domainLastModified = stored.domainLastModified;
    if (stored.maxAgeDays !== undefined) maxAgeDays = stored.maxAgeDays;

    // Recount active cookies to correct any drift.
    const all = await getAllCookies();
    stats.active = all.length;
    await chrome.storage.local.set({ stats, chartData, domainLastModified });
    console.log('Initialized:', stats);
}

// MV3 workers are torn down when idle and woken by the next event, so the
// first event always arrives while init() is still loading state. Every
// handler waits on this promise so no event mutates the defaults and gets
// clobbered when the stored values land.
const ready = init().catch((e) => console.error('init failed:', e));

// Keep maxAgeDays in sync when the side panel changes it.
chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.maxAgeDays) {
        maxAgeDays = changes.maxAgeDays.newValue ?? 14;
        console.log('maxAgeDays updated to', maxAgeDays);
    }
});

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
    if (!exceedsMaxAge(cookie, maxAgeDays)) return;
    const maxExpirySec = Date.now() / 1000 + maxAgeDays * 86400;
    if (await capCookie(cookie, maxExpirySec)) {
        console.log(`Capped ${cookie.name} on ${cookie.domain} to ${maxAgeDays}d`);
    }
}

// Cap every existing cookie that exceeds the limit. Returns the count capped.
async function capAllCookies(days) {
    const all          = await getAllCookies();
    const nowSec       = Date.now() / 1000;
    const maxExpirySec = nowSec + days * 86400;
    let count = 0;
    for (const cookie of all) {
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

// Requests from the side panel.
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type !== 'capAll' && msg?.type !== 'deleteOverMaxAge') return false;

    ready.then(async () => {
        const days = Number.isFinite(msg.maxAgeDays) && msg.maxAgeDays >= 1 ? msg.maxAgeDays : maxAgeDays;
        maxAgeDays = days;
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

chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch((error) => console.error(error));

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
        enforceMaxAge(cookie);
    }
    else if (cause === 'explicit' && removed === true) {
        stats.removed++;
        bucket.removed++;
        domainLastModified[cookie.domain] = now;
    }
    else if (cause === 'expired' || cause === 'expired_overwrite') {
        stats.removed++;
        stats.expired++;
        bucket.removed++;
        domainLastModified[cookie.domain] = now;
    }
    else if (cause === 'evicted') {
        stats.removed++;
        bucket.removed++;
        domainLastModified[cookie.domain] = now;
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
