'use strict';
// Real client account guard + isolated team service, with an explicitly held read.
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { fixture } = require('./team-test-fixture');
const { createTeamService } = require('../server/team-space');
const { launchBrowser, engine } = require('./browser-test-engine.cjs');
const root = path.resolve(__dirname, '..');
const platform = process.env.MOBILE_UI_PLATFORM || '';
const assets = platform === 'ios' ? path.join(root, 'ios/App/App/public') : platform === 'android' ? path.join(root, 'android/app/src/main/assets/public') : root;
const output = path.join(root, 'output', 'team-refresh-' + engine);
const origin = 'https://team-refresh.test';
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
(async () => {
  fs.mkdirSync(output, { recursive: true });
  const db = fixture();
  const service = createTeamService({ read: () => db, write: async () => {}, authenticate: (saved, phone) => saved.users[phone], normalize: data => data });
  const browser = await launchBrowser();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const errors = [], requests = [];
  page.on('pageerror', e => errors.push(e.message));
  let heldRead;
  try {
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/api/team') {
        const body = route.request().postDataJSON();
        requests.push({ action: body.action, phone: body.phone });
        const result = await service.action(body);
        if (heldRead && body.action === 'get') {
          const pending = heldRead; heldRead = null;
          await pending.release.promise;
        }
        return route.fulfill({ json: { ok: true, ...result } });
      }
      if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { ok: true, friends: [], messages: [], items: [], posts: [], listings: [] } });
      const file = path.resolve(assets, '.' + (url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)));
      if (!file.startsWith(assets + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({ status: 404 });
      const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
      const body = url.pathname === '/config.js' ? fs.readFileSync(file, 'utf8') + '\nwindow.TURTLE_API_BASE_URL=location.origin;' : fs.readFileSync(file);
      return route.fulfill({ body, contentType: mime[path.extname(file)] || 'application/octet-stream' });
    });
    await page.goto(origin + '/?skipIntro=1');
    await page.evaluate(() => {
      dismissTradeIntro?.(); TurtleReleaseNotes?.cancel();
      state = { ...initialState, ...emptyAccountData(), loggedInPhone: '13900000008', cloudToken: 'synthetic-team-race', policyConsentRequired: false, page: 'team' };
      render();
      const original = apiPost;
      apiPost = async (...args) => {
        try { return await original(...args); }
        catch (error) { if (args[0] === '/api/team') window.teamReadFailure = error.code; throw error; }
      };
    });
    await page.locator('[data-ts="create"]:enabled').waitFor();
    const release = deferred();
    const readStarted = page.waitForRequest(request => request.url() === origin + '/api/team' && request.postDataJSON()?.action === 'get');
    heldRead = { release };
    await page.evaluate(() => { state.loggedInPhone = '13900000001'; render(); });
    await readStarted;
    await page.evaluate(() => { state.loggedInPhone = '13900000008'; state.page = 'home'; render(); });
    release.resolve();
    await page.waitForFunction(() => window.teamReadFailure === 'STALE_ACCOUNT_RESPONSE');
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.equal(await page.locator('[data-team-workspace]').count(), 0, 'late owner read cannot show on another account');
    const beforeReturn = requests.length;
    await page.evaluate(() => { state.loggedInPhone = '13900000001'; state.page = 'team'; render(); });
    await page.locator('[data-ts="tab"][data-tab="overview"]').waitFor();
    assert.equal(await page.locator('.ts-error').count(), 0, 'returning owner automatically reloads instead of retaining another session error');
    assert(requests.slice(beforeReturn).some(r => r.action === 'get' && r.phone === '13900000001'), 'return must perform a fresh authenticated read');
    assert.deepEqual(errors, []);
    fs.writeFileSync(path.join(output, 'results.json'), JSON.stringify({ status: 'passed', engine, platform, nativeDevice: false, requests }, null, 2));
    console.log(`PASS ${engine}/${platform || 'source'}: rejected late team read stays private; returning account reloads automatically without stale error or manual retry.`);
  } catch (error) {
    await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
    fs.writeFileSync(path.join(output, 'results.json'), JSON.stringify({ status: 'failed', engine, platform, nativeDevice: false, error: error.message, requests, text: await page.locator('#app').innerText().catch(() => '') }, null, 2));
    throw error;
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
