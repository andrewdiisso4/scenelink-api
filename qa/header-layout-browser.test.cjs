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

test('header stays one row without overlap or overflow across pages and widths', {timeout: 180000}, async t => {
  if (!chromium || !chrome) {
    t.skip('Chrome and playwright-core are required for the header layout pass');
    return;
  }
  const {server, origin} = await startServer();
  const browser = await chromium.launch({executablePath: chrome, args: ['--no-sandbox', '--disable-dev-shm-usage']});
  t.after(async () => { await browser.close(); server.close(); });
  const page = await browser.newPage();
  await page.route('**/*', route => {
    const url = route.request().url();
    if (url.startsWith(origin)) return route.continue();
    return route.abort();
  });
  const failures = [];
  const layout = () => {
        const header = document.querySelector('.header-enhanced, .sl-phase8-nav, .sl-explore-header, .slm-header, .slv-header');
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
        const links = [...header.querySelectorAll('.nav-center .nav-link, .sl-header-nav > a, .sl-phase8-links > a, .slm-nav a, .slv-nav a')].filter(shown);
        const search = [...header.querySelectorAll('.sl-universal-search')].filter(shown).map(rect);
        const brand = [...header.querySelectorAll('.nav-left a, .sl-phase8-logo, .sl-nav-logo-link, .slm-brand, .slv-brand')].filter(shown).map(rect);
        const actionNodes = [...header.querySelectorAll('.nav-right, .sl-phase8-actions, .slm-auth, .sl-directory-auth, .sl-header-auth-btn')].filter(shown).filter((el, _, all) => !all.some(other => other !== el && other.contains(el)));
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
    await page.setViewportSize({width, height: 900});
    for (const pathname of PAGES) {
      const target = origin + pathname;
      // A page script can replace the document just after first paint. Wait that
      // navigation out, then measure. A destroyed context is retried; the checks below stay the same.
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          await page.goto(target, {waitUntil: 'domcontentloaded', timeout: 20000});
          await page.waitForSelector('header, .sl-explore-header, .header-enhanced', {timeout: 8000}).catch(() => {});
          break;
        } catch (err) {
          if (!/destroyed|interrupted|navigation/i.test(String(err && err.message)) || attempt === 2) throw err;
          await page.waitForLoadState('domcontentloaded', {timeout: 20000}).catch(() => {});
        }
      }
      let report;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          await page.addStyleTag({content: '*,*::before,*::after{animation:none !important;transition:none !important;}'});
          await page.waitForTimeout(200);
          report = await page.evaluate(layout);
          break;
        } catch (err) {
          if (!/Execution context was destroyed|most likely because of a navigation/i.test(String(err && err.message)) || attempt === 2) throw err;
          await page.waitForLoadState('load', {timeout: 20000}).catch(() => {});
          if (!page.url().startsWith(target)) await page.goto(target, {waitUntil: 'load', timeout: 20000}).catch(() => {});
        }
      }
      const where = width + ' ' + pathname;
      if (report.missing) { failures.push(where + ' has no header'); continue; }
      if (report.overflow > 1) failures.push(where + ' overflows by ' + report.overflow + 'px');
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
