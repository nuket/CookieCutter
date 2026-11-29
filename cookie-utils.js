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

// Build the URL that chrome.cookies.set() / remove() need to address a cookie.
// A leading "." on the domain must be stripped to form a valid host.
export function cookieUrl(cookie) {
    const protocol = cookie.secure ? 'https:' : 'http:';
    const host     = cookie.domain.startsWith('.') ? cookie.domain.slice(1) : cookie.domain;
    return `${protocol}//${host}${cookie.path}`;
}

// Fetch every cookie. Passing an empty partitionKey asks Chrome for both
// partitioned (CHIPS) and unpartitioned cookies; older versions reject it,
// so fall back to the unpartitioned-only form.
export async function getAllCookies() {
    try {
        return await chrome.cookies.getAll({ partitionKey: {} });
    } catch {
        return chrome.cookies.getAll({});
    }
}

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

// Reduce user input or a cookie domain to a bare lowercase host:
// strips scheme, path, port, surrounding whitespace and leading dots.
export function normalizeDomain(input) {
    let d = String(input ?? '').trim().toLowerCase();
    d = d.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');   // scheme
    d = d.split('/')[0].split('?')[0].split('#')[0]; // path / query / fragment
    d = d.split(':')[0];                             // port
    return d.replace(/^\.+/, '').replace(/\.+$/, '');
}

// True when cookieDomain is the entry itself or a subdomain of it.
export function domainMatches(cookieDomain, entry) {
    const d = normalizeDomain(cookieDomain);
    return d === entry || d.endsWith('.' + entry);
}

// True when cookieDomain is covered by any entry in the list.
export function domainInList(cookieDomain, list) {
    return list.some(e => domainMatches(cookieDomain, e));
}
