const fs = require('node:fs'), path = require('node:path'), http = require('node:http'), assert = require('node:assert/strict');
const moduleRoot = process.env.SCENELINK_BROWSER_MODULE_ROOT;
const { chromium } = require(moduleRoot ? path.join(moduleRoot, 'playwright') : 'playwright');
const root = path.resolve(__dirname, '../web/frontend');
const types = { '.js': 'application/javascript', '.html': 'text/html', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp' };
const me = '10000000-0000-4000-8000-000000000001';
const friend = '10000000-0000-4000-8000-000000000002';
const room = '20000000-0000-4000-8000-000000000001';
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://localhost');
  if (u.pathname.startsWith('/api/')) {
    res.setHeader('Content-Type', 'application/json');
    const empty = { rooms: [], friends: [], invitations: [], incoming: [], outgoing: [], lists: [], favorites: [], notifications: [], has_more: false };
    if (u.pathname === '/api/users/me' || u.pathname === '/api/auth/me') return res.end(JSON.stringify({ user: { id: me, username: 'casey', display_name: 'Casey' } }));
    if (u.pathname === '/api/rooms') return res.end(JSON.stringify({ rooms: [{ id: room, name: 'Friday table', state: 'planning', is_owner: true }], has_more: false }));
    if (u.pathname === '/api/rooms/' + room) return res.end(JSON.stringify({ room: { id: room, name: 'Friday table', state: 'planning', is_owner: true, owner_name: 'Casey', revision: 1, members: [], options: [] } }));
    if (u.pathname === '/api/friends') return res.end(JSON.stringify({ friends: [{ id: friend, username: 'maya', display_name: 'Maya' }], has_more: false }));
    if (u.pathname === '/api/rooms/invitations' || u.pathname === '/api/lists/invitations') return res.end(JSON.stringify({ invitations: [], has_more: false }));
    if (u.pathname === '/api/friends/pending') return res.end(JSON.stringify({ incoming: [], outgoing: [] }));
    if (u.pathname === '/api/lists') return res.end(JSON.stringify({ lists: [], has_more: false }));
    if (u.pathname === '/api/favorites') return res.end(JSON.stringify({ favorites: [] }));
    return res.end(JSON.stringify(empty));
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
      await ctx.addInitScript(id => { localStorage.setItem('sl_jwt_token', 'share-layout-session'); localStorage.setItem('sl_user_cache', JSON.stringify({ user: { id, username: 'casey', display_name: 'Casey' } })); }, me);
      const page = await ctx.newPage();
      await page.goto(origin + '/my-lists.html', { waitUntil: 'domcontentloaded' });
      await page.locator('#slShareFavorites').waitFor({ state: 'visible', timeout: 8000 });
      await page.goto(origin + '/plan-with-friends.html', { waitUntil: 'domcontentloaded' });
      await page.locator('[data-act="open-room"]').click();
      await page.locator('[data-act="detail-tab"][data-tab="people"]').click();
      await page.locator('#slSharePlanMessage').waitFor({ state: 'visible', timeout: 8000 });
      const box = await page.locator('#slSharePlanMessage button').boundingBox();
      const metrics = await page.evaluate(() => document.documentElement.scrollWidth);
      assert(box.x >= 0 && box.x + box.width <= width + 1, width + ' share button ' + JSON.stringify(box));
      assert(metrics <= width + 1, width + ' overflow ' + metrics);
      console.log('SHARE', width, metrics);
      await ctx.close();
    }
  } finally { await browser.close(); server.close(); }
})().catch(error => { console.error(error); server.close(); process.exitCode = 1; });
