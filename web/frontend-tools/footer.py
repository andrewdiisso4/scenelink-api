#!/usr/bin/env python3
"""Single source of truth for the SceneLink footer and newsletter module.

Renders the footer into every public page. The footer strip is the ONLY
newsletter signup on the site (Andrew, Dec 17 2026): every full-footer page,
home included, carries it, and no page carries an in-page signup card. Run via finalize.py
(idempotent). Only links to pages that exist; social links are the three
accounts Andrew confirmed on Dec 9, 2026 (Instagram, Facebook, YouTube; no X)."""
from pathlib import Path
import json, re

YEAR = '2026'
SOURCES = {'footer'}
SOCIAL = {
 "Instagram": {
  "href": "https://www.instagram.com/scenelink.app/",
  "svg": "<svg class=\"sl-social-mark\" xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 -64 448 576\" aria-hidden=\"true\" focusable=\"false\"><path fill=\"currentColor\" transform=\"translate(0 448) scale(1 -1)\" d=\"M224 307Q175 306 143 273Q110 241 109 192Q110 143 143 111Q175 78 224 77Q273 78 305 111Q338 143 339 192Q338 241 305 273Q273 306 224 307ZM224 117Q192 118 171 139Q150 160 149 192Q150 224 171 245Q192 266 224 267Q256 266 277 245Q298 224 299 192Q298 160 277 139Q256 118 224 117ZM371 312Q368 287 344 285Q319 287 317 312Q317 323 325 331Q332 338 344 338Q355 338 363 331Q370 323 371 312ZM447 284Q447 339 410 378Q371 415 317 415Q297 416 260 416Q224 416 188 416Q151 416 132 415Q78 415 38 378Q1 339 2 285Q0 265 0 228Q0 192 0 156Q0 120 2 100Q1 45 38 6Q77 -31 132 -30Q151 -31 188 -32Q224 -32 260 -32Q297 -31 317 -30Q371 -31 410 6Q447 45 447 100Q448 120 448 156Q448 192 448 228Q448 265 447 285ZM399 60Q386 30 356 17Q336 10 302 9Q268 8 240 8Q231 8 224 8Q217 8 208 8Q180 8 146 9Q113 10 92 17Q62 30 49 60Q42 81 41 114Q40 148 40 176Q40 185 40 192Q40 199 40 208Q40 236 41 270Q42 304 49 324Q62 354 92 367Q113 374 146 375Q180 377 208 376Q217 376 224 376Q231 376 240 376Q268 376 302 375Q336 374 356 367Q386 354 399 324Q406 304 407 270Q409 236 408 208Q408 199 408 192Q408 185 408 176Q409 148 407 114Q406 80 399 60Z\"/></svg>"
 },
 "Facebook": {
  "href": "https://www.facebook.com/share/1MvZJkyhtM/",
  "svg": "<svg class=\"sl-social-mark\" xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 -64 320 576\" aria-hidden=\"true\" focusable=\"false\"><path fill=\"currentColor\" transform=\"translate(0 448) scale(1 -1)\" d=\"M80 149V-64V149V-64H196V149H283L301 247H196V281Q196 319 213 336Q230 353 269 353Q294 353 306 351V440Q294 443 273 446Q252 448 236 448Q78 450 80 289V246H14V149H80Z\"/></svg>"
 },
 "YouTube": {
  "href": "https://www.youtube.com/@scenelinkapp",
  "svg": "<svg class=\"sl-social-mark\" xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 -64 576 576\" aria-hidden=\"true\" focusable=\"false\"><path fill=\"currentColor\" transform=\"translate(0 448) scale(1 -1)\" d=\"M550 324Q538 361 501 373Q477 378 427 381Q377 383 334 384Q291 384 288 384Q285 384 242 384Q199 383 149 381Q99 378 75 373Q38 361 26 324Q21 301 18 271Q16 240 15 216Q15 193 15 192Q15 190 15 167Q16 143 18 113Q21 82 26 59Q38 22 75 11Q99 6 149 3Q199 1 242 0Q285 0 288 0Q288 0 288 0Q291 0 334 0Q377 1 427 3Q477 6 501 11Q538 22 550 59Q555 82 558 113Q560 143 561 167Q561 190 561 192Q561 193 561 216Q560 240 558 271Q555 301 550 324ZM232 110V273V110V273L375 192L232 110Z\"/></svg>"
 }
}

DISCOVER = [('Explore','/explore'),('Discover','/discover'),('Nightlife','/nightlife'),("Tonight\u2019s Picks",'/tonight'),('Events','/events'),('Map','/map'),('Neighborhoods','/neighborhoods')]
PLAN = [('My Lists','/my-lists'),('Plan Builder','/plan-with-friends'),('Social Feed','/social-feed'),('My Profile','/profile')]
COMPANY = [('About','/about'),('Contact','/contact')]
BUSINESS = [('For Business','/business'),('Plans &amp; pricing','/business#bizPricing')]
LEGAL = [('Privacy Policy','/privacy'),('Terms of Service','/terms')]
GROUPS = [('Discover',DISCOVER),('Plan',PLAN),('Company',COMPANY),('Business',BUSINESS),('Legal',LEGAL)]
ALL_LINKS = [h for _,g in GROUPS for _,h in g]

# Pages that carry the full footer, the compact footer, or none (app shells / email pages).
COMPACT = {'reset-password.html','verify-email.html','business-reset-password.html','404.html','login.html','signup.html'}
NONE = {'admin.html','map.html','messages.html','offline.html','newsletter-email.html'}
ARROW = '<svg class="sl-newsletter-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true" focusable="false"><path d="M6 18 18 6M6 6h12v12"/></svg>'

def esc(value):
    return (str(value).replace('&','&amp;').replace('<','&lt;').replace('>','&gt;').replace('"','&quot;'))

def links(items):
    return ''.join('<li><a href="%s">%s</a></li>' % (h,t) for t,h in items)

def column(title,items):
    return ('<details class="slf-col" open><summary tabindex="-1"><h3>%s</h3><span class="slf-chev" aria-hidden="true"></span></summary>'
            '<ul>%s</ul></details>') % (title,links(items))

def social():
    out=[]
    for label,v in SOCIAL.items():
        out.append('<a href="%s" target="_blank" rel="noopener noreferrer" aria-label="%s">%s</a>' % (v['href'],label,v['svg']))
    return '<div class="footer-social-icons slf-social">'+''.join(out)+'</div>'

PIN = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M12 22s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12z"/><circle cx="12" cy="10" r="2.5"/></svg>'

def bottom(compact):
    legal = '<a href="/privacy">Privacy</a><a href="/terms">Terms</a>' + ('' if compact else '<a href="#top" data-slf-top>Back to top</a>')
    return ('<div class="slf-bottom"><div class="slf-wrap slf-bottom-inner">'
            '<p class="slf-copy">&copy; %s <a href="/">SceneLink</a>. All rights reserved.</p>'
            '<p class="slf-city">%s<span>Boston, MA</span></p>'
            '<nav class="slf-legal" aria-label="Legal">%s</nav></div></div>') % (YEAR,PIN,legal)

def newsletter_block(context=None):
    """Shared dark-and-gold footer newsletter strip (the only signup on the site)."""
    ctx = dict(context or {})
    uid = re.sub(r'[^A-Za-z0-9_-]', '', ctx.get('id') or 'slnFooter')
    headline = ctx.get('headline') or 'Boston picks in your inbox.'
    email_id, hint_id, status_id, title_id = uid+'Email', uid+'Hint', uid+'Status', uid+'Title'
    copy = '<div class="sln-copy"><h2 id="%s">%s</h2></div>' % (title_id, esc(headline))
    form = (
      '<form data-sl-newsletter="1" data-sl-newsletter-source="%s" class="sl-newsletter-form sln-form" novalidate>'
      '<div class="sln-fields" data-sl-newsletter-fields>'
      '<div class="sl-newsletter-fields">'
      '<label for="%s" class="sl-newsletter-label">Email address</label>'
      '<input id="%s" type="email" name="email" placeholder="you@example.com" autocomplete="email" inputmode="email" autocapitalize="none" spellcheck="false" maxlength="254" required aria-describedby="%s %s">'
      '<button type="submit">Join the list %s</button></div>'
      '<div class="slf-hp" aria-hidden="true"><label>Leave this field empty<input type="text" name="company_website" tabindex="-1" autocomplete="off"></label></div>'
      '<p class="sl-newsletter-hint" id="%s">We\u2019ll email a confirmation link. Unsubscribe <span class="sl-newsletter-privacy">anytime. <a href="/privacy">Privacy</a>.</span></p>'
      '<p id="%s" class="sl-newsletter-status" data-sl-form-status role="status" aria-live="polite" aria-atomic="true"></p>'
      '</div>'
      '<div class="sln-success" data-sl-newsletter-success hidden tabindex="-1">'
      '<p class="sln-success-title">Check your inbox to confirm</p>'
      '<p class="sln-success-copy">Confirmation link sent to <strong data-sl-newsletter-success-email></strong>.</p>'
      '</div></form>'
    ) % ('footer', email_id, email_id, hint_id, status_id, ARROW, hint_id, status_id)
    return '<section class="sln sln--footer sln--slim" aria-labelledby="%s">%s%s</section>' % (title_id, copy, form)

def full():
    block = newsletter_block({'id': 'slnFooter'})
    return ('<footer class="sl-footer" data-sl-footer="full" data-sl-footer-newsletter="strip" aria-label="SceneLink footer"><div class="slf-wrap">'
      + block
      + '<div class="slf-main"><div class="slf-brand">'
      + '<a class="slf-logo slf-logo--lockup" href="/" aria-label="SceneLink home — Eat. Drink. Discover."><span class="slf-lockup-art"><img loading="lazy" src="/images/logo-transparent.webp" width="500" height="500" alt="SceneLink" class="slf-lockup-img" decoding="async"></span><span class="slf-lockup-tagline">Eat. Drink. Discover.</span></a>'
      + '<p class="slf-tagline">Boston, planned for tonight.</p>'
      + '<p class="slf-desc">Discover restaurants, bars, nightlife and events in Boston, save lists and plan the night with friends.</p>'
      + social() + '</div>'
      + '<nav class="slf-cols" aria-label="Footer">' + ''.join(column(t,i) for t,i in GROUPS) + '</nav></div></div>'
      + bottom(False) + '</footer>')

def compact():
    return ('<footer class="sl-footer sl-footer--compact" data-sl-footer="compact" aria-label="SceneLink footer">'
            '<div class="slf-wrap">' + newsletter_block({'id': 'slnFooter'}) + '<nav class="slf-compact-links" aria-label="Footer"><a href="/">Home</a><a href="/about">About</a><a href="/contact">Contact</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a></nav></div>'
            + bottom(True) + '</footer>')

def render(variant):
    return full() if variant == 'full' else compact()

FOOT = re.compile(r'<footer\b[^>]*>.*?</footer>', re.S)
PLACEMENT = re.compile(r'\s*<section\b[^>]*\bdata-sl-newsletter-placement="(?:band|compact)"[^>]*>.*?</section>', re.S)

def export_server_chrome():
    payload = {'footer': full()}
    path = Path(__file__).resolve().parents[2] / 'src' / 'services' / 'site-chrome.json'
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + '\n')
    return path

def apply(root, tag):
    export_server_chrome()
    changed=[]
    for p in sorted(list(root.glob('*.html'))+list(root.glob('neighborhoods/*.html'))):
        name = p.name if p.parent==root else 'neighborhoods/'+p.name
        if name in NONE: continue
        variant = 'compact' if name in COMPACT else 'full'
        s = p.read_text(); orig = s
        s = re.sub(r'\s*<!-- ?(?:=+ ?UNIFIED FOOTER ?=+|Footer) ?-->', '', s)
        # Strip any in-page signup card left from older builds: the footer strip is the only one.
        s = PLACEMENT.sub('', s)
        html = render(variant)
        if FOOT.search(s):
            s = FOOT.sub(lambda m: html, s, count=1)
        elif '</main>' in s:
            i = s.rindex('</main>') + len('</main>'); s = s[:i] + '\n' + html + '\n' + s[i:]
        else:
            i = s.rindex('</body>'); s = s[:i] + html + '\n' + s[i:]
        s = re.sub(r'\s*<link rel="stylesheet" href="/css/sl-footer\.css[^"]*">', '', s)
        s = re.sub(r'\s*<script src="/js/sl-footer\.js[^"]*" defer></script>', '', s)
        s = re.sub(r'\s*<script src="/js/sl-newsletter-form\.js[^"]*" defer></script>', '', s)
        link = '<link rel="stylesheet" href="/css/sl-footer.css?v=%s">\n' % tag
        # sl-design-system.css must stay the last stylesheet (enforced by design-system.test.cjs).
        m = re.search(r'[ \t]*<link rel="stylesheet" href="/css/sl-design-system\.css[^"]*">', s)
        if m: s = s[:m.start()] + link + s[m.start():]
        else: s = s.replace('</head>', link + '</head>', 1)
        scripts = '<script src="/js/sl-footer.js?v=%s" defer></script>\n' % tag
        if 'data-sl-newsletter' in s:
            scripts += '<script src="/js/sl-newsletter-form.js?v=%s" defer></script>\n' % tag
        s = s.replace('</body>', scripts + '</body>', 1)
        if s != orig: p.write_text(s); changed.append(name)
    return changed

if __name__ == '__main__':
    import sys
    r = Path(__file__).resolve().parent.parent/'frontend'
    print(apply(r, sys.argv[1] if len(sys.argv)>1 else 'dev'))
