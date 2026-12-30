const fs = require('node:fs'), path = require('node:path'), http = require('node:http'), assert = require('node:assert/strict');
const moduleRoot = process.env.SCENELINK_BROWSER_MODULE_ROOT;
const { chromium } = require(moduleRoot ? path.join(moduleRoot, 'playwright') : 'playwright');
const root = path.resolve(__dirname, '../web/frontend');
const types = { '.js': 'application/javascript', '.html': 'text/html', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp' };
const me = '10000000-0000-4000-8000-000000000001';
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://localhost');
  if (u.pathname.startsWith('/api/')) {
    res.setHeader('Content-Type', 'application/json');
    if (u.pathname === '/api/users/me' || u.pathname === '/api/auth/me') return res.end(JSON.stringify({ user: { id: me, username: 'casey', display_name: 'Casey', bio: '', profile_revision: 1, social_links: [], is_private: false, allow_messages: 'friends', discoverable: true, show_achievements: false, share_read_receipts: false, saved_visibility: 'private', visits_visibility: 'public' } }));
    if (u.pathname === '/api/users/me/ranks') return res.end(JSON.stringify({ source: 'distinct_venue_checkins', earned: [{ id: 'local_explorer', title: 'Local Explorer', neighborhood: 'Back Bay', venues: 10 }], status_only: true, redeemable: false }));
    if (u.pathname === '/api/users/me/achievements') return res.end(JSON.stringify({ source: 'persisted_scenelink_activity', counts: {}, badges: [], points: null }));
    if (u.pathname === '/api/users/me/loyalty') return res.end(JSON.stringify({ source: 'loyalty_account', status_only: true, redeemable: false, monetary_value: null, tier: { display_name: 'Newcomer' }, achievements: { earned: [], in_progress: [], locked: [] } }));
    if (u.pathname === '/api/media/capability') return res.end(JSON.stringify({ enabled: false, contract: 'server-upload-v1' }));
    return res.end(JSON.stringify({ friends: [], incoming: [], outgoing: [], blocked: [], results: [], notifications: [] }));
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
      await ctx.addInitScript(id => { localStorage.setItem('sl_jwt_token', 'rank-layout-session'); localStorage.setItem('sl_user_cache', JSON.stringify({ user: { id, username: 'casey', display_name: 'Casey' } })); }, me);
      const page = await ctx.newPage();
      await page.goto(origin + '/profile.html', { waitUntil: 'domcontentloaded' });
      await page.locator('#slspRanks').waitFor({ state: 'visible', timeout: 8000 });
      await page.getByText('Local Explorer', { exact: false }).first().waitFor({ state: 'visible', timeout: 8000 });
      const box = await page.locator('#slspRanks').boundingBox();
      const scroll = await page.evaluate(() => document.documentElement.scrollWidth);
      assert(box.width > 0 && box.x + box.width <= width + 1, width + ' ranks ' + JSON.stringify(box));
      assert(scroll <= width + 1, width + ' overflow ' + scroll);
      console.log('RANKS', width, scroll);
      await ctx.close();
    }
  } finally { await browser.close(); server.close(); }
})().catch(error => { console.error(error); server.close(); process.exitCode = 1; });
