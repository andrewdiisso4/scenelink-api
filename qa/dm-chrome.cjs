const fs = require('node:fs'), path = require('node:path'), http = require('node:http'), assert = require('node:assert/strict');
const moduleRoot = process.env.SCENELINK_BROWSER_MODULE_ROOT;
const { chromium } = require(moduleRoot ? path.join(moduleRoot, 'playwright') : 'playwright');
const root = path.resolve(__dirname, '../web/frontend');
const types = { '.js': 'application/javascript', '.html': 'text/html', '.css': 'text/css', '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png', '.svg': 'image/svg+xml' };
const me = '10000000-0000-4000-8000-000000000001';
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://localhost');
  if (u.pathname.startsWith('/api/')) {
    res.setHeader('Content-Type', 'application/json');
    if (u.pathname === '/api/users/me') return res.end(JSON.stringify({ user: { id: me, username: 'casey', display_name: 'Casey' } }));
    if (u.pathname === '/api/conversations/unread-count') return res.end(JSON.stringify({ unread: 0, requests: 1 }));
    if (u.pathname === '/api/conversations') return res.end(JSON.stringify({ conversations: [], has_more: false, offset: 0 }));
    if (u.pathname === '/api/friends') return res.end(JSON.stringify({ friends: [{ id: '10000000-0000-4000-8000-000000000002', username: 'maya', display_name: 'Maya' }], has_more: false }));
    return res.end('{}');
  }
  let filename = u.pathname === '/' ? 'index.html' : u.pathname.slice(1);
  if (!path.extname(filename)) filename += '.html';
  const file = path.resolve(root, filename);
  if (!file.startsWith(root + '/') || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.statusCode = 404; return res.end(); }
  res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
  fs.createReadStream(file).pipe(res);
});
(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ ...(process.env.SCENELINK_CHROMIUM ? { executablePath: process.env.SCENELINK_CHROMIUM } : {}), args: ['--no-sandbox', '--disable-dev-shm-usage'] });
  try {
    for (const width of [390, 768, 1280]) {
      const ctx = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block', reducedMotion: 'reduce' });
      await ctx.addInitScript(id => { localStorage.setItem('sl_jwt_token', 'dm-layout-session'); localStorage.setItem('sl_user_cache', JSON.stringify({ user: { id, username: 'casey', display_name: 'Casey' } })); }, me);
      const page = await ctx.newPage();
      await page.goto(origin + '/messages.html', { waitUntil: 'domcontentloaded' });
      await page.locator('[data-box="requests"]').waitFor({ state: 'visible', timeout: 8000 });
      const prefix = 'DM ' + width;
      const box = await page.locator('[data-box="requests"]').boundingBox();
      const group = await page.locator('[data-new-group]').boundingBox();
      const metrics = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, view: innerWidth }));
      assert(box.x >= 0 && box.x + box.width <= width + 1, prefix + ' requests ' + JSON.stringify(box));
      assert(group.x >= 0 && group.x + group.width <= width + 1, prefix + ' group ' + JSON.stringify(group));
      assert(metrics.scroll <= width + 1, prefix + ' overflow ' + metrics.scroll);
      await page.locator('[data-box="requests"]').click();
      await page.locator('[data-box-title]').waitFor({ state: 'visible' });
      assert.equal(await page.locator('[data-box-title]').innerText(), 'Requests');
      await page.locator('[data-new-group]').click();
      await page.locator('[data-group-user]').waitFor({ state: 'visible', timeout: 8000 });
      assert.match(await page.locator('[data-group-friends]').innerText(), /Maya/);
      const after = await page.evaluate(() => document.documentElement.scrollWidth);
      assert(after <= width + 1, prefix + ' group form overflow ' + after);
      console.log(prefix, metrics.scroll, after);
      await ctx.close();
    }
  } finally { await browser.close(); server.close(); }
})().catch(error => { console.error(error); server.close(); process.exitCode = 1; });
