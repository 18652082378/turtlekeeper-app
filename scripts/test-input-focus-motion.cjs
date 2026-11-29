'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { launchBrowser, engine, recordResult } = require('./browser-test-engine.cjs');
const root = path.resolve(__dirname, '..');
const platform = process.env.MOBILE_UI_PLATFORM || '';
const assetRoot = platform === 'ios' ? path.join(root, 'ios/App/App/public') : platform === 'android' ? path.join(root, 'android/app/src/main/assets/public') : root;
const origin = 'https://focus-motion.test';
(async () => {
  const browser = await launchBrowser();
  const results = [];
  try {
    for (const width of [280, 390, 720]) {
      const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'no-preference' });
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort();
        if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { ok: true } });
        const file = path.resolve(assetRoot, '.' + (url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)));
        if (!file.startsWith(assetRoot + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({ status: 404 });
        const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
        return route.fulfill({ contentType: types[path.extname(file)] || 'application/octet-stream', body: fs.readFileSync(file) });
      });
      await page.goto(origin + '/?skipIntro=1');
      const result = await page.evaluate(async () => {
        dismissTradeIntro?.(); TurtleReleaseNotes?.cancel();
        const html = document.documentElement, viewport = visualViewport;
        const frame = () => new Promise(r => requestAnimationFrame(r));
        const frames = async n => { for (let i = 0; i < n; i++) await frame(); };
        function keyboard(height) {
          for (const [name, value] of Object.entries({ height, scale: 1, offsetTop: 0 })) Object.defineProperty(viewport, name, { configurable: true, get: () => value });
          viewport.dispatchEvent(new Event('resize'));
        }
        const center = input => { const r = input.getBoundingClientRect(); return (r.top + r.bottom) / 2; };
        const visibleCenter = height => {
          const top = Math.max(12, $app.querySelector('.topbar').getBoundingClientRect().bottom + 12);
          return (top + height - 12) / 2;
        };
        // Actual purchase form from the reported recording, with normal motion.
        setState({ page: 'ledger', ledgerDraftType: 'purchase', ledgerDraftForm: {} }, { skipSave: true });
        html.classList.add('ios-tab-scroll');
        keyboard(844); await frames(2);
        const input = document.querySelector('#ledgerForm input[name="weight"]');
        if (!input) throw Error('purchase weight field missing');
        const main = $app.querySelector('main'); main.scrollTop = 0;
        const initial = main.scrollTop, start = performance.now();
        input.focus({ preventScroll: true });
        await frame(); await frame();
        const first = { moved: main.scrollTop - initial, ms: performance.now() - start };
        // Intermediate keyboard sizes must retarget the same animation, without
        // waiting for keyboardDidShow or restarting a 400ms debounce.
        const trace = [];
        for (const height of [720, 610, 500, 450]) {
          keyboard(height); await frames(2);
          trace.push({ height, position: main.scrollTop });
        }
        await frames(18);
        const settled = { center: center(input), target: visibleCenter(450), scroll: main.scrollTop, headerTop: $app.querySelector('.topbar').getBoundingClientRect().top };
        // Switch while another move is in flight: only the latest field wins.
        const note = document.querySelector('#ledgerForm textarea[name="note"]');
        note.focus({ preventScroll: true }); await frame(); input.focus({ preventScroll: true }); await frames(20);
        const switched = { center: center(input), target: visibleCenter(450), active: document.activeElement === input };
        // The last field also has enough trailing scroll range to center.
        note.focus({ preventScroll: true }); await frames(20);
        const last = { center: center(note), target: visibleCenter(450) };
        // A deliberate drag cancels any remaining automatic movement.
        input.focus({ preventScroll: true }); await frames(2);
        const gesture = new Event('touchmove', { bubbles: true });
        Object.defineProperty(gesture, 'touches', { value: [{ identifier: 1, target: input, clientX: 100, clientY: 200 }] });
        document.dispatchEvent(gesture);
        main.scrollTop = 50; viewport.dispatchEvent(new Event('scroll')); await frames(28);
        const manual = main.scrollTop;
        input.blur(); keyboard(844); await frames(7);
        const cleared = !$app.querySelector('[data-input-focus-space]');
        // A fixed overlay must center internally, without scrolling the page.
        html.classList.remove('ios-tab-scroll');
        $app.innerHTML = '<main style="min-height:1600px"></main><div class="content-report-overlay"><section class="content-report-dialog" role="dialog"><div style="height:650px"></div><input id="dialog-last"></section></div>';
        document.body.classList.add('content-report-open');
        const pageBefore = document.scrollingElement.scrollTop;
        const field = document.querySelector('#dialog-last'); field.focus({ preventScroll: true }); keyboard(450); await frames(24);
        const rect = document.querySelector('.content-report-dialog').getBoundingClientRect();
        const dialog = { center: center(field), top: Math.max(12, rect.top + 8), bottom: Math.min(438, rect.bottom - 8), pageBefore, pageAfter: document.scrollingElement.scrollTop };
        return { first, trace, settled, switched, last, manual, cleared, dialog };
      });
      assert.ok(result.first.moved > 1, JSON.stringify(result));
      for (const stage of [result.settled, result.switched, result.last]) assert.ok(Math.abs(stage.center - stage.target) < 4, JSON.stringify(result));
      assert.ok(result.settled.headerTop >= -1, JSON.stringify(result));
      assert.equal(result.switched.active, true);
      assert.equal(result.manual, 50);
      assert.equal(result.cleared, true);
      assert.ok(Math.abs(result.dialog.center - (result.dialog.top + result.dialog.bottom) / 2) < 4, JSON.stringify(result));
      assert.equal(result.dialog.pageBefore, result.dialog.pageAfter);
      assert.deepEqual(errors, []);
      results.push({ width, ...result });
      await page.close();
    }
    recordResult(root, 'input-focus-motion.json', { results });
    console.log(`PASS ${engine}: movement in first two frames, keyboard animation tracking, centered purchase fields and last field, rapid switching, gesture cancellation, fixed headers and dialog isolation at 280/390/720px`);
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
