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

Firefox is taken from the `PATH`, or from where its installer puts it on
Windows and macOS; `--firefox` or the `FIREFOX` variable names another.
The scratch directory is in the system's temporary directory. The snap
build of Firefox cannot see `/tmp`, so on such systems it lives under
`~/snap/firefox/common/`.

## Harness

- `harness/stub.js` fakes the `browser.*` API: an in-memory cookie jar that
  emits Chrome-style `onChanged` events (an overwrite carries the displaced
  cookie, then the explicit add carries the new one), storage areas that
  fire `onChanged`, alarms, idle, messaging, permissions, i18n from the
  English messages, tabs, the toolbar badge and the Firefox sidebar action.
  The page counts as the side panel unless a test sets `tabs.current`,
  the tab it is in; `tabs.others` is how many more tabs that window has.
  As in the browser, one `getAll()` reads one cookie store. Storage starts
  with `startedAt: 0`, an installation already at work; a test of a new
  installation deletes that key before loading the worker. Test-only
  helpers: `cookies.jar`, `cookies.siteSet()`, `cookies.openStores`,
  `cookies.deletedStores`, `storage.local.data`, `alarms.store`,
  `tabs.opened`, `tabs.removed`, `sidebarAction.opened`, `action.badge`, `extension.sidebarViews` (the windows
  that count as the Firefox sidebar), and `.listeners` / `.fire()` on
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
| `panel` | rendering of every section, markup in cookie names shown as text, group collapse and expand, leave-alone from the list, the section and the field, ✕ deletion, hint link, expand and collapse all, what Settings holds, a tooltip across the whole of each Settings row |
| `block` | block button, exclusivity with leave-alone in both directions and across parent domains, the Blocked section, long domain names ellipsized with buttons in view |
| `layout` | the days and hours boxes lined up with each unit word beside its box, the two limits' switches lined up and named, the header as one slim line, the chart's key (a swatch on each of the three counters it draws, filled solid, outlined and hatched), unit labels and Add buttons ending on one line, footer version from the manifest |
| `compact` | stat tiles as three significant digits with K/M suffix and exact tooltip |
| `perf` | chart painted once when empty, no redraws or rebuilds while idle, capped animation during activity, one rebuild per changed jar, nothing while hidden |
| `worker` | startup sweep, add/update/expired counting, capping on set without counting our own write, exemptions, a lowered limit cutting without restarting session clocks, the max age switched off (nothing cut on set or by the sweep) and back on, lock clearing, blocked purge and on-sight deletion |
| `gate` | a new installation: nothing cut, blocked or expired at startup, on a set, on a tick or on screen lock, yet everything counted; the badge and the tab at install; starting applies the rules at once, with session clocks running from the start |
| `waiting` | a waiting installation is still waiting after a worker restart, whatever it has recorded |
| `confirm` | the first-run card: hidden until access is granted, its counts following settings and domain lists, the "change this" links outlining their Settings rows, Start; then the confirmation of a limit: held back with a count, Cancel, Apply, two changes at once, changes that touch nothing saved at once, the max age switched off at once and back on only after asking |
| `tour` | the tutorial: opening from Settings, every step's title, text and outlined controls in view, the list steps opening By Domain, Back, Done, Escape, everything restored afterwards |
| `tab` | the panel as a wide, short tab: a centred column that scrolls rather than cutting off its end |
| `short` | a panel on a small screen: with Settings open the list is laid out in full and the panel scrolls as one page, section headers pinning to the top of it; with Settings folded the list scrolls inside the panel again; the tutorial keeps the fixed layout |
| `sidebar` | inside the Firefox sidebar the panel leaves out its own header |
| `splash` | a new installation's panel opens with the splash over all of it, as a modal dialog with the keyboard on Continue; Continue and Escape close it and record that it was seen; a second open panel follows; an installation at work never shows it |
| `handoff` | the splash in the tab a new installation opens: Continue asks for the side panel (Firefox's sidebar, Chrome's side panel) within the click and then closes the tab, replacing a window's only tab first; Escape, or a browser that refuses, leaves the tab as the panel |
| `sweep` | the safety net: an installation from an earlier version carrying on unasked, unobserved cookies cut at startup, stale stamps cut rather than deleted, short cookies never extended, no drift across ticks, lowering and raising the limit, dropping an exemption, a refused write tried again |
| `race` | the site changing or deleting a cookie around our own write of it: set and deleted at once, re-set as a session cookie, deleted or re-set between our re-read and our write, re-set right behind it, an event handled late after a pass already cut the cookie, a cookie removed mid-pass; an empty jar keeps the stamps |
| `burst` | counters and chart reach storage during sustained activity, at no more than twice a second |
| `unreadable` | stored state that cannot be read: nothing is cut, expired or counted on default settings, and it is not taken for a new installation |
| `containers` | Firefox container stores: cut and expired by the passes, cut on arrival, stamps kept, blocked purge, a deleted container, private windows left out |
| `domains` | what can be typed into the Leave alone and Blocked fields (URLs, ports, wildcards, non-ASCII names, junk) and how entries match cookie domains |
| `together` | worker and panel in one page: a lowered limit held until confirmed, then cut by the worker with the list following; Cancel changing nothing; a domain left alone kept out of the count and the cut; a container's cookie listed; one click rebuilding once |

## Against a real Firefox

```
python3 test/real_firefox.py
```

The suite above runs the extension's own code against a stub, so it cannot
show how the browser itself behaves: in what order cookie events arrive,
what a write does to a cookie the site has just changed, whether a new
installation really opens its tab. `real_firefox.py` installs the
extension as a temporary add-on in a headless Firefox with a fresh
profile, serves a page that sets cookies the way a site does, and drives
both over Marionette, Firefox's built-in remote protocol. It needs
nothing beyond Python 3 and Firefox.

It checks that a new installation changes no cookie until Start is
clicked, the splash and Continue moving the panel from its tab into the
sidebar, the first-run counts, Start, the set-then-delete and re-set
races, a lowered limit waiting for Apply, and a container tab. It takes
about a minute and waits fixed times for the browser to act, so it is
kept out of `run.py`: run it before a release, or after touching the
service worker.
