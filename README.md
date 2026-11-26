# CookieCutter

As you browse the web, cookies attach to you from a million different
places, like barnacles on a passing whale.

This is a Chrome extension to accelerate cookie aging and expiration,
removing them sooner.

It's harder to track you when your cookies are dropped faster.

It also visualizes cookie add / update / remove events while you're
browsing, though this is secondary to the main function.

Instead of letting cookies control how long they survive on your system,
_you set a maximum age limit_, and all incoming cookies will be _forced to abide by this limit_.

Instead of allowing cookies to expire after 3 months, you can
_force them_ to expire after 2 weeks or less.

![Extension UI](ui.png)

You can see the `max-age` enforcement in the service worker console log.

![Service Worker Console Log](ui-console.png)

## Installation

CookieCutter is not published to the Chrome Web Store, so it must be loaded as an unpacked extension:

1. Clone or download this repository.
2. Open Chrome or Edge and navigate to `chrome://extensions`.
3. Enable **Developer mode** (toggle in the top-right corner).
4. Click **Load unpacked** and select the repository folder.
5. Click the CookieCutter icon in the toolbar to open the side panel.

To update after pulling new changes, click the **Reload** button on the extension card in `chrome://extensions`.

## License

This extension is vibe coded so feel free to take and modify it yourself
using whatever agent you want. In this case, the bulk of the code here
was written by Claude Sonnet 4.6.
