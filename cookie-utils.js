// --------------------------------------------------------------------------
// CookieCutter — shared cookie helpers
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

// Firefox exposes the promise-returning API as `browser`; Chrome as `chrome`
// (newer Chrome has both). Prefer `browser` so every call below returns a
// promise in either browser. This shadows the global only in this module.
const chrome = globalThis.browser ?? globalThis.chrome;

// A cookie's domain as a host: domain cookies carry a leading "." that is
// not part of the host name.
const hostOf = (domain) => domain.startsWith('.') ? domain.slice(1) : domain;

// Build the URL that chrome.cookies.set() / remove() need to address a cookie.
export function cookieUrl(cookie) {
    const protocol = cookie.secure ? 'https:' : 'http:';
    return `${protocol}//${hostOf(cookie.domain)}${cookie.path}`;
}

// Every cookie in one store: the extension's own when no id is given.
// Passing an empty partitionKey asks for both partitioned (CHIPS) and
// unpartitioned cookies; older versions reject it, so fall back to the
// unpartitioned-only form.
async function cookiesInStore(storeId) {
    const filter = storeId === undefined ? {} : { storeId };
    try {
        return await chrome.cookies.getAll({ ...filter, partitionKey: {} });
    } catch {
        return chrome.cookies.getAll(filter);
    }
}

// Firefox keeps the cookies of each container in a store of its own, and
// getAll() only ever reads one store.
const CONTAINER_STORE = /^firefox-container-\d+$/;

// Fetch every cookie: the default store plus every Firefox container.
// Containers are found two ways, because the browser only lists those with
// a tab open right now: from that list, and from `knownStoreIds`, the
// stores cookies have been seen in before (see storeIdsIn). Private windows
// are left out on purpose: their cookies die with the window, and nothing
// about them belongs in the panel or in storage.
export async function getAllCookies(knownStoreIds = []) {
    const all = await cookiesInStore();
    const ids = new Set(knownStoreIds);
    try {
        for (const store of await chrome.cookies.getAllCookieStores()) ids.add(store.id);
    } catch { /* not available: the default store is all there is */ }
    for (const id of ids) {
        if (!CONTAINER_STORE.test(id)) continue;
        try {
            all.push(...await cookiesInStore(id));
        } catch { /* the container has been deleted */ }
    }
    return all;
}

// The store id inside a cookieKey: the second field from the end, found
// from the end because a name or path may itself hold "||".
export function storeIdOf(key) {
    const end = key.lastIndexOf('||');
    return key.slice(key.lastIndexOf('||', end - 1) + 2, end);
}

// The store ids named in a last-set record (keyed by cookieKey).
export function storeIdsIn(lastSet) {
    const ids = new Set();
    for (const key of Object.keys(lastSet)) ids.add(storeIdOf(key));
    return ids;
}

// Private windows: Firefox's private store and Chrome's incognito store.
export const isPrivateStore = (storeId) => storeId === 'firefox-private' || storeId === '1';

export function removeCookie(cookie) {
    const details = {
        url:     cookieUrl(cookie),
        name:    cookie.name,
        storeId: cookie.storeId,
    };
    if (cookie.partitionKey) details.partitionKey = cookie.partitionKey;
    return chrome.cookies.remove(details);
}

// Remove each cookie in turn, logging failures. Returns the count removed.
// remove() resolves null for a cookie that was already gone; that is not a
// failure, but it is not a removal either.
export async function removeCookies(cookies, reason) {
    let count = 0;
    for (const cookie of cookies) {
        try {
            if (await removeCookie(cookie)) count++;
        } catch (e) {
            console.warn(`${reason}: remove failed for`, cookie.name, 'on', cookie.domain, e);
        }
    }
    return count;
}

// Re-set a cookie with every attribute preserved except its expiry.
export async function setCookieExpiry(cookie, expirationDate) {
    const details = {
        url:            cookieUrl(cookie),
        name:           cookie.name,
        value:          cookie.value,
        domain:         cookie.hostOnly ? undefined : cookie.domain,
        path:           cookie.path,
        secure:         cookie.secure,
        httpOnly:       cookie.httpOnly,
        sameSite:       cookie.sameSite === 'unspecified' ? undefined : cookie.sameSite,
        expirationDate,
        storeId:        cookie.storeId,
    };
    if (cookie.partitionKey) details.partitionKey = cookie.partitionKey;
    const result = await chrome.cookies.set(details);
    // Chrome can resolve null instead of rejecting when the write is refused.
    if (!result) throw new Error('browser refused the cookie');
    return result;
}

// Identity of a cookie across set/remove events and the last-set record.
export function cookieKey(c) {
    return `${c.name}||${c.domain}||${c.path}||${c.storeId}||${c.partitionKey?.topLevelSite ?? ''}`;
}

// The cookie as the jar holds it right now, or undefined if it is gone.
// A cookie object from an event or an earlier getAll() is a snapshot; this
// is how a caller finds out whether it still describes the jar.
export async function currentCookie(cookie) {
    const filter = {
        name:    cookie.name,
        domain:  hostOf(cookie.domain),
        path:    cookie.path,
        storeId: cookie.storeId,
    };
    if (cookie.partitionKey) filter.partitionKey = cookie.partitionKey;
    const key = cookieKey(cookie);
    // The domain filter also matches subdomains, and a host-only cookie can
    // sit beside a domain cookie of the same name, so pick by full identity.
    return (await chrome.cookies.getAll(filter)).find(c => cookieKey(c) === key);
}

// True when a cookie's expiry lies further out than maxAgeDays from now.
// Session cookies (no expirationDate) already die with the browser and are
// never treated as exceeding the limit.
export function exceedsMaxAge(cookie, maxAgeDays, nowSec = Date.now() / 1000) {
    return Boolean(cookie.expirationDate) && cookie.expirationDate > nowSec + maxAgeDays * 86400;
}

// --------------------------------------------------------------------------
// Settings
// --------------------------------------------------------------------------

export const DEFAULT_SETTINGS = {
    maxAgeDays:           14,     // persistent cookies: cap expiry to this many days from when set
    maxAgeEnabled:        true,
    sessionMaxAgeHours:   24,     // session cookies: delete this many hours after last set
    sessionMaxAgeEnabled: true,
    clearOnSleep:         false,  // delete session cookies on sleep / lock / browser start
    exemptDomains:        [],     // "leave alone" domains: never aged or cleared automatically
    blockedDomains:       [],     // domains whose cookies are deleted the moment they are set
};

export async function loadSettings() {
    const stored = await chrome.storage.local.get(Object.keys(DEFAULT_SETTINGS));
    const out = { ...DEFAULT_SETTINGS };
    for (const [k, v] of Object.entries(stored)) {
        if (v !== undefined && v !== null) out[k] = v;
    }
    return out;
}

// --------------------------------------------------------------------------
// Domain lists ("leave alone" and "blocked")
// --------------------------------------------------------------------------

// Reduce what a user typed to the form cookie domains take: a bare lowercase
// host, in punycode if it has non-ASCII labels. A URL, a host with a port and
// a pattern such as "*.example.com" are all accepted. Returns '' for input
// that is not a host at all, so it never becomes a list entry that can match
// nothing.
export function normalizeDomain(input) {
    let d = String(input ?? '').trim().toLowerCase();
    d = d.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');   // scheme
    d = d.split(/[/?#]/)[0];                         // path / query / fragment
    d = d.replace(/^.*@/, '');                       // user:password@
    d = d.replace(/^(\*?\.)+/, '');                  // "*." and leading dots
    try {
        d = new URL('http://' + d).hostname;         // drops the port, punycodes, rejects non-hosts
    } catch {
        return '';
    }
    return d.replace(/\.+$/, '');
}

// True when cookieDomain is the entry itself or a subdomain of it. Entries
// have been through normalizeDomain(); cookie domains come from the browser
// already lowercase and in punycode, so only the dots at either end differ.
export function domainMatches(cookieDomain, entry) {
    let d = hostOf(cookieDomain);
    if (d.endsWith('.')) d = d.slice(0, -1);
    return d === entry || d.endsWith('.' + entry);
}

// True when cookieDomain is covered by any entry in the list.
export function domainInList(cookieDomain, list) {
    return list.length > 0 && list.some(e => domainMatches(cookieDomain, e));
}
