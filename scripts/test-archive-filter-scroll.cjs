'use strict';
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { launchBrowser, engine } = require('./browser-test-engine.cjs');
const fixture = require('./ui-audit-fixture.cjs');
const root = path.resolve(process.env.LAYOUT_TEST_ROOT || path.join(__dirname, '..'));
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg' };
(async () => {
  const browser = await launchBrowser();
  const checks = [];
  fs.mkdirSync(path.join(root, 'output'), { recursive: true });
  try {
    for (const platform of ['ios', 'android', 'web']) {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
      await context.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin !== 'https://filter-scroll.test') return route.abort();
        if (url.pathname.startsWith('/api/')) return route.fulfill({ status: 503, json: { ok: false } });
        if (url.pathname.endsWith('/config.js')) return route.fulfill({ contentType: 'text/javascript', body: 'window.TURTLE_API_BASE_URL="";' });
        const file = path.resolve(root, '.' + (url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)));
        if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({ status: 404 });
        return route.fulfill({ body: fs.readFileSync(file), contentType: mime[path.extname(file)] || 'application/octet-stream' });
      });
      await context.addInitScript(platform => {
        window.Capacitor = { getPlatform: () => platform, isNativePlatform: () => platform !== 'web', Plugins: {
          App: { getInfo: async () => ({ build: '147' }), getLaunchUrl: async () => ({}), addListener: async () => ({ remove() {} }) }
        } };
      }, platform);
      const page = await context.newPage();
      const errors = []; page.on('pageerror', error => errors.push(error.message));
      await page.goto('https://filter-scroll.test/?skipIntro=1');
      await page.evaluate(() => { window.dismissTradeIntro?.(); window.TurtleReleaseNotes?.cancel(); });
      for (const width of [320, 390, 430]) for (const theme of ['teal', 'dark']) {
        await page.setViewportSize({ width, height: 844 });
        await page.evaluate(({ seed, theme }) => {
          const sample = seed.turtles[0];
          state = { ...initialState, ...emptyAccountData(), ...seed, page: 'home', cloudToken: '', policyConsentRequired: false,
            themeColor: theme, turtleFilter: 'all', turtleSort: 'default',
            turtles: Array.from({ length: 60 }, (_, i) => ({ ...sample, id: `scroll-${i}`, code: `S${i}`, batchId: '', status: '正常饲养' })) };
          forceUpdateState = { required: false }; pendingPageEnterMotion = false; render(); scrollPageTo(0, 0);
        }, { seed: fixture(), theme });
        const read = () => page.evaluate(() => {
          const rect = selector => { const r = document.querySelector(selector).getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; };
          return { scroll: pageScrollY(), dock: rect('.home-archive-section .filter-dock'), row: rect('.home-archive-section .turtle-row'),
            topbar: rect('#app > .topbar'), nav: rect('#app > .bottom-nav'),
            position: getComputedStyle(document.querySelector('.home-archive-section .filter-dock')).position };
        });
        const before = await read();
        assert.equal(before.position, 'static', `${platform}/${width}/${theme}: filter must not float over archives`);
        for (const y of [200, 500, 900, 200, 0]) {
          await page.evaluate(y => scrollPageTo(0, y), y);
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          const after = await read();
          assert.ok(Math.abs(after.dock.top + after.scroll - before.dock.top) < 2, 'filter follows content without sticky offset');
          assert.ok(Math.abs((after.row.top - after.dock.bottom) - (before.row.top - before.dock.bottom)) < 2, 'filter never crosses archive cards');
          for (const key of ['topbar', 'nav']) assert.ok(Math.abs(after[key].top - before[key].top) < 2, key + ' stays fixed');
        }
        await page.locator('[data-sort-turtles]').selectOption('valueAsc');
        assert.equal(await page.locator('[data-toggle-turtle-value-sort]').count(), 1);
        await page.locator('[data-toggle-turtle-value-sort]').click();
        assert.equal(await page.evaluate(() => state.turtleSort), 'valueDesc');
        const species = await page.locator('[data-filter-species] option').nth(1).getAttribute('value');
        await page.locator('[data-filter-species]').selectOption(species);
        assert.equal(await page.evaluate(() => sortedTurtles().length), 60);
        await page.locator('[data-filter-species]').selectOption('all');
        await page.evaluate(() => scrollPageTo(0, 650));
        if (platform === 'ios' && width === 390 && theme === 'dark') await page.screenshot({ path: path.join(root, 'output', `archive-filter-fixed-${engine}.png`) });
        checks.push({ platform, width, theme });
      }
      assert.deepEqual(errors, []); await context.close();
    }
    fs.writeFileSync(path.join(root, 'output', `archive-filter-scroll-${engine}.json`), JSON.stringify({ engine, root, nativeDevice: false, checks }, null, 2));
    console.log(`PASS ${engine}: ${checks.length} filter scroll cases; no floating overlap; stationary navigation; sorting and filtering work.`);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
