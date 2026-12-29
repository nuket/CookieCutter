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
    getAllCookies as getAllCookiesIn, storeIdsIn, storeIdOf, isPrivateStore, currentCookie,
    setCookieExpiry, removeCookies, exceedsMaxAge, cookieKey, domainInList, DEFAULT_SETTINGS, loadSettings,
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

// Our own writes that are still in flight: cookies this extension re-set
// with a different expiry.
// key = cookieKey(), value = [{ ts, value, expirationDate, landed }].
//
// The "explicit" add event such a write produces is maintenance noise, not
// site activity, so it is swallowed rather than counted. It is recognised by
// the exact expiry we wrote, which a site write landing in the same window
// will not carry. `landed` resolves once the browser has applied the write.
//
// An entry stays until its event arrives. Events come in the order the jar
// changed, so while a key is listed here, a site event handled for it
// happened before our write landed. The TTL only guards against a leak if
// the event never comes.
const selfSets = new Map();
const SELF_SET_TTL_MS = 30 * 1000;

// Cookie keys we are removing ourselves to undo one of those writes (see
// undoResurrection). Like the write, the removal is not site activity.
const selfRemoves = new Set();

let flushTimer = null;

// When the user started the extension: null until they have, 0 for an
// installation that predates the question. Until then it watches and counts
// but changes nothing: no cookie is cut, expired or blocked. The side panel
// shows what starting would do and sets this when the user agrees.
let startedAt = null;
const running = () => startedAt !== null;

const SWEEP_ALARM      = 'sweep';
const SWEEP_PERIOD_MIN = 1;
// A sweep tick arriving this late means the machine was asleep (or the
// browser was closed) in between.
const SLEEP_GAP_MS     = 5 * 60 * 1000;
// A cookie capped by the event handler expires maxAgeDays after its lastSet
// stamp, give or take the milliseconds between the two. Anything further
// out than this was set without us seeing it.
const CAP_SLACK_SEC    = 60;

// The whole jar, including every Firefox container a cookie has been seen in.
const getAllCookies = () => getAllCookiesIn(storeIdsIn(lastSet));

// Cookies on "leave alone" domains are skipped by every automatic rule.
const managed = (cookie) => !domainInList(cookie.domain, settings.exemptDomains);
// Cookies on blocked domains are deleted the moment they appear.
const blocked = (cookie) => domainInList(cookie.domain, settings.blockedDomains);

// --------------------------------------------------------------------------
// Startup: restore persisted state
// --------------------------------------------------------------------------

async function init() {
    const stored = await chrome.storage.local.get(['stats', 'chartData', 'domainLastModified', 'lastSet', 'startedAt']);
    if (stored.stats)               Object.assign(stats, stored.stats);
    if (stored.chartData)           chartData = stored.chartData;
    if (stored.domainLastModified)  domainLastModified = stored.domainLastModified;
    if (stored.lastSet)             lastSet = stored.lastSet;
    settings = await loadSettings();

    if (stored.startedAt === undefined) {
        // Nobody has been asked yet. An installation with activity on record
        // comes from a version that started by itself and is already at work,
        // so it carries on. A new one waits. Either way the answer is written
        // down, so what a waiting installation records is never mistaken for
        // the first case.
        startedAt = stored.stats || stored.lastSet ? 0 : null;
        await chrome.storage.local.set({ startedAt });
    } else {
        startedAt = typeof stored.startedAt === 'number' ? stored.startedAt : null;
    }
    showWaitingBadge();

    // State is loaded; a first pass that fails is retried by the next tick.
    try {
        await ensureSweepAlarm();
        await sweep('startup');
    } catch (e) {
        console.error('startup sweep failed:', e);
    }
    console.log('Initialized:', stats, settings);
}

// MV3 workers are torn down when idle and woken by the next event, so the
// first event always arrives while init() is still loading state. Every
// handler waits on this promise so no event mutates the defaults and gets
// clobbered when the stored values land.
//
// If the stored state cannot be read the promise rejects and no handler
// runs at all. Carrying on with defaults would cut and delete cookies on
// domains the user has exempted, and write counters restarted from zero
// over the stored ones. The next worker start tries again.
const ready = init();
ready.catch((e) => console.error('init failed; idle until the next start:', e));

// Run `fn` once state is loaded, logging rather than dropping any failure.
// Callbacks run in the order they were registered, so events stay in order.
function whenReady(label, fn) {
    ready.then(async () => {
        try {
            await fn();
        } catch (e) {
            console.error(`${label} failed:`, e);
        }
    }, () => { /* init failed: reported above */ });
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
    if (changes.startedAt) whenReady('start', () => setStartedAt(changes.startedAt.newValue));
});

// The side panel's Start button lands here.
async function setStartedAt(value) {
    const next = typeof value === 'number' ? value : null;
    if (next === startedAt) return;   // our own write in init()
    startedAt = next;
    showWaitingBadge();
    if (!running()) return;
    console.log('Started: the rules now apply');
    await sweep('started');
}

// A "!" on the toolbar button for as long as the extension is waiting to be
// started. Not every browser has a badge (Firefox for Android does not).
function showWaitingBadge() {
    const quietly = (call) => { try { Promise.resolve(call()).catch(() => {}); } catch { /* no badge here */ } };
    quietly(() => chrome.action?.setBadgeBackgroundColor?.({ color: '#b45309' }));
    quietly(() => chrome.action?.setBadgeText?.({ text: running() ? '' : '!' }));
}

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
    // Cookies of a private window are stamped in memory, which the event
    // path needs, but their names and domains are never written down.
    const persisted = {};
    for (const [key, ts] of Object.entries(lastSet)) {
        if (!isPrivateStore(storeIdOf(key))) persisted[key] = ts;
    }
    await chrome.storage.local.set({ lastSet: persisted });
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

function trackSelfSet(key, entry) {
    const list = selfSets.get(key);
    if (list) list.push(entry);
    else      selfSets.set(key, [entry]);
}

function dropSelfSet(key, entry) {
    const list = selfSets.get(key);
    const i    = list ? list.indexOf(entry) : -1;
    if (i < 0) return;
    list.splice(i, 1);
    if (list.length === 0) selfSets.delete(key);
}

// Browsers store expiry to the second; we write it to the millisecond.
// Two session cookies (no expiry at all) also count as the same.
const sameExpiry = (a, b) => a === b || Math.abs(a - b) < 1;

// If an add event carrying this expiry is one of our own writes landing,
// retire that write and return true.
function takeSelfSet(key, expirationDate) {
    const entry = selfSets.get(key)?.find(s => sameExpiry(s.expirationDate, expirationDate));
    if (entry) dropSelfSet(key, entry);
    return Boolean(entry);
}

function evictStaleSelfSets(now) {
    for (const [key, list] of selfSets) {
        for (const entry of [...list]) {
            if (now - entry.ts > SELF_SET_TTL_MS) dropSelfSet(key, entry);
        }
    }
}

// Re-set `cookie` with the given expiry (none makes it a session cookie),
// tracked as a write of ours. Resolves true once the browser has applied
// it, false if the browser refused. Never rejects.
function selfSet(cookie, expirationDate) {
    const key   = cookieKey(cookie);
    const entry = { ts: Date.now(), value: cookie.value, expirationDate };
    trackSelfSet(key, entry);
    entry.landed = setCookieExpiry(cookie, expirationDate).then(() => true, (e) => {
        dropSelfSet(key, entry);
        console.warn('write failed for', cookie.name, 'on', cookie.domain, e);
        return false;
    });
    return entry.landed;
}

// Waits for `writes` (entries of selfSets for this cookie) to land, then
// returns the jar's copy of the cookie if it is one of them, else undefined.
async function ourCopyInJar(writes, cookie) {
    await Promise.all(writes.map(w => w.landed));
    const live = await currentCookie(cookie);
    const ours = live && writes.some(w => live.value === w.value && sameExpiry(live.expirationDate, w.expirationDate));
    return ours ? live : undefined;
}

// Cut `cookie` back to expire maxAgeDays after `nowMs`, and record `nowMs`
// as the moment it was set. Returns true when the cut was made.
//
// `cookie` is a snapshot: milliseconds old on the event path, seconds old
// deep inside a pass or after a cold start. The browser offers no
// compare-and-set, so writing a stale snapshot back would undo whatever the
// site did in between: bring back a cookie it has deleted, or put an old
// value over a newer one. So the jar is asked again first, and the cut is
// dropped unless the cookie is still exactly as it was seen. That leaves the
// moment between asking and writing, which the change handler covers.
async function capCookie(cookie, nowMs) {
    const key   = cookieKey(cookie);
    const stamp = lastSet[key];
    let live;
    try {
        live = await currentCookie(cookie);
    } catch (e) {
        // Asking failed, which is not the same as the cookie being gone.
        // Leaving it uncut is the worse outcome, so go by the snapshot.
        console.warn('could not re-read', cookie.name, 'on', cookie.domain, e);
        live = cookie;
    }
    if (!live || live.value !== cookie.value || !sameExpiry(live.expirationDate, cookie.expirationDate)) return false;
    // A site event for this cookie was handled while we were asking: it takes over.
    if (lastSet[key] !== stamp) return false;
    if (stamp !== nowMs) { lastSet[key] = nowMs; markLastSetDirty(); }
    return selfSet(cookie, nowMs / 1000 + settings.maxAgeDays * 86400);
}

// Event path: a site just set this cookie, and the handler has stamped it
// with `nowMs`. `overtook` lists the writes of ours that were still in
// flight when the event was handled, if any.
async function enforceMaxAge(cookie, nowMs, overtook) {
    try {
        const key     = cookieKey(cookie);
        const exceeds = settings.maxAgeEnabled && managed(cookie) && exceedsMaxAge(cookie, settings.maxAgeDays, nowMs / 1000);
        let capped;
        if (!overtook) {
            capped = exceeds && await capCookie(cookie, nowMs);
        } else {
            // The site set this cookie before those writes landed, so they
            // landed on top of it. If the jar now holds one of them, it holds
            // what the cookie was before: put this newer one back, cut to the
            // limit if it needs it and otherwise exactly as the site set it.
            const ours = await ourCopyInJar(overtook, cookie);
            if (!ours || lastSet[key] !== nowMs) return;          // nothing of ours on top, or a later event took over
            if (ours.value === cookie.value && exceeds) return;   // our copy is this cookie, already cut
            capped = await selfSet(cookie, exceeds ? nowMs / 1000 + settings.maxAgeDays * 86400 : cookie.expirationDate)
                && exceeds;
        }
        if (capped) console.log(`Capped ${cookie.name} on ${cookie.domain} to ${settings.maxAgeDays}d`);
    } catch (e) {
        console.warn('enforceMaxAge failed for', cookie.name, 'on', cookie.domain, e);
    }
}

// Event path: the site removed this cookie while `overtook`, writes of
// ours, were in flight. They land after the removal and bring the cookie
// back, so once they have landed our copy is taken out again.
async function undoResurrection(cookie, overtook) {
    const key = cookieKey(cookie);
    try {
        const ours = await ourCopyInJar(overtook, cookie);
        if (!ours || key in lastSet) return;   // nothing of ours there, or the site has set it again
        selfRemoves.add(key);
        if (!await removeCookies([ours], 'removed under our write')) selfRemoves.delete(key);
    } catch (e) {
        console.warn('undoResurrection failed for', cookie.name, 'on', cookie.domain, e);
    }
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
// whole jar. It runs at worker start, once a minute, when a setting changes,
// when the user starts the extension and when Firefox grants host access.
// The event handler is the fast path; this is what makes the rules hold when
// an event never reached us: the worker was down, the extension was
// reloaded, or a restored session set fifty cookies at once while the worker
// was still starting.

async function sweep(reason) {
    const now = Date.now();
    let all = await getAllCookies();

    // Not started: note what is there and keep the count right, nothing more.
    if (!running()) {
        reconcileLastSet(all, now);
        await finishSweep(all.length);
        return;
    }

    // Blocked domains hold no cookies.
    if (settings.blockedDomains.length > 0) {
        const purged = await removeCookies(all.filter(blocked), `${reason}: blocked`);
        if (purged) console.log(`Purged ${purged} cookies from blocked domains (${reason})`);
        all = all.filter(c => !blocked(c));
    }

    reconcileLastSet(all, now);

    // Persistent cookies expire no later than maxAgeDays after they were set.
    // One that expires later than maxAgeDays past its stamp was set, or re-set,
    // without the event reaching us (or the limit was lowered or switched on
    // since), so now stands in for the set time. With the limit switched off
    // persistent cookies keep the expiry their site gave them.
    let capped = 0;
    for (const cookie of settings.maxAgeEnabled ? all : []) {
        if (!cookie.expirationDate || !managed(cookie)) continue;
        const key   = cookieKey(cookie);
        const stamp = lastSet[key];
        // No stamp any more: the cookie was removed while this pass was
        // running. A write in flight: the event path is already on it.
        if (stamp === undefined || selfSets.has(key)) continue;
        if (cookie.expirationDate <= stamp / 1000 + settings.maxAgeDays * 86400 + CAP_SLACK_SEC) continue;
        if (exceedsMaxAge(cookie, settings.maxAgeDays, now / 1000)) {
            if (await capCookie(cookie, now)) capped++;
        } else if (stamp < now) {
            // Re-set unseen, but to an expiry within the limit: only the stamp was stale.
            lastSet[key] = now;
            lastSetDirty = true;
        }
    }
    if (capped) console.log(`Capped ${capped} cookies that outlived the limit (${reason})`);

    // Session cookies die sessionMaxAgeHours after they were last set. The
    // clock of a cookie seen before the user started the extension runs from
    // the start, so starting never deletes one on the spot.
    let expired = 0;
    if (settings.sessionMaxAgeEnabled) {
        const limitMs = settings.sessionMaxAgeHours * 3600 * 1000;
        const setAt   = (c) => Math.max(lastSet[cookieKey(c)], startedAt);
        expired = await removeCookies(
            all.filter(c => !c.expirationDate && managed(c) && now - setAt(c) >= limitMs), `${reason}: session`);
        if (expired) console.log(`Expired ${expired} session cookies over ${settings.sessionMaxAgeHours}h (${reason})`);
    }

    await finishSweep(all.length - expired);
}

// Correct any drift in the active count and save the stamps. Removals also
// trigger a flush through their events, but a sweep that removed nothing
// would otherwise never write a corrected count.
async function finishSweep(active) {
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
        if (running() && settings.clearOnSleep) await clearSessionCookies('resume from sleep');
    }
    await sweep('tick');
}

chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === SWEEP_ALARM) whenReady('sweep', onSweepAlarm);
});

// Screen lock is the closest signal the browser offers for a laptop going to sleep.
chrome.idle.onStateChanged.addListener((state) => {
    whenReady('idle handler', async () => {
        if (state === 'locked' && running() && settings.clearOnSleep) await clearSessionCookies('screen lock');
    });
});

// Browser start: defeats "Continue where you left off" restoring session cookies.
chrome.runtime.onStartup.addListener(() => {
    whenReady('startup handler', async () => {
        if (running() && settings.clearOnSleep) await clearSessionCookies('browser start');
    });
});

chrome.runtime.onInstalled.addListener((details) => {
    whenReady('install handler', async () => {
        await ensureSweepAlarm();
        // A new installation does nothing until the user starts it, and its
        // toolbar button may be tucked away in a menu. Put the question in
        // front of them instead of waiting to be found. A tab, because no
        // browser opens a side panel unasked; the panel moves there itself
        // on the first click (see the splash in side-panel.js).
        if (details?.reason === 'install' && !running()) await openPanelInTab();
    });
});

// --------------------------------------------------------------------------
// Side panel behavior
// --------------------------------------------------------------------------

// The panel page also works as an ordinary tab.
function openPanelInTab() {
    return chrome.tabs.create({ url: chrome.runtime.getURL('side-panel.html') });
}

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
} else {
    // Neither (Firefox for Android): the button opens the panel in a tab.
    chrome.action?.onClicked?.addListener(() => {
        openPanelInTab().catch((error) => console.error(error));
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
// Storage flush, at most twice a second
// --------------------------------------------------------------------------

// Half a second after the first unsaved event, however many follow. (A timer
// restarted by every event would never fire while a busy site kept setting
// cookies, and the panel would show nothing until it stopped.)
function scheduleFlush() {
    if (!flushTimer) flushTimer = setTimeout(flush, 500);
}

async function flush() {
    flushTimer = null;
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

function handleCookieChange(details) {
    const { cause, removed, cookie } = details;
    const key = cookieKey(cookie);
    const now = Date.now();

    evictStaleSelfSets(now);

    // An "overwrite" event is the old cookie being displaced and is always
    // followed by the "explicit" add of the new one, which carries everything
    // we need. Pairing the two is unnecessary: lastSet already says whether
    // the cookie existed, which is what makes an add an update.
    if (cause === 'overwrite') return;

    if (!removed) {
        if (takeSelfSet(key, cookie.expirationDate)) return;   // our own cap landing; the site's stamp stands
        const bucket = getBucket();
        if (key in lastSet) {
            stats.updated++;
            bucket.updated++;
        } else {
            stats.added++;
            bucket.added++;
        }
        lastSet[key] = now;      // sliding clock: any set by the site restarts it
        if (!running())           { /* counted and stamped; nothing is changed */ }
        else if (blocked(cookie)) removeCookies([cookie], 'blocked');
        else                      enforceMaxAge(cookie, now, selfSets.get(key)?.slice());
    } else {
        // Our own copy going again, unless the site has set the cookie anew
        // in the meantime and this removal took that one with it.
        if (selfRemoves.delete(key) && !(key in lastSet)) {
            scheduleFlush();
            return;
        }
        // Removed by the site (explicit), by the browser (expired,
        // expired_overwrite) or to make room (evicted).
        const bucket = getBucket();
        stats.removed++;
        bucket.removed++;
        if (cause.startsWith('expired')) stats.expired++;
        delete lastSet[key];
        if (selfSets.has(key)) undoResurrection(cookie, selfSets.get(key).slice());
    }

    domainLastModified[cookie.domain] = now;
    markLastSetDirty();
    scheduleFlush();
}

chrome.cookies.onChanged.addListener((details) => {
    whenReady('cookie event', () => handleCookieChange(details));
});
