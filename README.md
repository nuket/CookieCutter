# CookieCutter

![CookieCutter, a browser extension for Chrome, Firefox, and Edge: drop cookies faster, shrink your tracking footprint](dist/promo-readme-1400x560.png)

[![CookieCutter in the Chrome Web Store](https://img.shields.io/chrome-web-store/v/jpapjbbaaghioelfnmpdlpgiidjniooc?style=for-the-badge&logo=chromewebstore&logoColor=white&label=Chrome%20Web%20Store&color=8a5a2b)](https://chromewebstore.google.com/detail/cookiecutter/jpapjbbaaghioelfnmpdlpgiidjniooc)
[![CookieCutter on Firefox Add-ons](https://img.shields.io/amo/v/cookiecutter?style=for-the-badge&logo=firefoxbrowser&logoColor=white&label=Firefox%20Add-ons&color=8a5a2b)](https://addons.mozilla.org/en-US/firefox/addon/cookiecutter/)

As you browse the web, cookies attach to you from a million different
places, like barnacles on a passing whale.

This is a browser extension for Chrome, Edge, Brave, and Firefox that
accelerates cookie aging and expiration, removing them sooner.

It's harder to track you when your cookies are dropped faster.

It also visualizes cookie add / update / remove events while you're
browsing, though this is secondary to the main function.

Instead of letting cookies control how long they survive on your system,
_you set a maximum age limit_, and all incoming cookies will be _forced to abide by this limit_.

Instead of allowing cookies to expire after 3 months, you can
_force them_ to expire after 2 weeks or less.

![Extension UI](ui.png)

The chart shows the last minute of cookie events, one bar per second.
Bars differ by fill as well as by colour, so they can be read without
telling red from green: added is solid, updated outlined, removed
hatched. The swatches beside the Added, Updated, and Removed counters are
the key.

On a small screen, where the settings would leave the cookie list only a
few rows, the whole panel scrolls as one page instead.

## First run

A new installation changes nothing by itself. It opens its panel in a tab
and shows how many of the cookies already in the browser the default
settings would shorten, and how many session cookies would go on the
session timer. Each of those lines has a **change this** link that points
at the setting behind it. Adjust the settings or mark sites to leave
alone first if you like, then click **Start**. Until then the extension only watches and
counts, and its toolbar button carries a **!** badge. An installation
updated from an earlier version was already at work and carries on
without asking.

The **Tutorial** button, on that card and at the top of Settings, goes
through each setting and the buttons in the _By Domain_ list one step at
a time.

## Settings

**Persistent cookie max age** (default on, 14 days) caps the expiry of every
cookie that carries one. Its switch turns the cap off altogether:
persistent cookies then keep whatever expiry their site gave them, and
ones already shortened stay as they are. New cookies are capped as they arrive, and a
sweep once a minute cuts anything that slipped past: cookies that were
already there when the extension was installed, cookies set while the
browser was starting or the extension was being updated, and cookies that
outlive a limit you just lowered. The sweep counts from the moment it
noticed the cookie and never extends one, so lowering the limit gives
your existing cookies at most the new number of days from now.

Lowering the limit, or switching it back on, shortens cookies you already
have, which cannot be undone, so the panel first shows how many it would
shorten and waits for **Apply**; **Cancel** puts the old setting back. A
change that touches no cookie, such as raising the limit or switching it
off, is saved at once.

**Session cookie max age** (default on, 24 hours). Session cookies have no
expiry and are supposed to die when the browser exits, but most people
never close their browser, suspend and resume leaves them untouched, and
Chrome's "Continue where you left off" restores them even across a real
restart. So in practice they live forever. CookieCutter records when each
cookie was last set and deletes session cookies that have gone unset for
longer than this limit. The cookie itself is never
rewritten: it stays a true session cookie and still dies on browser exit.
The clock slides, so a site that keeps refreshing its cookie keeps you
logged in. Switching this on, or lowering the hours, asks first in the
same way whenever it would delete session cookies on the spot.

**Clear session cookies on sleep, lock, or browser start** (default off).
Mimics what closing the browser was supposed to do. Session cookies are
deleted when the screen locks, when the machine wakes from sleep (detected
as a gap in the extension's minute timer), and when the browser starts.
Off by default because it logs you out of everything several times a day
on a laptop.

**Leave alone.** Domains listed here are never aged or cleared by any of
the automatic rules above.
Add a domain by typing it, or click the **∞** button on a domain in the
_By Domain_ list. A listed domain covers all its subdomains. The ✕ button
on a domain group still deletes its cookies when you ask. The list itself
appears as a _Left Alone_ section at the bottom of the cookie list, with
the number of cookies each entry covers; click an entry's **∞** button to
start ageing its cookies again.

**Blocked.** Domains listed here may not keep cookies at all: everything
they have is deleted when you add them, and any cookie they set later is
deleted the moment it appears. Add a domain by typing it, or click the
**⊘** button on a domain in the _By Domain_ list. The list appears as a
_Blocked_ section at the bottom of the cookie list; click an entry's
**⊘** button to unblock it. A domain is either left alone or blocked,
never both; adding it to one list drops it from the other. Note that a blocked site can still read a cookie in the instant
before the extension removes it, so this is a cleanup rule rather than a
browser-level block.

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

`python3 promo/make-screenshots.py` redraws the screenshots (`ui.png`
and `promo/panel.png`) from the panel itself, filled with sample data.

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
