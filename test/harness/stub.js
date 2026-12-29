// --------------------------------------------------------------------------
// CookieCutter test harness: WebExtension API stub
// --------------------------------------------------------------------------
//
// Enough of `browser.*` for the side panel and the service worker to run in
// a plain page: an in-memory cookie jar that emits Chrome-style onChanged
// events, storage areas that fire onChanged, alarms, idle, runtime
// messaging, permissions, i18n from the English messages file, and the
// Firefox sidebar action. Loaded as a classic script before the modules so
// `globalThis.browser` exists at import time.
//
// Test helpers beyond the real API:
//   browser.cookies.jar                      the live jar array, every store in one list
//   browser.cookies.siteSet(name, domain, s, storeId)
//                                            a site setting a cookie, s = seconds to expiry or 0 for session
//   browser.cookies.openStores               store ids getAllCookieStores() lists (those with a tab open)
//   browser.cookies.deletedStores            store ids that no longer exist: asking for one is an error
//   browser.storage.local.data               the backing object. It starts with startedAt: 0, an
//                                            installation already at work; delete the key for a new one.
//                                            It also starts with splashSeen: true, so a test of a new
//                                            installation gets the panel, not the splash over it
//   browser.tabs.opened                      urls passed to tabs.create()
//   browser.action.badge                     the toolbar badge text last set
//   browser.extension.sidebarViews           windows getViews() reports as the Firefox sidebar
//   browser.alarms.store                     created alarms by name
//   <event>.listeners / <event>.fire(...)    registered listeners, and a way to trigger them

(() => {
    const makeEvent = () => {
        const listeners = [];
        return { addListener: (f) => listeners.push(f), listeners, fire: (...a) => listeners.map(f => f(...a)) };
    };

    // Synchronous fetches: the data must exist before the modules import.
    const fetchJSON = (path) => {
        const xhr = new XMLHttpRequest();
        xhr.open('GET', path, false);
        xhr.send();
        return JSON.parse(xhr.responseText);
    };
    const messages = fetchJSON('_locales/en/messages.json');
    const manifest = fetchJSON('manifest.json');

    const getMessage = (key, subs = []) => {
        const m = messages[key];
        if (!m) return '';
        let out = m.message;
        for (const [name, ph] of Object.entries(m.placeholders ?? {})) {
            const idx = parseInt(ph.content.slice(1), 10) - 1;
            out = out.replace(new RegExp('\\$' + name + '\\$', 'gi'), subs[idx] ?? '');
        }
        return out;
    };

    // ---- storage ----
    const storageOnChanged = makeEvent();
    const area = (name) => {
        const data = {};
        return {
            data,
            async get(keys) {
                if (keys == null) return structuredClone(data);
                const list = Array.isArray(keys) ? keys : typeof keys === 'string' ? [keys] : Object.keys(keys);
                return Object.fromEntries(list.filter(k => k in data).map(k => [k, structuredClone(data[k])]));
            },
            async set(obj) {
                const changes = {};
                for (const [k, v] of Object.entries(obj)) {
                    changes[k] = { oldValue: data[k], newValue: structuredClone(v) };
                    data[k] = structuredClone(v);
                }
                setTimeout(() => storageOnChanged.fire(changes, name), 0);
            },
            async remove(k) { delete data[k]; },
        };
    };

    // ---- cookies ----
    const now = Date.now() / 1000;
    const day = 86400;
    const mk = (name, domain, o = {}) => ({
        name, value: 'v', domain, path: '/', secure: true, httpOnly: false, sameSite: 'lax',
        hostOnly: !domain.startsWith('.'), session: !o.exp, storeId: '0',
        expirationDate: o.exp ? now + o.exp : undefined,
        ...(o.pk ? { partitionKey: { topLevelSite: o.pk } } : {}),
    });
    // The default jar the panel tests render. Worker tests build their own.
    const jar = [
        mk('sid',    'login.example.com'),
        mk('prefs',  '.example.com',     { exp: 3 * day }),
        mk('theme',  '.example.com',     { exp: 20 * day }),
        mk('track',  '.ads.example.com', { exp: 400 * day }),
        mk('uid',    '.shop.co.uk',      { exp: 45 * day }),
        mk('cart',   'shop.co.uk'),
        mk('kept',   '.keep.me',         { exp: 700 * day }),
        mk('part',   '.embed.net',       { exp: 75 * day, pk: 'https://top.site' }),
        mk('<b>x</b>&"', 'weird.test',   { exp: 100 * day }),   // markup in a name must render as text
        mk('long', '.sub.averyveryverylongsubdomainname.extremely-long-registrable-domain-name-example.com', { exp: 10 * day }),
    ];
    const cookiesOnChanged = makeEvent();
    // Events arrive asynchronously, as in the browser.
    const fire = (cause, removed, cookie) =>
        setTimeout(() => cookiesOnChanged.fire({ cause, removed, cookie: structuredClone(cookie) }), 0);
    const DEFAULT_STORE = '0';
    const find = (name, domain, path, storeId = DEFAULT_STORE) =>
        jar.findIndex(c => c.name === name && c.domain === domain && c.path === path && c.storeId === storeId);

    const cookies = {
        onChanged: cookiesOnChanged,
        // As in the browser, one call reads one store: the default unless told otherwise.
        async getAll(filter = {}) {
            const storeId = filter.storeId ?? DEFAULT_STORE;
            if (cookies.deletedStores.includes(storeId)) throw new Error(`Invalid cookie store id: "${storeId}"`);
            const inStore = jar.filter(c => c.storeId === storeId);
            // A whole store is asked for with the partitionKey form; a lookup
            // of one cookie names it, and then partitions must match.
            if (filter.name === undefined) {
                if (filter.partitionKey === undefined) throw new Error('stub expects the partitionKey form');
                return structuredClone(inStore);
            }
            const site = (pk) => pk?.topLevelSite ?? '';
            return structuredClone(inStore.filter(c =>
                c.name === filter.name
                && (filter.path === undefined || c.path === filter.path)
                && (filter.domain === undefined || c.domain.replace(/^\./, '') === filter.domain || c.domain.endsWith('.' + filter.domain))
                && site(c.partitionKey) === site(filter.partitionKey)));
        },
        openStores: [DEFAULT_STORE],
        deletedStores: [],
        async getAllCookieStores() { return cookies.openStores.map(id => ({ id, tabIds: [] })); },
        async remove(d) {
            const host = new URL(d.url).hostname;
            let i = find(d.name, host, '/', d.storeId);
            if (i < 0) i = find(d.name, '.' + host, '/', d.storeId);
            if (i < 0) return null;   // already gone, as the browser reports it
            const [c] = jar.splice(i, 1);
            fire('explicit', true, c);
            return c;
        },
        async set(d) {
            const domain = d.domain ?? new URL(d.url).hostname;
            const i = find(d.name, domain, d.path, d.storeId);
            const c = { ...(i >= 0 ? jar[i] : mk(d.name, domain)), value: d.value, expirationDate: d.expirationDate, session: !d.expirationDate,
                        storeId: d.storeId ?? DEFAULT_STORE };
            if (i >= 0) {
                const old = jar[i];
                jar[i] = c;
                fire('overwrite', true, old);   // the displaced cookie, as in the browser
            } else {
                jar.push(c);
            }
            fire('explicit', false, c);
            return c;
        },
        siteSet(name, domain, seconds, storeId) {
            return cookies.set({
                url: 'https://' + domain.replace(/^\./, '') + '/', name, value: 'new',
                domain: domain.startsWith('.') ? domain : undefined, path: '/',
                expirationDate: seconds ? Date.now() / 1000 + seconds : undefined, storeId,
            });
        },
        jar,
    };

    // ---- everything else ----
    const alarms = {
        store: {},
        onAlarm: makeEvent(),
        async get(name) { return this.store[name]; },
        async create(name, opts) { this.store[name] = { name, ...opts }; },
    };
    const local = area('local');
    local.data.startedAt = 0;
    local.data.splashSeen = true;
    const browser = {
        i18n: { getMessage, getUILanguage: () => 'en-US' },
        storage: { local, session: area('session'), onChanged: storageOnChanged },
        cookies,
        alarms,
        idle: { onStateChanged: makeEvent() },
        runtime: {
            getManifest: () => structuredClone(manifest),
            getURL: (path) => 'moz-extension://stub/' + path,
            onStartup: makeEvent(), onInstalled: makeEvent(), onMessage: makeEvent(),
            sendMessage: (msg) => new Promise((resolve) => {
                const results = browser.runtime.onMessage.fire(msg, {}, resolve);
                if (!results.includes(true)) resolve(undefined);   // nobody answered
            }),
        },
        permissions: {
            onAdded: makeEvent(), granted: true,
            async contains() { return this.granted; },
            async request() { this.granted = true; return true; },
        },
        action: {
            onClicked: makeEvent(), badge: '',
            async setBadgeText({ text }) { this.badge = text; },
            async setBadgeBackgroundColor() {},
        },
        // `current` is the tab the page is in (none: it is the side panel),
        // `others` how many more tabs its window holds.
        tabs: {
            opened: [], removed: [], current: undefined, others: 1,
            async create({ url } = {}) { this.opened.push(url); return { id: this.opened.length }; },
            async getCurrent() { return this.current; },
            async query() { return Array.from({ length: (this.current ? 1 : 0) + this.others }, (_, id) => ({ id })); },
            async remove(id) { this.removed.push(id); },
        },
        sidebarAction: {
            toggled: 0, opened: 0,
            async toggle() { this.toggled++; },
            async open() { this.opened++; },
        },
        // A test of the panel inside the Firefox sidebar pushes `window` onto sidebarViews.
        extension: { sidebarViews: [], getViews({ type } = {}) { return type === 'sidebar' ? [...this.sidebarViews] : []; } },
    };
    globalThis.browser = browser;
})();
