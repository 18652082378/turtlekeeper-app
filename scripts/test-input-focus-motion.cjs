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
  let activePage;
  try {
    for (const width of [280, 390, 720]) {
      const page = await browser.newPage({ viewport: { width, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'no-preference' });
      activePage = page;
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
        const settleTimings = [];
        const focusEvents = [];
        for (const name of ['focusin', 'focusout']) document.addEventListener(name, event => focusEvents.push({ type: name, target: event.target.name || event.target.id, active: document.activeElement?.name || document.activeElement?.id, at: performance.now() }), true);
        const waitCentered = async (field, target) => {
          const start = performance.now();
          for (;;) {
            await frame();
            if (Math.abs(center(field) - target()) < 2 && !mobileInputFocus?.moving) {
              settleTimings.push(performance.now() - start); return;
            }
            if (performance.now() - start > 400) throw Error('focus did not center within its bounded animation: ' + JSON.stringify({ phase: settleTimings.length, events: focusEvents, field: field.name || field.id, actual: center(field), target: target(), pointer: mobileInputPointerActive, classes: html.className, covered: html.style.getPropertyValue('--forum-keyboard-bottom'), height: innerHeight, viewport: viewport.height, active: document.activeElement?.name || document.activeElement?.id, focus: mobileInputFocus && { field: mobileInputFocus.field.name || mobileInputFocus.field.id, progress: mobileInputFocus.progress, moving: mobileInputFocus.moving, age: performance.now() - mobileInputFocus.started, remaining: mobileInputFocus.until - performance.now() }, main: $app.querySelector('main')?.getBoundingClientRect().toJSON() }));
          }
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
        await waitCentered(input, () => visibleCenter(450));
        const settled = { center: center(input), target: visibleCenter(450), scroll: main.scrollTop, headerTop: $app.querySelector('.topbar').getBoundingClientRect().top };
        // Switch while another move is in flight: only the latest field wins.
        const note = document.querySelector('#ledgerForm textarea[name="note"]');
        note.focus({ preventScroll: true }); await frame(); input.focus({ preventScroll: true }); await waitCentered(input, () => visibleCenter(450));
        const switched = { center: center(input), target: visibleCenter(450), active: document.activeElement === input };
        // The last field also has enough trailing scroll range to center.
        note.focus({ preventScroll: true }); await waitCentered(note, () => visibleCenter(450));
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
        const field = document.querySelector('#dialog-last'); field.focus({ preventScroll: true }); keyboard(450);
        await waitCentered(field, () => {
          const rect = field.closest('[role="dialog"]').getBoundingClientRect();
          return (Math.max(12, rect.top + 8) + Math.min(438, rect.bottom - 8)) / 2;
        });
        const rect = document.querySelector('.content-report-dialog').getBoundingClientRect();
        const dialog = { center: center(field), top: Math.max(12, rect.top + 8), bottom: Math.min(438, rect.bottom - 8), pageBefore, pageAfter: document.scrollingElement.scrollTop };
        // WebKit exposes integral scrollTop values. A tiny first-frame step can
        // round to zero while the field is still visibly short of its target.
        // Reproduce that geometry without depending on the host's refresh rate.
        const scroller = field.closest('[role="dialog"]');
        const target = (dialog.top + dialog.bottom) / 2;
        scroller.scrollTop += center(field) - target - 8;
        trackMobileInput(null); trackMobileInput(field);
        const beforeTinyStep = scroller.scrollTop;
        scrollFocusedInput(field, scroller, dialog.top, dialog.bottom, .001);
        const tinyStep = { before: beforeTinyStep, after: scroller.scrollTop, moving: mobileInputFocus.moving, error: center(field) - target };
        viewport.dispatchEvent(new Event('resize')); await waitCentered(field, () => target);
        const recovered = { center: center(field), target, pageAfter: document.scrollingElement.scrollTop };
        // Pressing a control takes priority over the previous field's motion.
        // Keep the padding too: removing it between down and up can clamp the
        // scroll position and move the intended checkbox away from the pointer.
        const control = document.createElement('input'); control.type = 'checkbox';
        scroller.append(control);
        trackMobileInput(null); trackMobileInput(field);
        scroller.scrollTop = scroller.scrollHeight;
        control.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 1 }));
        control.focus({ preventScroll: true });
        const pressedAt = control.getBoundingClientRect().top;
        await frames(4);
        const pressed = { top: control.getBoundingClientRect().top, before: pressedAt, stopped: mobileInputFocus === null };
        control.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 }));
        control.click(); await frames(3);
        pressed.checked = control.checked;
        return { first, trace, settleTimings, settled, switched, last, manual, cleared, dialog, tinyStep, recovered, pressed };
      });
      results.push({ width, ...result });
      assert.ok(result.first.moved > 1, JSON.stringify(result));
      for (const stage of [result.settled, result.switched, result.last]) assert.ok(Math.abs(stage.center - stage.target) < 4, JSON.stringify(result));
      assert.ok(result.settled.headerTop >= -1, JSON.stringify(result));
      assert.equal(result.switched.active, true);
      assert.equal(result.manual, 50);
      assert.equal(result.cleared, true);
      assert.ok(Math.abs(result.dialog.center - (result.dialog.top + result.dialog.bottom) / 2) < 4, JSON.stringify(result));
      assert.equal(result.dialog.pageBefore, result.dialog.pageAfter);
      assert.equal(result.tinyStep.before, result.tinyStep.after, 'fixture must exercise a rounded-away scroll step');
      assert.ok(result.tinyStep.error > 4, JSON.stringify(result));
      assert.equal(result.tinyStep.moving, true, 'rounded-away scroll must keep the next animation frame scheduled');
      assert.ok(Math.abs(result.recovered.center - result.recovered.target) < 4, JSON.stringify(result));
      assert.equal(result.dialog.pageBefore, result.recovered.pageAfter);
      assert.equal(result.pressed.stopped, true, 'press must immediately cancel the previous field motion');
      assert.equal(result.pressed.top, result.pressed.before, 'pressed control must not move before release');
      assert.equal(result.pressed.checked, true);
      if (process.env.REQUIRE_INPUT_TIMING === '1') assert.ok(result.settleTimings.every(ms => ms <= 400), 'focus motion exceeded 400ms: ' + JSON.stringify(result.settleTimings));
      assert.deepEqual(errors, []);
      await page.close();
      activePage = null;
    }
    recordResult(root, 'input-focus-motion.json', { status: 'passed', timingRequired: process.env.REQUIRE_INPUT_TIMING === '1', results });
    console.log(`PASS ${engine}: movement in first two frames, keyboard animation tracking, centered purchase fields and last field, rapid switching, gesture cancellation, fixed headers and dialog isolation at 280/390/720px`);
  } catch (error) {
    recordResult(root, 'input-focus-motion.json', { status: 'failed', results, error: { message: error.message, stack: error.stack } });
    if (activePage) await activePage.screenshot({ path: path.join(root, 'output', `input-focus-motion-${engine}-failure.png`) }).catch(() => {});
    throw error;
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exitCode = 1; });
