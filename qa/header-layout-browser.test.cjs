'use strict';
// Measures the real header at the viewports where the search box used to cover
// Social and where Explore wrapped above Map. Skips only when Chrome is absent.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const {renderVenuePage} = require('../src/services/venue-html');

let chromium = null;
try { ({chromium} = require('playwright-core')); } catch (_) { chromium = null; }

const root = path.resolve(__dirname, '../web/frontend');
const chrome = ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/opt/google/chrome/chrome', '/usr/local/bin/chrome'].find(p => fs.existsSync(p));
const TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json'};
const PAGES = ['/social-feed.html', '/index.html', '/explore.html', '/nightlife.html', '/tonight.html', '/discover.html', '/neighborhoods.html', '/profile.html', '/business.html', '/map.html', '/events.html', '/messages.html', '/my-lists.html', '/venues/photo-bar'];
const WIDTHS = [375, 768, 900, 1024, 1180, 1280, 1366, 1440, 1600];

function startServer() {
  const venueHtml = renderVenuePage({id: 'v1', slug: 'photo-bar', name: 'Photo Bar', type: 'bar', neighborhood: 'South End', city: 'Boston'});
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const send = (code, body, type) => { res.writeHead(code, {'Content-Type': type || 'text/plain; charset=utf-8', 'Cache-Control': 'no-store'}); res.end(body); };
    if (url.pathname.startsWith('/api/')) return send(200, '{}', 'application/json');
    if (url.pathname === '/venues/photo-bar') return send(200, venueHtml, 'text/html; charset=utf-8');
    let pathname = decodeURIComponent(url.pathname);
    if (pathname.endsWith('/')) pathname += 'index.html';
    const file = path.normalize(path.join(root, pathname));
    if (!file.startsWith(root) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return send(404, 'missing ' + pathname);
    send(200, fs.readFileSync(file), TYPES[path.extname(file)] || 'application/octet-stream');
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({server, origin: 'http://127.0.0.1:' + server.address().port})));
}

function overlap(a, b) {
  const iw = Math.min(a.r, b.r) - Math.max(a.l, b.l);
  const ih = Math.min(a.b, b.b) - Math.max(a.t, b.t);
  return iw > 1 && ih > 1;
}

// Chrome reports net::ERR_ABORTED when a service-worker claim reloads the
// previous document while the next goto is in flight. That is not a layout miss.
function transientNavigation(err) {
  return /ERR_ABORTED|ERR_CONNECTION_RESET|ERR_CONNECTION_REFUSED|ERR_NETWORK_CHANGED|ERR_EMPTY_RESPONSE|ERR_TIMED_OUT|ERR_FAILED|destroyed|detached|interrupted|navigation|Timeout/i.test(String(err && err.message));
}

test('header stays one row without overlap or overflow across pages and widths', {timeout: 300000}, async t => {
  if (!chromium || !chrome) {
    t.skip('Chrome and playwright-core are required for the header layout pass');
    return;
  }
  const {server, origin} = await startServer();
  const browser = await chromium.launch({executablePath: chrome, args: ['--no-sandbox', '--disable-dev-shm-usage']});
  const context = await browser.newContext();
  t.after(async () => { await context.close(); await browser.close(); server.close(); });
  // The header layout does not depend on the service worker. Its claim calls
  // location.reload(), which aborts an in-flight goto with net::ERR_ABORTED.
  // Search does not navigate on load; it only leaves the page after Enter or Ask.
  await context.addInitScript(() => {
    try {
      if (!navigator.serviceWorker) return;
      const fake = { scope: '/', unregister() { return Promise.resolve(true); }, addEventListener() {}, waiting: null };
      navigator.serviceWorker.register = () => Promise.resolve(fake);
    } catch (_) {}
  });
  await context.route('**/*', route => {
    const url = route.request().url();
    if (url.startsWith(origin)) return route.continue();
    return route.abort();
  });
  const failures = [];
  async function openPage(target, width) {
    let last;
    for (let attempt = 0; attempt < 3; attempt++) {
      const page = await context.newPage();
      try {
        await page.setViewportSize({width, height: 900});
        await page.goto(target, {waitUntil: 'load', timeout: 20000});
        await page.waitForLoadState('networkidle', {timeout: 1500}).catch(() => {});
        await page.waitForSelector('header, .sl-explore-header, .header-enhanced', {timeout: 8000}).catch(() => {});
        if (!page.url().startsWith(target)) throw new Error('navigation left ' + target + ' for ' + page.url());
        return page;
      } catch (err) {
        last = err;
        await page.close().catch(() => {});
        if (!transientNavigation(err) || attempt === 2) throw err;
      }
    }
    throw last;
  }
  const layout = () => {
        const header = document.querySelector('#slHeader, .header-enhanced, .sl-phase8-nav, .sl-explore-header, .slm-header, .slv-header');
        if (!header) return {missing: true};
        const shown = el => {
          if (!el || !header.contains(el)) return false;
          const s = getComputedStyle(el);
          if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
          const r = el.getBoundingClientRect();
          if (r.width < 2 || r.height < 2) return false;
          if (r.right < 1 || r.left > window.innerWidth - 1) return false;
          return true;
        };
        const rect = el => {
          const r = el.getBoundingClientRect();
          return {t: r.top, l: r.left, r: r.right, b: r.bottom, text: (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 48)};
        };
        const lines = el => {
          const range = document.createRange();
          range.selectNodeContents(el);
          const tops = [];
          for (const r of range.getClientRects()) {
            if (r.width < 1 || r.height < 1) continue;
            if (!tops.some(top => Math.abs(top - r.top) < 2)) tops.push(r.top);
          }
          return tops.length || 1;
        };
        const links = [...header.querySelectorAll('.nav-center .nav-link, .sl-header-nav > a, .sl-phase8-links > a, .slm-nav a, .slv-nav a, .slh-links .slh-link')].filter(shown);
        const search = [...header.querySelectorAll('.sl-universal-search')].filter(shown).map(rect);
        const brand = [...header.querySelectorAll('.nav-left a, .sl-phase8-logo, .sl-nav-logo-link, .slm-brand, .slv-brand, .slh-logo')].filter(shown).map(rect);
        const actionNodes = [...header.querySelectorAll('.nav-right, .sl-phase8-actions, .slm-auth, .sl-directory-auth, .sl-header-auth-btn, .slh-actions')].filter(shown).filter((el, _, all) => !all.some(other => other !== el && other.contains(el)));
        const actions = actionNodes.map(rect);
        const linkBoxes = links.map(el => Object.assign(rect(el), {lines: lines(el)}));
        let rowSpread = 0;
        if (linkBoxes.length) rowSpread = Math.max(...linkBoxes.map(b => b.t)) - Math.min(...linkBoxes.map(b => b.t));
        const doc = document.documentElement;
        const active = links.find(el => el.classList.contains('active') || el.getAttribute('aria-current') === 'page');
        let underline = null;
        if (active) {
          const box = active.getBoundingClientRect();
          const after = getComputedStyle(active, '::after');
          const width = parseFloat(after.width);
          underline = {content: after.content, width, link: box.width};
        }
        return {
          overflow: doc.scrollWidth - doc.clientWidth,
          rowSpread,
          links: linkBoxes,
          search, brand, actions, underline,
        };
      };
  for (const width of WIDTHS) {
    for (const pathname of PAGES) {
      const target = origin + pathname;
      let page = await openPage(target, width);
      let report;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          await page.addStyleTag({content: '*,*::before,*::after{animation:none !important;transition:none !important;}'});
          await page.waitForTimeout(200);
          report = await page.evaluate(layout);
          break;
        } catch (err) {
          if (!transientNavigation(err) || attempt === 2) throw err;
          await page.close().catch(() => {});
          page = await openPage(target, width);
        }
      }
      await page.close().catch(() => {});
      const where = width + ' ' + pathname;
      if (report.missing) { failures.push(where + ' has no header'); continue; }
      if (report.overflow > 1) failures.push(where + ' overflows by ' + report.overflow + 'px');
      if (!report.brand.length) failures.push(where + ' shows no logo');
      for (const b of report.brand) if (b.l < 0 || b.r > width) failures.push(where + ' logo is cropped (' + Math.round(b.l) + '-' + Math.round(b.r) + ')');
      const wrapped = report.links.filter(link => link.lines > 1).map(link => link.text);
      if (wrapped.length) failures.push(where + ' wraps ' + wrapped.join(', '));
      if (width >= 1024 && report.links.length > 1 && report.rowSpread > 8) {
        failures.push(where + ' nav row spread ' + Math.round(report.rowSpread) + 'px (' + report.links.map(link => link.text).join(' | ') + ')');
      }
      const parts = [
        ...report.links.map(link => ['link:' + link.text, link]),
        ...report.search.map(box => ['search', box]),
        ...report.brand.map(box => ['brand', box]),
        ...report.actions.map(box => ['actions', box]),
      ];
      for (let i = 0; i < parts.length; i++) {
        for (let j = i + 1; j < parts.length; j++) {
          const [aName, a] = parts[i], [bName, b] = parts[j];
          const sameGroup = aName.split(':')[0] === bName.split(':')[0] && aName.startsWith('link') && bName.startsWith('link');
          // The shared header keeps search inside its actions group by design.
          if ((aName === 'search' && bName === 'actions') || (bName === 'search' && aName === 'actions')) {
            if ((a.l >= b.l - 1 && a.r <= b.r + 1) || (b.l >= a.l - 1 && b.r <= a.r + 1)) continue;
          }

          if (sameGroup) continue;
          if (aName.startsWith('link') && bName.startsWith('link')) continue;
          if (overlap(a, b)) failures.push(where + ' overlap ' + aName + ' × ' + bName);
        }
      }
      if (report.underline && report.underline.content !== 'none' && Number.isFinite(report.underline.width) && report.underline.width > report.underline.link + 1) {
        failures.push(where + ' underline is wider than its tab');
      }
    }
  }
  assert.deepEqual(failures, [], failures.join('\n'));
});
