// @page blank
// What a user types into the Leave alone and Blocked fields, and how list
// entries match cookie domains.
(async () => {
    const { normalizeDomain, domainMatches, domainInList } = await import('./cookie-utils.js');
    const n = normalizeDomain;
    T.eq('URL with path and query', n(' https://Keep.Me/path?x=1 '), 'keep.me');
    T.eq('host with a port', n('example.com:8443'), 'example.com');
    T.eq('leading dot and wildcard patterns', [n('.example.com'), n('*.example.com'), n('*.*.example.com')], ['example.com', 'example.com', 'example.com']);
    T.eq('trailing dot', n('example.com.'), 'example.com');
    T.eq('user and password in a URL', n('http://user:pw@host.example/x'), 'host.example');
    T.eq('non-ASCII names become punycode, as cookie domains are', [n('bücher.de'), n('Пример.рф')], ['xn--bcher-kva.de', 'xn--e1afmkfd.xn--p1ai']);
    T.eq('IPv6 literal keeps its brackets', n('http://[::1]:8080/'), '[::1]');
    T.eq('input that is not a host is rejected', [n(''), n('   '), n('not a domain'), n('a b.com'), n(null)], ['', '', '', '', '']);

    T.eq('entry matches itself and subdomains, with or without the cookie dot',
        ['example.com', '.example.com', 'a.b.example.com', '.a.example.com'].map(d => domainMatches(d, 'example.com')), [true, true, true, true]);
    T.eq('but not a lookalike or a parent',
        ['notexample.com', 'example.com.evil.test', 'com', 'example.org'].map(d => domainMatches(d, 'example.com')), [false, false, false, false]);
    T.eq('a typed non-ASCII entry matches the punycode cookie domain', domainMatches('.shop.xn--bcher-kva.de', n('Bücher.de')), true);
    T.eq('list lookup', [domainInList('.x.keep.me', ['a.test', 'keep.me']), domainInList('.x.keep.me', []), domainInList('keep.me.x', ['keep.me'])], [true, false, false]);
    T.done();
})();
