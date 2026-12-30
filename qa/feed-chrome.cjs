'use strict';
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const moduleRoot = process.env.SCENELINK_BROWSER_MODULE_ROOT;
const { chromium } = require(moduleRoot ? path.join(moduleRoot, 'playwright') : 'playwright');
const root = path.resolve(__dirname, '../web/frontend');
const types = { '.js': 'application/javascript', '.html': 'text/html', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://localhost');
  let filename = u.pathname === '/' ? 'social-feed.html' : u.pathname.slice(1);
  const file = path.resolve(root, filename);
  if (!file.startsWith(root + '/') || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.statusCode = 404; return res.end(); }
  res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
  fs.createReadStream(file).pipe(res);
});
(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ ...(process.env.SCENELINK_CHROMIUM ? { executablePath: process.env.SCENELINK_CHROMIUM } : {}), args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  try {
    for (const width of [390, 768, 1280]) {
      const ctx = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
      const page = await ctx.newPage();
      await page.goto(origin + '/social-feed.html', { waitUntil: 'domcontentloaded' });
      const fit = await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth }));
      assert(fit.scroll <= fit.width + 1, width + ' feed overflow ' + JSON.stringify(fit));
      const source = await (await page.request.get(origin + '/js/sl-social-feed-9a.js')).text();
      assert(source.includes("'save','plan'"));
      assert(source.includes('sf-comment-reply'));
      assert(source.includes('sf-comment-edit'));
      console.log('FEED', width, fit.scroll);
      await ctx.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
})().catch(err => { console.error(err); server.close(); process.exitCode = 1; });
