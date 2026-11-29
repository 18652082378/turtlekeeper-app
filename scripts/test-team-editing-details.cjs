'use strict';
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { fixture } = require('./team-test-fixture');
const { createTeamService } = require('../server/team-space');
const { launchBrowser, engine, recordResult } = require('./browser-test-engine.cjs');
const root = path.resolve(__dirname, '..');
const platform = process.env.MOBILE_UI_PLATFORM || '';
const assetRoot = platform === 'ios' ? path.join(root, 'ios/App/App/public') : platform === 'android' ? path.join(root, 'android/app/src/main/assets/public') : root;
(async () => {
  const browser = await launchBrowser(), outcomes = [];
  async function check(name, run) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(4000);
    const db = fixture(), requests = [], errors = [];
    const service = createTeamService({ read: () => db, write: async () => {}, authenticate: (db, phone) => db.users[phone], normalize: d => d });
    let readFailure = 0;
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== 'https://team-details.test') return route.abort();
      if (url.pathname === '/api/team') {
        const body = route.request().postDataJSON(); requests.push(body);
        if (readFailure && body.action === 'list') return route.fulfill({ status: readFailure, json: { ok: false, message: '测试同步失败' } });
        try { return route.fulfill({ json: { ok: true, ...await service.action(body) } }); }
        catch (e) { return route.fulfill({ status: e.status || 500, json: { ok: false, message: e.message } }); }
      }
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta name="viewport" content="width=device-width"><div id="app"></div>' });
      return route.fulfill({ status: 404 });
    });
    try {
      await page.goto('https://team-details.test/');
      for (const css of ['styles.css', 'assets/team-space.css', 'assets/ui-system.css'])
        await page.addStyleTag({ content: fs.readFileSync(path.join(assetRoot, css), 'utf8') });
      await page.addScriptTag({ content: fs.readFileSync(path.join(assetRoot, 'assets/ui-experience.js'), 'utf8') });
      await page.addScriptTag({ content: fs.readFileSync(path.join(assetRoot, 'assets/team-space.js'), 'utf8') });
      await page.evaluate(() => {
        window.messages = [];
        window.teamContext = {
          auth: () => ({ phone: '13900000001', token: 'synthetic' }), page: () => 'team',
          topbar: () => '<header><h1>团队空间</h1></header>', toast: message => messages.push(message),
          api: async (url, body) => {
            const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
            const result = await response.json();
            if (!response.ok) throw Object.assign(new Error(result.message), { status: response.status });
            return result;
          },
          render: () => { app.innerHTML = TurtleTeam.render(teamContext); TurtleTeam.bind(); TurtleUI.enhance(app); }
        };
        teamContext.render();
        window.FileReader = class {
          readAsDataURL() { window.pendingTeamImage = this; }
        };
      });
      await page.waitForSelector('[data-team-workspace]');
      await run(page, requests, status => { readFailure = status; });
      assert.deepEqual(errors, []);
      outcomes.push({ name, pass: true });
    } catch (e) { outcomes.push({ name, pass: false, error: e.message }); console.error('FAIL ' + name + ': ' + e.message); }
    finally { await page.close(); }
  }
  async function settings(page) {
    await page.locator('[data-tab="settings"]').click();
    await page.locator('[data-ts="settings"]').click();
  }
  async function chooseImage(page) {
    await page.locator('input[name="logoFile"]').setInputFiles({ name: 'synthetic.png', mimeType: 'image/png', buffer: Buffer.from('synthetic') });
    await page.locator('#ts-form').evaluate(form => form.requestSubmit());
    await page.waitForFunction(() => window.pendingTeamImage);
  }
  try {
    await check('transient sync failure retains loaded team, retry works, forbidden clears access', async (page, requests, fail) => {
      fail(503); await page.locator('.ts-workhead [data-ts="refresh"]').click();
      await page.waitForSelector('.ts-error');
      assert.equal(await page.locator('[data-team-workspace]').count(), 1);
      assert.match(await page.locator('.ts-error').innerText(), /已同步|上次|缓存/);
      fail(0); await page.locator('.ts-error [data-ts="refresh"]').click();
      await page.waitForFunction(() => !document.querySelector('.ts-error'));
      fail(400); await page.locator('.ts-workhead [data-ts="refresh"]').click();
      await page.waitForSelector('.ts-error');
      assert.equal(await page.locator('[data-team-workspace]').count(), 1, 'A rejected filter does not revoke team access');
      fail(0); await page.locator('.ts-error [data-ts="refresh"]').click();
      await page.waitForFunction(() => !document.querySelector('.ts-error'));
      fail(403); await page.locator('.ts-workhead [data-ts="refresh"]').click();
      await page.waitForSelector('.ts-error');
      assert.equal(await page.locator('[data-team-workspace]').count(), 0);
    });
    await check('image preparation locks repeated submit, read error releases and preserves draft', async (page, requests) => {
      await settings(page); await page.locator('[name="brandName"]').fill('保留这段文字');
      await chooseImage(page);
      assert.equal(await page.locator('#ts-form button[type="submit"]').isDisabled(), true);
      assert.match(await page.locator('#ts-form button[type="submit"]').innerText(), /读取|处理/);
      await page.locator('#ts-form').evaluate(form => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
      await page.evaluate(() => pendingTeamImage.onerror?.());
      await page.waitForFunction(() => messages.some(m => /图片.*读取|读取.*图片/.test(m)));
      assert.equal(await page.locator('#ts-form button[type="submit"]').isDisabled(), false);
      assert.equal(await page.locator('[name="brandName"]').inputValue(), '保留这段文字');
      assert.equal(requests.filter(r => r.action === 'settings').length, 0);
      await page.locator('#ts-form').evaluate(form => form.requestSubmit());
      await page.evaluate(() => { pendingTeamImage.result = 'data:image/png;base64,YQ=='; pendingTeamImage.onload(); });
      await page.waitForFunction(() => !document.querySelector('#ts-form'));
      assert.equal(requests.filter(r => r.action === 'settings').length, 1);
    });
    await check('image completion after close cannot submit or close a newer task editor', async (page, requests) => {
      await settings(page); await chooseImage(page);
      await page.locator('.ts-dialog [data-ts="close"]').click();
      await page.locator('[data-tab="tasks"]').click();
      await page.locator('[data-ts="task"]').first().click();
      await page.locator('[name="title"]').fill('新的任务草稿');
      await page.evaluate(() => { pendingTeamImage.result = 'data:image/png;base64,YQ=='; pendingTeamImage.onload(); });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      assert.equal(await page.locator('[name="title"]').inputValue(), '新的任务草稿');
      assert.equal(requests.filter(r => ['settings', 'task'].includes(r.action)).length, 0);
    });
    await check('IME Escape does not discard team editor and ordinary Escape still closes it', async page => {
      await settings(page); await page.locator('[name="brandName"]').fill('中文草稿');
      await page.locator('[name="brandName"]').evaluate(input => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true })));
      assert.equal(await page.locator('#ts-form').count(), 1);
      await page.locator('[name="brandName"]').press('Escape');
      assert.equal(await page.locator('#ts-form').count(), 0);
    });
    await check('failed breeding save retains selected photo through repaint and retries the same bytes', async (page, requests) => {
      await page.setViewportSize({ width: 280, height: 720 });
      let failOnce = true;
      await page.route('**/api/team', route => {
        if (route.request().postDataJSON().action === 'breeding' && failOnce) {
          failOnce = false;
          return route.fulfill({ status: 503, json: { ok: false, message: '测试保存失败' } });
        }
        return route.fallback();
      });
      await page.locator('[data-tab="hatching"]').click();
      await page.locator('[data-ts="breeding"]').first().click();
      await page.locator('[name="motherName"]').fill('保留照片的种母');
      await page.locator('[name="eggCount"]').fill('3');
      await page.locator('[name="photoFile"]').setInputFiles({ name: 'retained-photo-'.repeat(12) + '.png', mimeType: 'image/png', buffer: Buffer.from('synthetic retained bytes') });
      await page.locator('#ts-form').evaluate(form => form.requestSubmit());
      await page.evaluate(() => { pendingTeamImage.result = 'data:image/png;base64,YmVmb3Jl'; pendingTeamImage.onload(); });
      await page.waitForSelector('[data-team-image-draft]');
      await page.waitForFunction(() => !document.querySelector('#ts-form button[type="submit"]').disabled);
      assert.ok(await page.locator('.ts-dialog').evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Long retained filename stays inside the 280px dialog');
      fs.mkdirSync(path.join(root, 'output/detail-audit-visuals'), { recursive: true });
      await page.locator('[data-team-image-draft]').scrollIntoViewIfNeeded();
      await page.locator('.ts-dialog').screenshot({ path: path.join(root, 'output/detail-audit-visuals', 'retained-photo-' + engine + '.png') });
      assert.equal(await page.locator('[name="motherName"]').inputValue(), '保留照片的种母');
      assert.equal(await page.locator('[name="photoFile"]').evaluate(input => input.files.length), 0);
      await page.locator('#ts-form').evaluate(form => form.requestSubmit());
      await page.evaluate(() => { pendingTeamImage.result = 'data:image/png;base64,YmVmb3Jl'; pendingTeamImage.onload(); });
      await page.waitForFunction(() => !document.querySelector('#ts-form'));
      assert.equal(requests.findLast(r => r.action === 'breeding').photo, 'data:image/png;base64,YmVmb3Jl');
    });
    await check('late card generation cannot open a preview after leaving the team page', async page => {
      await page.evaluate(() => {
        const original = teamContext.api;
        teamContext.api = (url, body) => body.action === 'share'
          ? new Promise(resolve => { window.completeTeamCard = resolve; }) : original(url, body);
      });
      await page.locator('[data-ts="card"]').first().click();
      await page.locator('#ts-form').evaluate(form => form.requestSubmit());
      assert.equal(await page.locator('#ts-form button[type="submit"]').isDisabled(), true);
      await page.evaluate(async () => {
        teamContext.page = () => 'home'; app.innerHTML = '<main>已经离开团队页面</main>';
        completeTeamCard({ card: { turtle: { code: 'synthetic-card' }, brand: {} } });
        await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
        teamContext.page = () => 'team'; teamContext.render();
      });
      assert.equal(await page.locator('.ts-card-preview').count(), 0);
      assert.equal(await page.locator('[data-team-workspace]').count(), 1);
    });
    await check('pending save visibly disables ignored actions and failure restores their usability', async page => {
      await settings(page);
      await page.evaluate(() => {
        const original = teamContext.api;
        teamContext.api = (url, body) => body.action === 'settings'
          ? new Promise((resolve, reject) => { window.rejectTeamSave = () => reject(new Error('测试写入失败')); }) : original(url, body);
        document.querySelector('#ts-form').requestSubmit();
      });
      assert.equal(await page.locator('.ts-dialog [data-ts="close"]').isDisabled(), true);
      assert.equal(await page.locator('[data-tab="overview"]').isDisabled(), true);
      await page.evaluate(() => rejectTeamSave());
      await page.waitForFunction(() => !document.querySelector('.ts-dialog [data-ts="close"]').disabled);
      assert.equal(await page.locator('[data-tab="overview"]').isDisabled(), false);
      assert.equal(await page.locator('#ts-form').count(), 1);
    });
    recordResult(root, 'team-editing-details.json', { outcomes });
    console.log(JSON.stringify({ engine, outcomes }, null, 2));
    assert.ok(outcomes.every(item => item.pass), 'Team editing detail regressions');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
