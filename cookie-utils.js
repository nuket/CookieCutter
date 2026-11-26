// --------------------------------------------------------------------------
// CookieCutter — shared cookie helpers
// Copyright (c) 2025 - 2027 Max Vilimpoc, all rights reserved
// --------------------------------------------------------------------------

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

// Re-set a cookie with every attribute preserved except its expiry.
export function setCookieExpiry(cookie, expirationDate) {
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
    return chrome.cookies.set(details);
}

// True when a cookie's expiry lies further out than maxAgeDays from now.
// Session cookies (no expirationDate) already die with the browser and are
// never treated as exceeding the limit.
export function exceedsMaxAge(cookie, maxAgeDays, nowSec = Date.now() / 1000) {
    return Boolean(cookie.expirationDate) && cookie.expirationDate > nowSec + maxAgeDays * 86400;
}
