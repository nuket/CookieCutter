# Tests

A headless regression suite that needs nothing beyond Python 3 and Firefox.

```
python3 test/run.py              # run everything
python3 test/run.py sweep race   # run a subset
python3 test/run.py --keep       # keep screenshots and logs
```

## How it works

`run.py` copies the extension's runtime files and the harness into a
scratch site, wraps every `*.test.js` in a page, serves it on localhost and
opens it in headless Firefox with a fresh profile per test. Firefox's
`--screenshot` mode exits once the page has loaded, and the page holds its
load on a pending image until the test calls `T.done()`, so each run lasts
exactly as long as the test. Checks are posted to the server as PASS/FAIL
lines and summarised; the exit status is non-zero if anything failed.

The snap build of Firefox cannot see `/tmp`, so on such systems the
scratch directory lives under `~/snap/firefox/common/`.

## Harness

- `harness/stub.js` fakes the `browser.*` API: an in-memory cookie jar that
  emits Chrome-style `onChanged` events (an overwrite carries the displaced
  cookie, then the explicit add carries the new one), storage areas that
  fire `onChanged`, alarms, idle, messaging, permissions, i18n from the
  English messages, and the Firefox sidebar action. As in the browser, one
  `getAll()` reads one cookie store. Test-only helpers: `cookies.jar`,
  `cookies.siteSet()`, `cookies.openStores`, `cookies.deletedStores`,
  `storage.local.data`, `alarms.store`, and `.listeners` / `.fire()` on
  every event.
- `harness/assert.js` provides `T.check`, `T.eq`, `T.near`, `T.note`,
  `T.done`, `T.tick`, `T.$`, `T.$$`. Uncaught errors and unhandled
  rejections are reported as failures.

## Writing a test

A test is a plain script. Two directives at the top choose the page:

```
// @page panel          the real side-panel.html with the stub in place of the browser
// @window 400x1000     viewport (default 520x2400)
```

Without `@page panel` the test gets a blank page, which is what the worker
tests use: they seed the stub, `import('./service-worker.js')`, then drive
it with cookie events, alarms and messages.

Every test must end with `T.done()`.

## What is covered

| Test | Covers |
|---|---|
| `panel` | rendering of every section, markup in cookie names shown as text, group collapse and expand, leave-alone from the list, the section and the field, ✕ deletion, hint link, expand and collapse all, two-step delete with a typed max age |
| `block` | block button, exclusivity with leave-alone in both directions and across parent domains, the Blocked section, long domain names ellipsized with buttons in view |
| `layout` | delete button flush with the unit labels, footer version from the manifest |
| `compact` | stat tiles as three significant digits with K/M suffix and exact tooltip |
| `perf` | chart painted once when empty, no redraws or rebuilds while idle, capped animation during activity, one rebuild per changed jar, nothing while hidden |
| `worker` | startup sweep, add/update/expired counting, capping on set without counting our own write, exemptions, Apply Now and Delete, Apply Now leaving session clocks alone, lock clearing, blocked purge and on-sight deletion |
| `sweep` | the safety net: unobserved cookies cut at startup, stale stamps cut rather than deleted, short cookies never extended, no drift across ticks, lowering and raising the limit, dropping an exemption, a refused write |
| `race` | the site changing or deleting a cookie around our own write of it: set and deleted at once, re-set as a session cookie, deleted or re-set between our re-read and our write, re-set right behind it, an event handled late after a pass already cut the cookie, a cookie removed mid-pass; an empty jar keeps the stamps |
| `burst` | counters and chart reach storage during sustained activity, at no more than twice a second |
| `unreadable` | stored state that cannot be read: nothing is cut, expired or counted on default settings, and a panel action gets an error |
| `containers` | Firefox container stores: cut and expired by the passes, cut on arrival, stamps kept, blocked purge, a deleted container, private windows left out |
| `domains` | what can be typed into the Leave alone and Blocked fields (URLs, ports, wildcards, non-ASCII names, junk) and how entries match cookie domains |
| `together` | worker and panel in one page: the list follows a cut made by a pass, a container's cookie is listed, one click rebuilds once, Apply Now through the real message path |
