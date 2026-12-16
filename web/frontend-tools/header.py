#!/usr/bin/env python3
"""Single source of truth for the SceneLink site header.

Renders one header (logo, four primary destinations, a More menu, search,
Concierge, notifications and the account menu) plus the mobile drawer into every
page, and exports the same markup to src/services/site-chrome.json for the
server-rendered venue pages. Run via finalize.py (idempotent). Only links to
routes that exist (see _redirects). Behaviour lives in js/sl-header.js and the
look in css/sl-header.css."""
from pathlib import Path
import json, re

START, END = '<!-- sl-header:start -->', '<!-- sl-header:end -->'

# (label, href, extra paths that also mark the item current)
PRIMARY = [
    ('Explore', '/explore', ['/explore.html', '/venues/*']),
    ('Map', '/map', ['/map.html']),
    ('Tonight', '/tonight', ['/tonight.html']),
    ('Social', '/social-feed', ['/social-feed.html', '/messages', '/messages.html']),
]
MORE = [
    ('Discover', '/discover', 'Curated picks and what\u2019s trending', 'spark'),
    ('Nightlife', '/nightlife', 'Bars, lounges and late nights', 'moon'),
    ('Events', '/events', 'What\u2019s on around Boston', 'calendar'),
    ('Neighborhoods', '/neighborhoods', 'Explore Boston by area', 'pin'),
    ('Plan with friends', '/plan-with-friends', 'Build a night out together', 'users'),
    ('My Lists', '/my-lists', 'Places you\u2019ve saved', 'bookmark'),
]
MORE_FOOT = [('About', '/about'), ('Contact', '/contact'), ('For Business', '/business')]
ACCOUNT = [
    ('Profile', '/profile', 'user'),
    ('Messages', '/messages', 'send'),
    ('My Lists', '/my-lists', 'bookmark'),
    ('My Plans', '/plan-with-friends', 'users'),
    ('Settings', '/profile#settings', 'gear'),
]
ALL_ROUTES = ['/'] + [h for _, h, _ in PRIMARY] + [h for _, h, _, _ in MORE] + [h for _, h in MORE_FOOT] + ['/profile', '/messages', '/admin', '/login', '/signup']

ICONS = {
 'search': '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
 'sparkle': '<path d="M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9L12 17.5l-1.9-5.1-5.1-1.9 5.1-1.9z"/><path d="M18.5 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/>',
 'bell': '<path d="M6 16.5V11a6 6 0 1 1 12 0v5.5l1.5 1.5h-15z"/><path d="M10 20.5a2.2 2.2 0 0 0 4 0"/>',
 'menu': '<path d="M4 7h16M4 12h16M4 17h10"/>',
 'close': '<path d="m6 6 12 12M18 6 6 18"/>',
 'chev': '<path d="m6 9.5 6 6 6-6"/>',
 'spark': '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6.3 6.3l2.5 2.5M15.2 15.2l2.5 2.5M6.3 17.7l2.5-2.5M15.2 8.8l2.5-2.5"/>',
 'moon': '<path d="M19.5 14.5A7.5 7.5 0 0 1 9.5 4.5a7.5 7.5 0 1 0 10 10z"/>',
 'calendar': '<rect x="4" y="5.5" width="16" height="14.5" rx="2.5"/><path d="M8 3.5v4M16 3.5v4M4 10h16"/>',
 'pin': '<path d="M12 21s6.5-5.8 6.5-11a6.5 6.5 0 1 0-13 0c0 5.2 6.5 11 6.5 11z"/><circle cx="12" cy="10" r="2.3"/>',
 'users': '<circle cx="9" cy="8.5" r="3.3"/><path d="M3.5 19.5c.6-3.2 2.8-5 5.5-5s4.85 1.8 5.5 5"/><path d="M15.5 5.6a3.2 3.2 0 0 1 0 6M17.5 14.8c1.6.6 2.7 2.2 3 4.7"/>',
 'bookmark': '<path d="M7 4h10a1 1 0 0 1 1 1v15l-6-4-6 4V5a1 1 0 0 1 1-1z"/>',
 'user': '<circle cx="12" cy="8.5" r="3.8"/><path d="M4.5 20c.9-3.8 3.9-6 7.5-6s6.6 2.2 7.5 6"/>',
 'send': '<path d="M21 3 10.5 13.5M21 3l-6.5 18-4-7.5L3 9.5z"/>',
 'gear': '<circle cx="12" cy="12" r="3"/><path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7"/>',
 'shield': '<path d="M12 3 5 6v5.5c0 4.4 3 8 7 9.5 4-1.5 7-5.1 7-9.5V6z"/><path d="m9 12 2 2 4-4"/>',
 'logout': '<path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4M10 16l-4-4 4-4M6 12h10"/>',
 'home': '<path d="M4 11 12 4l8 7v8.5a.5.5 0 0 1-.5.5H15v-6H9v6H4.5a.5.5 0 0 1-.5-.5z"/>',
 'compass': '<circle cx="12" cy="12" r="8.5"/><path d="m15.5 8.5-2 5-5 2 2-5z"/>',
 'map': '<path d="M9 4.5 3.5 6.5v13l5.5-2 6 2 5.5-2v-13l-5.5 2z"/><path d="M9 4.5v13M15 6.5v13"/>',
 'flame': '<path d="M12 21c3.6 0 6-2.5 6-6 0-4-3-6-4-9.5-1.5 2-2 3.5-2 5-1-.7-1.8-1.8-2-3C8 9.5 6 12 6 15c0 3.5 2.4 6 6 6z"/>',
 'chat': '<path d="M4 5.5h16v10.5H9l-5 4z"/>',
 'briefcase': '<rect x="3.5" y="7" width="17" height="12.5" rx="2"/><path d="M9 7V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V7"/>',
 'info': '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5.5M12 7.6v.1"/>',
}
PRIMARY_ICONS = {'/explore': 'compass', '/map': 'map', '/tonight': 'flame', '/social-feed': 'chat'}

def icon(name, cls='slh-ico'):
    return ('<svg class="%s" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" '
            'stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">%s</svg>') % (cls, ICONS[name])

def norm(path):
    path = (path or '/').split('?')[0].split('#')[0]
    path = re.sub(r'/index\.html$', '/', path)
    path = re.sub(r'\.html$', '', path)
    if len(path) > 1: path = path.rstrip('/')
    return path or '/'

def matches(current, href, extra=()):
    current = norm(current)
    for p in [href] + list(extra):
        p = norm(p) if not p.endswith('/*') else p
        if p.endswith('/*'):
            if current.startswith(p[:-1]): return True
        elif current == p:
            return True
    return False

def cur(on):
    return ' aria-current="page"' if on else ''

def render(current=None):
    """The header + drawer markup. current: the page path ('/explore'), or None for runtime-only."""
    links = []
    for label, href, extra in PRIMARY:
        on = current is not None and matches(current, href, extra)
        links.append('<li><a class="slh-link%s" href="%s" data-slh-nav="%s"%s>%s</a></li>' % (' is-active' if on else '', href, href, cur(on), label))
    more_on = current is not None and any(matches(current, h) for _, h, _, _ in MORE)
    more_items = ''.join(
        '<a class="slh-tile%s" href="%s" role="menuitem" data-slh-nav="%s"%s><span class="slh-tile-ico">%s</span>'
        '<span class="slh-tile-copy"><span class="slh-tile-title">%s</span><span class="slh-tile-sub">%s</span></span></a>'
        % (' is-active' if current is not None and matches(current, h) else '', h, h, cur(current is not None and matches(current, h)), icon(ic), t, sub)
        for t, h, sub, ic in MORE)
    more_foot = ''.join('<a href="%s" role="menuitem" data-slh-nav="%s">%s</a>' % (h, h, t) for t, h in MORE_FOOT)
    account_items = ''.join(
        '<a class="slh-menu-item" href="%s" role="menuitem"%s>%s<span>%s</span>%s</a>' % (
            h, ' data-sl-messages-link' if h == '/messages' else '', icon(ic), t,
            '<span class="slh-count" data-sl-unread-badge hidden>0</span>' if h == '/messages' else '')
        for t, h, ic in ACCOUNT)
    header = (
      '<header class="slh" id="slHeader" data-sl-header data-slh-auth="out" role="banner">'
      '<a class="slh-skip" href="#slMain" data-slh-skip>Skip to content</a>'
      '<div class="slh-bar">'
      '<a class="slh-logo" href="/" aria-label="SceneLink home">'
      '<img class="slh-wordmark" src="/images/brand/scenelink-wordmark.svg" width="150" height="24" alt="SceneLink" decoding="async" fetchpriority="high">'
      '<span class="slh-tagline" aria-hidden="true">Eat. Drink. Discover.</span></a>'
      '<nav class="slh-nav" aria-label="Primary"><ul class="slh-links">' + ''.join(links) +
      '<li class="slh-more"><button type="button" class="slh-link slh-more-btn%s" id="slhMoreBtn" aria-haspopup="true" aria-expanded="false" aria-controls="slhMoreMenu">More%s</button>' % (' is-active' if more_on else '', icon('chev')) +
      '<div class="slh-pop slh-more-menu" id="slhMoreMenu" role="menu" aria-labelledby="slhMoreBtn" hidden>'
      '<div class="slh-tiles">' + more_items + '</div><div class="slh-pop-foot">' + more_foot + '</div></div></li>'
      '</ul></nav>'
      '<div class="slh-tools" data-slh-tools></div>'
      '<div class="slh-actions">'
      '<div class="slh-search" data-sl-universal-search-host data-slh-search>'
      '<a class="slh-search-fallback" href="/explore" data-slh-search-fallback>' + icon('search') + '<span>Search venues, neighborhoods\u2026</span></a>'
      '<button type="button" class="slh-search-cancel" data-slh-search-cancel>Cancel</button></div>'
      '<button type="button" class="slh-icon slh-search-btn" data-slh-search-open aria-label="Search" aria-expanded="false">' + icon('search') + '</button>'
      '<button type="button" class="slh-ai" data-sl-concierge="Plan my night in Boston" data-ai-concierge-nav="1" data-slh-concierge aria-haspopup="dialog" aria-label="Ask SceneLink Concierge">' + icon('sparkle', 'slh-ico slh-ai-ico') + '<span class="slh-ai-label">Concierge</span></button>'
      '<button type="button" class="slh-icon slh-bell" data-slh-bell aria-label="Notifications" hidden>' + icon('bell') + '<span class="slh-badge" data-slh-bell-badge hidden></span></button>'
      '<a class="slh-signin" href="/login" data-sl-auth-action="login" data-slh-signin>Sign in</a>'
      '<div class="slh-account" data-slh-account hidden>'
      '<button type="button" class="slh-avatar-btn" id="slhAccountBtn" aria-haspopup="true" aria-expanded="false" aria-controls="slhAccountMenu" aria-label="Your account">'
      '<span class="slh-avatar" data-slh-avatar aria-hidden="true"></span><span class="slh-dot" data-sl-unread-trigger hidden></span><span class="slh-admin-badge" data-slh-admin hidden>Admin</span></button>'
      '<div class="slh-pop slh-account-menu" id="slhAccountMenu" role="menu" aria-labelledby="slhAccountBtn" hidden>'
      '<a class="slh-me" href="/profile" role="menuitem"><span class="slh-avatar slh-avatar--lg" data-slh-avatar aria-hidden="true"></span>'
      '<span class="slh-me-copy"><span class="slh-me-name" data-slh-name>Your account</span><span class="slh-me-sub" data-slh-handle>View profile</span></span></a>'
      '<div class="slh-menu-group">' + account_items + '</div>'
      '<div class="slh-menu-group" data-slh-admin hidden><a class="slh-menu-item" href="/admin" role="menuitem" data-sl-admin-link>' + icon('shield') + '<span>Admin portal</span></a></div>'
      '<div class="slh-menu-group"><button type="button" class="slh-menu-item" role="menuitem" data-slh-logout>' + icon('logout') + '<span>Log out</span></button></div>'
      '</div></div>'
      '<button type="button" class="slh-icon slh-menu-btn" data-slh-menu aria-label="Open menu" aria-expanded="false" aria-controls="slhDrawer">' + icon('menu') + '</button>'
      '</div></div></header>'
    )
    boot = '<script src="/js/sl-header-boot.js"></script>'
    def drawer_link(t, h, ic, extra=()):
        on = current is not None and matches(current, h, extra)
        return '<a class="slh-dlink%s" href="%s" data-slh-nav="%s"%s>%s<span>%s</span></a>' % (' is-active' if on else '', h, h, cur(on), icon(ic), t)
    go = drawer_link('Home', '/', 'home') + ''.join(drawer_link(t, h, PRIMARY_ICONS[h], ex) for t, h, ex in PRIMARY)
    more = ''.join(drawer_link(t, h, ic) for t, h, _, ic in MORE)
    acct = ''.join(
        '<a class="slh-dlink" href="%s"%s>%s<span>%s</span>%s</a>' % (h, ' data-sl-messages-link' if h == '/messages' else '', icon(ic), t,
            '<span class="slh-count" data-slh-msg-count hidden>0</span>' if h == '/messages' else '')
        for t, h, ic in ACCOUNT if h not in ('/my-lists', '/plan-with-friends', '/profile'))
    drawer = (
      '<div class="slh-scrim" data-slh-scrim hidden></div>'
      '<div class="slh-drawer" id="slhDrawer" role="dialog" aria-modal="true" aria-label="SceneLink menu" hidden>'
      '<div class="slh-drawer-head"><a class="slh-logo" href="/" aria-label="SceneLink home"><img class="slh-wordmark" src="/images/brand/scenelink-wordmark.svg" width="150" height="24" alt="SceneLink" decoding="async"></a>'
      '<button type="button" class="slh-icon" data-slh-close aria-label="Close menu">' + icon('close') + '</button></div>'
      '<div class="slh-drawer-body">'
      '<div class="slh-dcard" data-slh-guest><p class="slh-dcard-title">Your Boston night, planned.</p><p class="slh-dcard-sub">Save spots, plan with friends and see where people are going.</p>'
      '<div class="slh-dcard-row"><a class="slh-signin slh-signin--block" href="/login" data-sl-auth-action="login">Sign in</a><a class="slh-ghost" href="/signup" data-sl-auth-action="signup">Join</a></div></div>'
      '<a class="slh-dcard slh-dme" href="/profile" data-slh-member hidden><span class="slh-avatar slh-avatar--lg" data-slh-avatar aria-hidden="true"></span>'
      '<span class="slh-me-copy"><span class="slh-me-name" data-slh-name>Your account</span><span class="slh-me-sub" data-slh-handle>View profile</span></span><span class="slh-admin-badge" data-slh-admin hidden>Admin</span></a>'
      '<button type="button" class="slh-ai slh-ai--block" data-sl-concierge="Plan my night in Boston" data-ai-concierge-nav="1" data-slh-concierge aria-haspopup="dialog">' + icon('sparkle', 'slh-ico slh-ai-ico') + '<span class="slh-ai-label">Ask Concierge</span></button>'
      '<nav class="slh-dnav" aria-label="Menu"><p class="slh-dhead">Go</p>' + go +
      '<p class="slh-dhead">More to explore</p>' + more +
      '<div data-slh-member hidden><p class="slh-dhead">You</p>' + acct +
      '<a class="slh-dlink" href="/admin" data-slh-admin data-sl-admin-link hidden>' + icon('shield') + '<span>Admin portal</span></a>'
      '<button type="button" class="slh-dlink" data-slh-logout>' + icon('logout') + '<span>Log out</span></button></div></nav>'
      '<p class="slh-dfoot">' + ''.join('<a href="%s">%s</a>' % (h, t) for t, h in MORE_FOOT) + '<a href="/privacy">Privacy</a><a href="/terms">Terms</a></p>'
      '</div></div>'
    )
    return START + header + boot + drawer + END

# Each page's legacy header and what it is replaced by. Pages not listed get none.
LEGACY = [
    re.compile(r'<!-- Universal Header -->\s*', re.S),
    re.compile(r'<header class="sl-phase8-nav"[^>]*>.*?</header>', re.S),
    re.compile(r'<header class="header-enhanced"[^>]*>.*?</header>', re.S),
    re.compile(r'<header class="slm-header"[^>]*>.*?</header>', re.S),
]
EXPLORE = re.compile(r'(?:<!-- ═══ HEADER BAR \(Unified Nav\) ═══ -->\s*)?<div class="sl-explore-header sl-unified-nav">(.*?)</div>\s*<script>\s*// Mark header as upgraded.*?</script>', re.S)
TOGGLE = re.compile(r'<div class="sl-view-toggle">.*?</div>', re.S)
PLAIN = re.compile(r'(<body[^>]*>\s*)<header>.*?</header>', re.S)
AFTER_BODY = re.compile(r'(<body[^>]*>)', re.S)
# Pages with no header of their own that should carry the shared one.
INSERT = {'404.html', 'reset-password.html', 'verify-email.html', 'business-reset-password.html', 'admin.html'}
SKIP = {'offline.html', 'newsletter-email.html'}

def page_path(rel):
    rel = rel.replace('\\', '/')
    if rel == 'index.html': return '/'
    return '/' + re.sub(r'\.html$', '', rel)

def head_assets(s, tag):
    css = '<link rel="stylesheet" href="/css/sl-header.css?v=%s" data-slh-css>' % tag
    js = '<script src="/js/sl-header.js?v=%s" defer data-slh-js></script>' % tag
    s = re.sub(r'\s*<link rel="stylesheet" href="/css/sl-header\.css[^"]*" data-slh-css>', '', s)
    s = re.sub(r'\s*<script src="/js/sl-header\.js[^"]*" defer data-slh-js></script>', '', s)
    # Just before the final shared theme (sl-design-system.css stays last in <head>);
    # the header's ID-scoped rules win over the theme's element rules anyway.
    m = re.search(r'[ \t]*<link rel="stylesheet" href="/?css/sl-design-system\.css[^"]*">', s)
    if m:
        s = s[:m.start()] + '  ' + css + '\n' + s[m.start():]
    else:
        s = s.replace('</head>', css + '\n</head>', 1)
    s = s.replace('</head>', js + '\n</head>', 1)
    return s

VIEW_TOGGLE = {
 'explore.html': '<div class="sl-view-toggle">\n            <button class="sl-view-btn active" data-view="map" aria-label="Map"><i class="fas fa-map" aria-hidden="true"></i> Map</button>\n            <button class="sl-view-btn" data-view="list" aria-label="List"><i class="fas fa-list" aria-hidden="true"></i> List</button>\n        </div>',
 'nightlife.html': '<div class="sl-view-toggle">\n            <button class="sl-view-btn active" data-view="map" aria-label="Map"><i class="fas fa-map" aria-hidden="true"></i> Map</button>\n            <button class="sl-view-btn" data-view="list" aria-label="List"><i class="fas fa-list" aria-hidden="true"></i> List</button>\n        </div>',
}

def apply_page(p, root, tag):
    rel = str(p.relative_to(root))
    s = p.read_text()
    if START in s:
        # Keep page tools (the Explore/Nightlife Map-List switch) across re-renders.
        kept = re.search(r'<div class="slh-tools" data-slh-tools>(.*?)</div>\s*<div class="slh-actions">', s, re.S)
        tools_html = kept.group(1) if kept else ''
        if rel in ('explore.html', 'nightlife.html') and 'sl-view-toggle' not in tools_html:
            tools_html = VIEW_TOGGLE[rel]
        block = render(page_path(rel))
        if tools_html:
            block = block.replace('<div class="slh-tools" data-slh-tools></div>', '<div class="slh-tools" data-slh-tools>' + tools_html + '</div>')
        s = re.sub(re.escape(START) + r'.*?' + re.escape(END), lambda m: block, s, flags=re.S)
    else:
        done = False
        m = EXPLORE.search(s)
        if m:
            tools = TOGGLE.search(m.group(1))
            block = render(page_path(rel))
            if tools:
                block = block.replace('<div class="slh-tools" data-slh-tools></div>', '<div class="slh-tools" data-slh-tools>' + tools.group(0) + '</div>')
            s = s[:m.start()] + block + s[m.end():]
            done = True
        if not done:
            s = LEGACY[0].sub('', s)
            for rx in LEGACY[1:]:
                if rx.search(s):
                    s = rx.sub(lambda m: render(page_path(rel)), s, count=1)
                    done = True
                    break
        if not done and PLAIN.search(s):
            s = PLAIN.sub(lambda m: m.group(1) + render(page_path(rel)), s, count=1)
            done = True
        if not done and rel in INSERT:
            s = AFTER_BODY.sub(lambda m: m.group(1) + '\n' + render(page_path(rel)), s, count=1)
            done = True
        if not done:
            return False
    s = head_assets(s, tag)
    p.write_text(s)
    return True

def apply(root, tag):
    root = Path(root)
    changed = []
    for p in sorted(root.rglob('*.html')):
        rel = str(p.relative_to(root))
        if rel.startswith(('components/', 'vendor/', 'js/')) or rel in SKIP: continue
        if apply_page(p, root, tag): changed.append(rel)
    chrome = Path(__file__).resolve().parents[2] / 'src' / 'services' / 'site-chrome.json'
    data = json.loads(chrome.read_text())
    data['header'] = render(None)
    data['headerAssets'] = {'css': '/css/sl-header.css', 'js': '/js/sl-header.js'}
    chrome.write_text(json.dumps(data, indent=2, ensure_ascii=False) + '\n')
    return changed

if __name__ == '__main__':
    import sys
    print(apply(Path(__file__).resolve().parent.parent / 'frontend', sys.argv[1] if len(sys.argv) > 1 else 'dev'))
