# CookieCutter

![CookieCutter, a browser extension for Chrome, Firefox, and Edge: drop cookies faster, shrink your tracking footprint](dist/promo-readme-1400x560.png)

[![CookieCutter in the Chrome Web Store](https://img.shields.io/chrome-web-store/v/jpapjbbaaghioelfnmpdlpgiidjniooc?style=for-the-badge&logo=chromewebstore&logoColor=white&label=Chrome%20Web%20Store&color=8a5a2b)](https://chromewebstore.google.com/detail/cookiecutter/jpapjbbaaghioelfnmpdlpgiidjniooc)
[![CookieCutter on Firefox Add-ons](https://img.shields.io/amo/v/cookiecutter?style=for-the-badge&logo=firefoxbrowser&logoColor=white&label=Firefox%20Add-ons&color=8a5a2b)](https://addons.mozilla.org/en-US/firefox/addon/cookiecutter/)

As you browse the web, cookies attach to you from a million different
places, like barnacles on a passing whale.

This browser extension lets you force cookies to expire within days
rather than after months.

## UI

<p>
  <a href="dist/store-shot-1-overview.png"><img src="dist/store-shot-1-overview.png" width="49%" alt="Every cookie, cut to the age you choose: the panel at work, with its counters, events chart, and settings"></a>
  <a href="dist/store-shot-2-domains.png"><img src="dist/store-shot-2-domains.png" width="49%" alt="Leave a site alone, or block it for good: the By Domain list, where every domain has buttons to leave alone, block, and delete its cookies now"></a>
</p>
<p>
  <a href="dist/store-shot-3-first-run.png"><img src="dist/store-shot-3-first-run.png" width="49%" alt="Nothing changes until you press Start: the card a new installation shows, counting the cookies the settings would touch"></a>
  <a href="dist/store-shot-4-confirm.png"><img src="dist/store-shot-4-confirm.png" width="49%" alt="Asks before it cuts what you already have: lowering a limit shows how many cookies it would shorten, with Cancel and Apply"></a>
</p>

The side panel has three parts, from top to bottom.

![Five counters above a chart of the last minute of cookie events](ui-1-activity.png)

**Counters and chart.** The counters, from left to right:

- _Active_: the number of cookies in the browser right now.
- <img src="ui-key-added.png" width="12" height="12" alt="solid green box"> _Added_: new cookies.
- <img src="ui-key-updated.png" width="12" height="12" alt="outlined blue box"> _Updated_: cookies that a site set again.
- <img src="ui-key-removed.png" width="12" height="12" alt="hatched red box"> _Removed_: cookies that left the browser, whoever removed them.
- _Expired_: the removed ones whose time had run out.

All but _Active_ are running totals since the extension was installed.
Large numbers are shortened, so 3.48K is about 3,480.

The chart shows the last minute of cookie events, one bar per second, with
the newest on the right. Its bars use the colours and fills of the boxes
above.

![Settings: two limits with switches, a third switch, and fields for domains to leave alone or block](ui-2-settings.png)

**Settings.** From top to bottom:

- _Persistent cookie max age_: a switch, and how many days a cookie with an expiry date may last.
- _Session cookie max age_: a switch, and how many hours a session cookie may go without its site setting it again.
- _Clear session cookies on sleep, lock, or browser start_: a switch for exactly that.
- _Leave alone_: the domains these rules should skip.
- _Blocked_: the domains that may keep no cookies at all.

**Tutorial** goes through them one at a time, and clicking the _Settings_
heading folds the section away to leave the list more room.
[Settings](#settings) below describes each one.

![The cookie list, with Recently Modified open on one domain and its cookies](ui-3-cookies.png)

**Cookie list.** Every cookie in the browser, in sections that open and
close with a click. From top to bottom:

- **Expand All** and **Collapse All**: open or close every section at once.
- _Recently Modified_, open in the picture: the domains whose cookies changed last.
- A domain's row: how long ago its cookies last changed, how many it has, and a ✕ that deletes them.
- A cookie's row: its name, how long ago its site last set it, and how long it has left. `12d` is twelve days, and `session` is a cookie with no expiry date. Hover over that figure for the exact date.
- The sections further down: the same cookies, sorted by how soon they expire.
- _By Domain_: every site, with **∞**, **⊘**, and ✕ buttons to leave it alone, block it, or delete its cookies.

On a small screen, the whole panel scrolls as one page.

## First run

A new installation changes nothing until you click **Start**. Its panel
opens in a tab and shows how many cookies the default settings would
shorten and how many session cookies would go on the session timer, each
with a **change this** link to its setting. Until then the extension only
watches and counts, and its toolbar button carries a **!** badge. An
installation updated from an earlier version carries on without asking.

The **Tutorial** button, on that card and at the top of Settings, goes
through each setting and the _By Domain_ buttons one step at a time.

## Settings

**Persistent cookie max age** (default on, 14 days). Caps the expiry of
every cookie that has one.

- New cookies are capped as they arrive. A sweep once a minute catches the rest: cookies from before the extension was installed, or set while the browser was starting or the extension updating.
- The sweep never extends a cookie, so a lowered limit gives existing cookies at most that many days from now.
- Switched off, cookies keep the expiry their site gave them. Ones already shortened stay shortened.
- Lowering the limit, or switching it back on, shortens cookies you already have and cannot be undone, so the panel shows how many and waits for **Apply**. **Cancel** puts the old setting back. A change that touches no cookie is saved at once.

**Session cookie max age** (default on, 24 hours). Deletes a session
cookie once its site has not set it for this long.

- Session cookies are meant to die when the browser exits, but few people close their browser, and Chrome's "Continue where you left off" restores them even across a restart. In practice they live forever.
- The clock slides: a site that keeps refreshing its cookie keeps you logged in.
- The cookie is never rewritten. It stays a session cookie and still dies on browser exit.
- Switching this on, or lowering the hours, asks first whenever it would delete cookies on the spot.

**Clear session cookies on sleep, lock, or browser start** (default off).
Deletes session cookies when the screen locks, the machine wakes from
sleep, or the browser starts, as closing the browser was supposed to. Off
by default because on a laptop it logs you out of everything several times
a day.

**Leave alone.** Domains listed here, and their subdomains, are never aged
or cleared by the rules above.

- Add a domain by typing it, or with its **∞** button in the _By Domain_ list.
- Its ✕ button still deletes its cookies when you ask.
- Entries appear in a _Left Alone_ section at the bottom of the cookie list, with the number of cookies each covers. Click an entry's **∞** button to start ageing its cookies again.

**Blocked.** Domains listed here may not keep cookies: the ones they have
are deleted when you add them, and new ones the moment they appear.

- Add a domain by typing it, or with its **⊘** button in the _By Domain_ list.
- Entries appear in a _Blocked_ section at the bottom of the cookie list. Click an entry's **⊘** button to unblock it.
- A domain is either left alone or blocked: adding it to one list drops it from the other.
- A blocked site can still read a cookie in the instant before it is removed, so this is a cleanup rule, not a browser-level block.

You can see the `max-age` enforcement in the service worker console log.

![Service Worker Console Log](ui-console.png)

## Languages

The side panel and extension description follow the browser's UI
language and are available in 44 languages: English, Arabic, Bulgarian,
Catalan, Chinese (Simplified and Traditional), Croatian, Czech, Danish,
Dutch, Estonian, Filipino, Finnish, French, German, Greek, Hebrew,
Hindi, Hungarian, Indonesian, Italian, Japanese, Korean, Latvian,
Lithuanian, Malay, Norwegian, Persian, Polish, Portuguese (Brazil and
Portugal), Romanian, Russian, Serbian, Slovak, Slovenian, Spanish
(Spain and Latin America), Swedish, Thai, Turkish, Ukrainian, Urdu, and
Vietnamese. Arabic, Hebrew, Persian, and Urdu lay the panel out right-to-left.

Strings live in `_locales/<lang>/messages.json`; English
is the fallback.

The translations were machine-assisted, so corrections
from native speakers are very welcome.

## Installation

CookieCutter is published in the Chrome Web Store, for Chrome, Edge,
Brave, and other Chromium browsers, and on Firefox Add-ons
(addons.mozilla.org). Installing it from there keeps it up to date.

To run it from source instead, for development or to try a change before
it is released, load it from the repository folder as described below.
One manifest serves Chrome, Edge, and Firefox.

### Packaging

```
python3 package.py
```

builds the store uploads in `dist/`: one zip for the Chrome Web Store and
one for addons.mozilla.org, each with a manifest trimmed to that
browser's keys. It needs only Python 3 and runs on Windows, macOS, and
Linux; `./package.sh` and, in PowerShell, `.\package.ps1` call it with
whichever Python the machine has. Text files are packed with LF line
endings whatever the checkout has, so a Windows working copy packs the
same content as a Linux one.

`python3 promo/make-screenshots.py` redraws the screenshots from the
panel itself, filled with sample data: `ui.png`, the three pieces it is
cut into for this README (`ui-1-activity.png`, `ui-2-settings.png`, and
`ui-3-cookies.png`), the three boxes of the chart's key
(`ui-key-*.png`), and `promo/panel.png`. It needs Pillow for the cutting.

The store promo tiles come from two more scripts:

- `python3 promo/capture-panels.py` photographs the packaged extension
  at work in Firefox, Edge, and Brave (`promo/panel-<browser>.png`). Each
  browser runs headless with a throwaway profile, visits a random
  handful of well-known websites, and is photographed once those cookie
  events have reached the middle of the chart.
- `python3 promo/make-promo.py` draws the tiles into `dist/`: the small
  tile, one marquee for each panel picture, and the picture at the top of
  this README. It needs Pillow, and uses Segoe UI on Windows and Noto Sans
  elsewhere.

### Chrome / Edge, from source

1. Clone or download this repository.
2. Navigate to `chrome://extensions`.
3. Enable **Developer mode** (toggle in the top-right corner).
4. Click **Load unpacked** and select the repository folder.
5. The first load opens the panel in a tab: click **Start** there when
   you are ready (see [First run](#first-run)). From then on, click the
   CookieCutter icon in the toolbar to open the side panel.

To update after pulling new changes, click the **Reload** button on the
extension card in `chrome://extensions`. Chrome may show warnings about
the Firefox-only manifest keys; they are harmless.

### Firefox (140 or newer), from source

1. Navigate to `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…** and select `manifest.json` in the
   repository folder.
3. The first load opens the panel in a tab. Later, click the CookieCutter
   icon in the toolbar to toggle the sidebar.
4. Firefox does not always grant access to cookies at install. If the
   panel shows a **Grant access** button, click it and accept the prompt.
   Then click **Start** (see [First run](#first-run)). Nothing is aged
   until then.

Temporary add-ons are removed when Firefox exits; load it again next
session, or click **Reload** on the add-on's card after pulling changes.

Two Firefox differences: it has no screen-lock signal, so the
clear-on-sleep setting fires only on wake from sleep and on browser
start, and the sidebar is opened with the toolbar button or the View →
Sidebar menu rather than a side panel.

Cookies in Firefox container tabs are covered by every rule and listed
with the rest. Cookies in private windows are cut when they are set, if
the extension is allowed to run there, but are never listed or recorded.

## Tests

```
python3 test/run.py
```

A headless regression suite that needs only Python 3 and Firefox (on
Windows: `python test/run.py`). It
loads the real side panel and service worker against a stubbed browser
API, drives them with cookie events, alarms, and clicks, and checks the
results. See [test/README.md](test/README.md) for how it works and what
it covers.

```
python3 test/real_firefox.py
```

A slower second check that installs the extension in a real headless
Firefox and has a real page set cookies, for what a stub cannot show.

## License

CookieCutter is released under the MIT License; see [LICENSE](LICENSE).

This extension is vibe coded so feel free to take and modify it yourself
using whatever agent you want. In this case, the bulk of the code here
was written by Claude Sonnet 4.6, with later work by Claude Fable 5.1,
Fable 5.2, and Opus 5.6.
