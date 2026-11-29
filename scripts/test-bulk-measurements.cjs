'use strict';
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { launchBrowser, engine, recordResult } = require('./browser-test-engine.cjs');
const root = path.resolve(__dirname, '..'), platform = process.env.MOBILE_UI_PLATFORM || '';
const assetRoot = platform === 'ios' ? path.join(root, 'ios/App/App/public') : platform === 'android' ? path.join(root, 'android/app/src/main/assets/public') : root;
const origin = 'https://bulk-measure.test';
const base = { speciesCode: 'GHG', speciesName: '果核蛋龟', status: '正常饲养', health: '健康', gender: '公', price: 2710, weight: 65.8, carapaceLength: 6.84,
  createdAt: '2026-11-04T04:00:00Z', acquiredDate: '2026-11-04', poolId: 'pool-one', photo: 'assets/species/GHG.jpg', note: '原备注', measureHistory: [] };
const turtles = [...Array.from({ length: 35 }, (_, i) => ({ ...base, id: 'single-' + i, code: 'T' + String(i).padStart(3, '0') })),
  ...Array.from({ length: 2 }, (_, i) => ({ ...base, id: 'batch-' + i, code: '批次' + i, batchId: 'batch-group', batchName: '新到幼龟', weight: '', carapaceLength: '', price: 100 }))];
(async () => {
  const browser = await launchBrowser(), outcomes = [];
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce', timezoneId: 'Asia/Shanghai' });
    page.setDefaultTimeout(5000);
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', route => {
      const url = new URL(route.request().url()); if (url.origin !== origin) return route.abort();
      if (url.pathname === '/config.js') return route.fulfill({ contentType: 'text/javascript', body: 'window.TURTLE_API_BASE_URL="";' });
      if (url.pathname.startsWith('/api/')) return route.fulfill({ status: 503, json: { ok: false, message: 'Synthetic offline' } });
      const file = path.resolve(assetRoot, '.' + (url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)));
      if (!file.startsWith(assetRoot + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({ status: 404 });
      return route.fulfill({ contentType: ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.ttf': 'font/ttf' })[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file) });
    });
    await page.clock.setFixedTime(new Date('2026-11-29T04:00:00Z'));
    await page.goto(origin + '/?skipIntro=1');
    async function reset() {
      await page.evaluate(seed => {
        dismissTradeIntro?.(); TurtleReleaseNotes?.cancel();
        window.bulkOriginalWrite ||= writeLocalBackup; writeLocalBackup = bulkOriginalWrite;
        localBackupFailed = false; hasCloudSession = () => false; requireLogin = () => true;
        state = { ...initialState, ...emptyAccountData(), page: 'home', loggedInPhone: '13900000001', accountName: '批量测试',
          registeredUsers: [{ phone: '13900000001', accountName: '批量测试', data: { ...emptyAccountData(), turtles: seed } }],
          turtles: seed, keptSpecies: ['GHG'], memos: [{ id: 'unchanged-memo', title: '保留提醒', dueDate: '2026-12-01' }],
          ledgerRecords: [{ id: 'unchanged-ledger', type: 'purchase', amount: 2710, turtleId: 'single-0', recordDate: '2026-11-04' }] };
        forceUpdateState = { required: false }; archivePricesHidden = false;
        archiveListView = { phone: null, key: '', page: 0, query: '' }; bulkMeasurementView.owner = null;
        window.bulkMessages = []; toast = message => bulkMessages.push(message);
        edgeBackSnapshots.length = 0; saveState({ skipCloud: true }); render();
      }, structuredClone(turtles));
    }
    async function open() { await page.locator('[data-page="bulkMeasurements"]').click(); await page.waitForSelector('#bulkMeasurementForm'); }
    const field = (id, key = 'weight') => page.locator(`[data-bulk-id="${id}"][data-bulk-field="${key}"]`);
    async function check(name, run) {
      try { await reset(); await run(); outcomes.push({ name, pass: true }); }
      catch (e) { outcomes.push({ name, pass: false, error: e.message }); console.error('FAIL ' + name + ': ' + e.message); }
    }
    await check('unboxed archive controls retain a 44px menu tap area and batch update sits left of price toggle', async () => {
      const data = await page.evaluate(() => {
        const menu = document.querySelector('.home-archive-section .more-btn'), filters = document.querySelector('.filter-dock');
        const bulk = document.querySelector('[data-page="bulkMeasurements"]').getBoundingClientRect(), price = document.querySelector('[data-toggle-archive-prices]').getBoundingClientRect();
        return { menu: [getComputedStyle(menu).backgroundColor, getComputedStyle(menu).boxShadow, menu.getBoundingClientRect().height], filters: [getComputedStyle(filters).backgroundColor, getComputedStyle(filters).boxShadow], before: bulk.right <= price.left + 1 };
      });
      assert.deepEqual(data.menu.slice(0, 2), ['rgba(0, 0, 0, 0)', 'none']); assert.ok(data.menu[2] >= 44);
      assert.deepEqual(data.filters, ['rgba(0, 0, 0, 0)', 'none']); assert.equal(data.before, true);
    });
    await check('single turtles update across pages, unchanged rows and all financial and reminder records are preserved', async () => {
      await open(); await field('single-0').fill('70.25'); await field('single-0', 'carapaceLength').fill('7.05'); await field('single-1').fill('80');
      const dashboardScroll = await page.evaluate(() => edgeBackSnapshots.find(snapshot => snapshot.page === 'home')?.scrollY || 0);
      assert.ok(await page.locator('[data-bulk-revert="single-0"]').evaluate(button => button.getBoundingClientRect().height >= 44), 'Undo keeps a full touch target');
      await page.locator('[data-bulk-page="1"]').click();
      assert.equal(await page.locator('[data-bulk-row="batch-0"] input').count(), 0);
      await field('single-31').fill('90'); await page.locator('[data-bulk-page="0"]').click();
      assert.equal(await field('single-0').inputValue(), '70.25');
      await page.locator('[data-bulk-save]').click();
      const data = await page.evaluate(() => ({ turtles: state.turtles, ledger: state.ledgerRecords, memos: state.memos,
        stored: JSON.parse(localStorage.getItem(STORAGE)).turtles, changes: bulkMeasurementView.entries.size }));
      for (const id of ['single-0', 'single-1', 'single-31']) assert.equal(data.turtles.find(t => t.id === id).measureHistory.length, 1);
      assert.equal(data.turtles.find(t => t.id === 'single-0').carapaceLength, 7.05);
      assert.equal(data.stored.find(t => t.id === 'single-0').weight, 70.25);
      for (const t of data.turtles) { assert.equal(t.price, t.batchId ? 100 : 2710); if (!['single-0', 'single-1', 'single-31'].includes(t.id)) assert.equal(t.measureHistory.length, 0); }
      assert.equal(data.ledger.length, 1); assert.equal(data.ledger[0].amount, 2710); assert.equal(data.memos.length, 1); assert.equal(data.memos[0].dueDate, '2026-12-01'); assert.equal(data.changes, 0);
      assert.equal(await page.evaluate(() => state.page), 'home', 'Successful saves return to the dashboard');
      assert.match(await page.locator('[data-view-turtle="single-0"]').innerText(), /70\.25g/);
      assert.ok(Math.abs(await page.evaluate(() => pageScrollY()) - dashboardScroll) < 2, 'Dashboard scroll position is restored after saving');
      assert.equal(await page.evaluate(() => edgeBackSnapshots.length), 0, 'Completed editor is removed from back navigation');
      await open();
      assert.equal(await page.locator('[data-bulk-save]').isDisabled(), true);
    });
    await check('only single archives with a valid existing measurement appear; unmeasured hatchlings and batches do not affect counts or search', async () => {
      await page.evaluate(() => {
        state.turtles = state.turtles.map(t => t.id === 'single-0' ? { ...t, weight: '', carapaceLength: null, sourceBreedingId: 'hatch-test' }
          : t.id === 'single-1' ? { ...t, weight: '0', carapaceLength: 0 }
          : t.id === 'single-2' ? { ...t, weight: 40, carapaceLength: '' }
          : t.id === 'single-3' ? { ...t, weight: '', carapaceLength: '4.5', sourceBreedingId: 'hatch-test' }
          : t.id === 'single-4' ? { ...t, weight: 'invalid', carapaceLength: -1 }
          : t.batchId ? { ...t, weight: 55, carapaceLength: 5 } : t);
        render();
      });
      const before = await page.evaluate(() => JSON.stringify(state.turtles));
      await open();
      assert.match(await page.locator('.bulk-measure-list-count').innerText(), /共 32 条/);
      for (const id of ['single-0', 'single-1', 'single-4', 'batch-0', 'batch-1']) assert.equal(await page.locator(`[data-bulk-row="${id}"]`).count(), 0);
      assert.equal(await field('single-2').inputValue(), '40');
      assert.equal(await field('single-3', 'carapaceLength').inputValue(), '4.5');
      await page.locator('[data-bulk-page="1"]').click();
      assert.equal(await page.locator('[data-bulk-row]').count(), 2);
      await page.locator('[data-bulk-search]').fill('T000');
      assert.equal(await page.locator('[data-bulk-row]').count(), 0);
      assert.equal(await page.locator('[data-bulk-save]').isDisabled(), true);
      await page.locator('[data-bulk-search]').fill('新到幼龟');
      assert.equal(await page.locator('[data-bulk-row]').count(), 0);
      assert.equal(await page.evaluate(() => JSON.stringify(state.turtles)), before);
      await page.evaluate(() => { state.turtles = state.turtles.filter(t => ['single-0', 'single-1', 'batch-0'].includes(t.id)); render(); });
      assert.match(await page.locator('.empty').innerText(), /没有可批量更新/);
      assert.equal(await page.locator('[data-bulk-field]').count(), 0);
      await page.setViewportSize({ width: 280, height: 844 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Filtered empty state fits a narrow phone');
      await page.setViewportSize({ width: 390, height: 844 });
    });
    await check('search does not move the focused search node or lose offscreen edits; Enter does not implicitly save', async () => {
      await open(); await field('single-0').fill('72');
      await page.locator('[data-bulk-search]').fill('T031');
      await field('single-31').fill('91'); await field('single-31').press('Enter');
      assert.equal(await page.evaluate(() => state.turtles.some(t => t.measureHistory.length)), false);
      await page.locator('[data-bulk-search]').fill('T000'); assert.equal(await field('single-0').inputValue(), '72');
      await page.locator('[data-bulk-save]').click();
      assert.equal(await page.evaluate(() => state.turtles.filter(t => t.measureHistory.length).length), 2);
    });
    await check('unchanged equivalent numbers do not create history and blank/zero changes do not save any turtle', async () => {
      await open(); await field('single-0').fill('65.80'); assert.equal(await page.locator('[data-bulk-save]').isDisabled(), true);
      await field('single-0').fill('0'); await field('single-1').fill('90'); await page.locator('[data-bulk-save]').click();
      assert.equal(await page.evaluate(() => state.turtles.some(t => t.measureHistory.length)), false);
      await field('single-0').fill(''); await page.locator('[data-bulk-save]').click();
      assert.equal(await page.evaluate(() => state.turtles.find(t => t.id === 'single-1').weight), 65.8);
    });
    await check('concurrent measurement changes fail the whole save, undo refreshes that row, and unrelated metadata survives', async () => {
      await open(); await field('single-0').fill('75'); await field('single-1').fill('85');
      await page.evaluate(() => setState({ turtles: state.turtles.map(t => t.id === 'single-0' ? { ...t, weight: 66, note: '另一设备的新备注' } : t) }, { skipSave: true }));
      await field('single-0').fill('65.8'); await field('single-0').fill('75'); await page.locator('[data-bulk-save]').click();
      assert.equal(await page.evaluate(() => state.turtles.some(t => t.measureHistory.length)), false);
      assert.equal(await page.evaluate(() => state.turtles[0].weight), 66);
      await page.locator('[data-bulk-revert="single-0"]').click(); assert.equal(await field('single-0').inputValue(), '66');
      await page.locator('[data-bulk-save]').click();
      assert.equal(await page.evaluate(() => state.turtles[0].note), '另一设备的新备注');
      assert.equal(await page.evaluate(() => state.turtles.find(t => t.id === 'single-1').weight), 85);
    });
    await check('historical measurement is dated correctly and does not replace a later current measurement', async () => {
      await open(); await page.locator('[data-bulk-date]').fill('2026-11-02'); await field('single-0').fill('60'); await page.locator('[data-bulk-save]').click();
      const t = await page.evaluate(() => state.turtles[0]);
      assert.equal(t.weight, 65.8); assert.equal(t.measureHistory.find(r => r.recordDate === '2026-11-02').newSnapshot.weight, 60);
      assert.equal(t.historyIncludesInitial, true);
    });
    await check('removed or duplicate internal identities cannot partially overwrite other archives', async () => {
      await open(); await field('single-0').fill('76'); await field('single-1').fill('86');
      await page.evaluate(() => { state.turtles = [...state.turtles, { ...state.turtles[0], code: '重复编号的另一份档案' }]; });
      await page.locator('[data-bulk-save]').click();
      assert.equal(await page.evaluate(() => state.turtles.some(t => t.measureHistory.length)), false);
      await page.evaluate(() => { state.turtles = state.turtles.filter(t => t.id !== 'single-0'); });
      await page.locator('[data-bulk-save]').click();
      assert.equal(await page.evaluate(() => state.turtles.find(t => t.id === 'single-1').weight), 65.8);
    });
    await check('local storage failure retains pending changes and retry does not duplicate growth records', async () => {
      await open(); await field('single-0').fill('73');
      await page.evaluate(() => { writeLocalBackup = () => { throw Error('Synthetic full storage'); }; });
      await page.locator('[data-bulk-save]').click();
      assert.equal(await page.locator('[data-bulk-save]').innerText(), '重试保存'); assert.equal(await field('single-0').isDisabled(), true);
      assert.equal(await page.evaluate(() => state.page), 'bulkMeasurements', 'Failed saves keep the retry page open');
      assert.equal(await page.evaluate(() => state.turtles[0].measureHistory.length), 1);
      await page.evaluate(() => { writeLocalBackup = bulkOriginalWrite; }); await page.locator('[data-bulk-save]').click();
      const data = await page.evaluate(() => ({ count: state.turtles[0].measureHistory.length, stored: JSON.parse(localStorage.getItem(STORAGE)).turtles[0].weight, failed: localBackupFailed }));
      assert.deepEqual(data, { count: 1, stored: 73, failed: false });
      assert.equal(await page.evaluate(() => state.page), 'home', 'A successful retry also returns to the dashboard');
    });
    await check('canceled return keeps drafts; account switches cannot submit a previous owner draft', async () => {
      await open(); await field('single-0').fill('74');
      page.once('dialog', d => d.dismiss()); await page.locator('[data-back]').click();
      assert.equal(await page.evaluate(() => state.page), 'bulkMeasurements'); assert.equal(await field('single-0').inputValue(), '74');
      await page.evaluate(() => setState({ loggedInPhone: '13900000002', turtles: [] }, { skipSave: true, cloudSnapshot: true }));
      assert.equal(await page.locator('[data-bulk-save]').isDisabled(), true);
      assert.equal(await page.locator('[data-bulk-field]').count(), 0);
    });
    await check('discarded drafts do not return in a cached page and price privacy changes invalidate old dashboard snapshots', async () => {
      await open(); await field('single-0').fill('99');
      page.once('dialog', d => d.accept()); await page.locator('[data-account-save-status]').click();
      await page.locator('[data-back]').click();
      assert.equal(await field('single-0').inputValue(), '65.8');
      await page.locator('[data-toggle-archive-prices]').click();
      await page.locator('[data-back]').click();
      assert.doesNotMatch(await page.locator('.home-archive-section .turtle-price-amount').first().innerText(), /2710|2,710/);
      await page.locator('[data-toggle-archive-prices]').click();
      assert.match(await page.locator('.home-archive-section .turtle-price-amount').first().innerText(), /2,?710/);
    });
    await check('invalid future dates preserve drafts and lower measurement fields center above the keyboard with a fixed save action', async () => {
      await open(); await field('single-0').fill('78'); await page.locator('[data-bulk-date]').fill('2026-11-30');
      await page.locator('[data-bulk-save]').click();
      assert.equal(await page.evaluate(() => state.turtles[0].measureHistory.length), 0);
      assert.equal(await field('single-0').inputValue(), '78');
      await page.locator('[data-bulk-date]').fill('2026-11-29');
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      const result = await page.evaluate(async () => {
        const html = document.documentElement, alreadyFixed = html.classList.contains('ios-tab-scroll');
        html.classList.add('ios-tab-scroll');
        const main = document.querySelector('.bulk-measure-page'), input = document.querySelector('[data-bulk-id="single-10"][data-bulk-field="weight"]');
        document.activeElement?.blur(); main.scrollTop = 0;
        Object.defineProperty(visualViewport, 'height', { configurable: true, get: () => 450 });
        visualViewport.dispatchEvent(new Event('resize'));
        input.focus({ preventScroll: true });
        for (let i = 0; i < 26; i++) await new Promise(resolve => requestAnimationFrame(resolve));
        const box = input.getBoundingClientRect(), header = document.querySelector('.bulk-measure-topbar').getBoundingClientRect();
        const save = document.querySelector('[data-bulk-save]').getBoundingClientRect();
        const result = { center: (box.top + box.bottom) / 2, target: (Math.max(12, header.bottom + 12) + 438) / 2, headerTop: header.top, saveBottom: save.bottom, scroll: main.scrollTop };
        input.blur(); delete visualViewport.height; visualViewport.dispatchEvent(new Event('resize'));
        if (!alreadyFixed) html.classList.remove('ios-tab-scroll');
        return result;
      });
      assert.ok(Math.abs(result.center - result.target) < 4, JSON.stringify(result));
      assert.ok(result.headerTop >= -1 && result.saveBottom < 450 && result.scroll > 0, JSON.stringify(result));
      await page.emulateMedia({ reducedMotion: 'reduce' });
    });
    await check('price masking applies to the new page and both themes stay within phone/tablet widths', async () => {
      await page.locator('[data-toggle-archive-prices]').click(); await open();
      assert.doesNotMatch(await page.locator('.bulk-measure-price').first().innerText(), /2710|2,710/);
      fs.mkdirSync(path.join(root, 'output/bulk-measurements'), { recursive: true });
      for (const width of [280, 390, 430, 720, 1024]) for (const theme of ['teal', 'dark']) {
        await page.setViewportSize({ width, height: 844 });
        await page.evaluate(theme => { state.themeColor = theme; render(); }, theme);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${width}/${theme} fits viewport`);
        assert.equal(await page.locator('.bottom-nav [aria-current="page"]').getAttribute('data-page'), 'home');
        assert.ok(await page.locator('[data-bulk-save]').evaluate(button => { const range = document.createRange(); range.selectNodeContents(button); return range.getClientRects().length === 1; }), 'Header save remains on one line');
        if (width === 390) await page.screenshot({ path: path.join(root, 'output/bulk-measurements', `${engine}-${theme}.png`) });
      }
    });
    assert.deepEqual(errors, []);
    recordResult(root, 'bulk-measurements.json', { platform, outcomes });
    console.log(JSON.stringify({ platform, engine, outcomes }, null, 2));
    assert.ok(outcomes.every(item => item.pass), 'Bulk measurement regression cases');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
