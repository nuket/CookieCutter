// --------------------------------------------------------------------------
// CookieCutter — i18n helpers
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

const chrome = globalThis.browser ?? globalThis.chrome;

// Look up a message from _locales/<lang>/messages.json. `subs` is a single
// value or an array of values for the $PLACEHOLDER$s in the message. Falls
// back to the key itself so a missing string is visible rather than blank.
export function t(key, subs) {
    const list = subs === undefined ? [] : (Array.isArray(subs) ? subs : [subs]).map(String);
    const msg = chrome.i18n?.getMessage(key, list);
    return msg || key;
}

// "1 day" / "N days" — Chrome's i18n has no plural rules, so two messages.
export function dayCount(n) {
    return n === 1 ? t('dayOne') : t('dayOther', n);
}

export function hourCount(n) {
    return n === 1 ? t('hourOne') : t('hourOther', n);
}

// Fill static markup from data-i18n attributes:
//   data-i18n="key"             -> textContent
//   data-i18n-title="key"       -> title
//   data-i18n-placeholder="key" -> placeholder
//   data-i18n-alt="key"         -> alt
export function localizeDocument(root = document) {
    const lang = chrome.i18n?.getUILanguage?.() || 'en';
    document.documentElement.lang = lang;
    document.documentElement.dir  = /^(ar|he|fa|ur)(-|_|$)/i.test(lang) ? 'rtl' : 'ltr';
    for (const el of root.querySelectorAll('[data-i18n]'))             el.textContent = t(el.dataset.i18n);
    for (const el of root.querySelectorAll('[data-i18n-title]'))       el.title       = t(el.dataset.i18nTitle);
    for (const el of root.querySelectorAll('[data-i18n-placeholder]')) el.placeholder = t(el.dataset.i18nPlaceholder);
    for (const el of root.querySelectorAll('[data-i18n-alt]'))         el.alt         = t(el.dataset.i18nAlt);
}

// Replace {name} markers in a message with DOM nodes built by `parts[name]`.
// Used where a translated sentence wraps a link or an icon.
export function fillTemplate(el, message, parts) {
    const nodes = message.split(/(\{[a-z]+\})/).map((piece) => {
        const m = piece.match(/^\{([a-z]+)\}$/);
        return m && parts[m[1]] ? parts[m[1]]() : document.createTextNode(piece);
    });
    el.replaceChildren(...nodes);
}
