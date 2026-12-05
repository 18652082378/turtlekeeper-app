'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const { launchBrowser, engine, recordResult } = require('./browser-test-engine.cjs');
const root = path.resolve(__dirname, '..');
const platform = process.env.MOBILE_UI_PLATFORM || 'ios';
const assets = process.env.MOBILE_UI_PLATFORM ? path.join(root, platform === 'ios' ? 'ios/App/App/public' : 'android/app/src/main/assets/public') : root;
const origin = 'https://native-input.test';
(async () => {
  const browser = await launchBrowser();
  const results = [];
  let page;
  try {
    for (const width of [280, 390, 720]) {
      const context = await browser.newContext({ viewport: { width, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'no-preference' });
      await context.addInitScript(platform => {
        window.keyboardCalls = [];
        const Keyboard = { setScroll: async options => keyboardCalls.push(options), addListener: async () => ({ remove() {} }) };
        const App = { addListener: async () => ({ remove() {} }), exitApp: async () => {} };
        const TurtleAndroidWindow = { addListener: async () => ({ remove() {} }), setTheme: async () => {} };
        window.Capacitor = { getPlatform: () => platform, isNativePlatform: () => true,
          isPluginAvailable: name => name === 'Keyboard' || name === 'App' || (platform === 'ios' && name === 'TurtleEdgeBack'),
          Plugins: { Keyboard, App, TurtleAndroidWindow }, registerPlugin: name => ({ Keyboard, App, TurtleAndroidWindow }[name] || {}) };
      }, platform);
      page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin !== origin || url.pathname.startsWith('/api/')) return route.fulfill({ json: { ok: true, items: [], listings: [], posts: [], messages: [], friends: [] } });
        const file = path.resolve(assets, '.' + (url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)));
        if (!file.startsWith(assets + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({ status: 404 });
        const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
        return route.fulfill({ body: fs.readFileSync(file), contentType: mime[path.extname(file)] || 'application/octet-stream' });
      });
      await page.goto(origin + '/?skipIntro=1');
      await page.evaluate(() => {
        dismissTradeIntro?.(); TurtleReleaseNotes?.cancel();
        state = { ...initialState, ...emptyAccountData(), page: 'add', archivePurchaseMode: 'single', policyConsentRequired: false };
        forceUpdateState = { required: false }; pendingPageEnterMotion = false; render();
      });
      const layout = await page.evaluate(() => ({
        rootRange: document.scrollingElement.scrollHeight - document.scrollingElement.clientHeight,
        inner: Boolean(iosTabScroller()), calls: keyboardCalls,
        header: document.querySelector('.topbar').getBoundingClientRect().top
      }));
      const redundantStorageReads = await page.evaluate(() => {
        window.TurtleEmotePicker.sync();
        const read = Storage.prototype.getItem;
        let count = 0;
        Storage.prototype.getItem = function(key) {
          if (String(key).startsWith('turtle-emotes-recent-v1:')) count++;
          return read.call(this, key);
        };
        try { for (let i = 0; i < 60; i++) window.TurtleEmotePicker.sync(); }
        finally { Storage.prototype.getItem = read; }
        return count;
      });
      assert.equal(redundantStorageReads, 0, 'keyboard animation must not reload emote storage on every frame outside a composer');
      if (platform === 'ios') {
        assert.equal(layout.rootRange, 0, 'native archive form must not share WebKit root scrolling with the keyboard');
        assert.equal(layout.inner, true);
        assert.equal(layout.calls.at(-1)?.isDisabled, true, 'native root scroll must be disabled while content owns scrolling');
      } else {
        assert.equal(layout.inner, false, 'Android keeps its existing native resize and document scroll');
      }
      const trace = await page.evaluate(async platform => {
        const viewport = visualViewport, main = iosTabScroller() || document.scrollingElement;
        const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
        const frames = async count => { for (let i = 0; i < count; i++) await frame(); };
        const sample = () => ({ root: window.scrollY, header: document.querySelector('.topbar').getBoundingClientRect().top,
          scroll: main.scrollTop, field: document.activeElement?.getBoundingClientRect().top });
        const keyboard = (height, offsetTop = 0) => {
          for (const [name, value] of Object.entries({ height, offsetTop, scale: 1 })) Object.defineProperty(viewport, name, { configurable: true, get: () => value });
          viewport.dispatchEvent(new Event('resize'));
        };
        const weight = document.querySelector('#turtleForm [name="weight"]');
        const length = document.querySelector('#turtleForm [name="carapaceLength"]');
        const settled = async field => {
          const start = performance.now();
          const initialScroll = main.scrollTop;
          const initialKeyboard = parseFloat(document.documentElement.style.getPropertyValue('--forum-keyboard-bottom')) / 394 || 0;
          const initialBox = field.getBoundingClientRect();
          const targetCenter = (document.querySelector('.topbar').getBoundingClientRect().bottom + 12 + 438) / 2;
          const finalScroll = initialScroll + (initialBox.top + initialBox.bottom) / 2 - targetCenter;
          for (;;) {
            await frame();
            if (platform === 'ios' && mobileIOSKeyboardMotion && Math.abs(finalScroll - initialScroll) > 20) {
              const keyboardProgress = parseFloat(document.documentElement.style.getPropertyValue('--forum-keyboard-bottom')) / 394;
              const fieldProgress = (main.scrollTop - initialScroll) / (finalScroll - initialScroll);
              const remainingKeyboard = (keyboardProgress - initialKeyboard) / Math.max(.0001, 1 - initialKeyboard);
              if (remainingKeyboard > .15 && remainingKeyboard < .85 && Math.abs(fieldProgress - remainingKeyboard) > .18)
                throw Error('field animation must follow the native keyboard clock, not finish early on an independent duration');
            }
            const box = field.getBoundingClientRect();
            const target = (document.querySelector('.topbar').getBoundingClientRect().bottom + 12 + 438) / 2;
            if (Math.abs((box.top + box.bottom) / 2 - target) < 2 && !mobileIOSKeyboardMotion && !mobileInputFocus?.moving) return performance.now() - start;
            if (performance.now() - start > 500) throw Error('input did not finish its keyboard/focus animation within 500ms');
          }
        };
        weight.focus({ preventScroll: true });
        const beforeKeyboard = main.scrollTop;
        await frames(2);
        if (platform === 'ios' && main.scrollTop !== beforeKeyboard) throw Error('first focus moved toward the full-screen center before keyboard geometry arrived');
        window.dispatchEvent(new CustomEvent('keyboardWillShow', { detail: { keyboardHeight: 394 } }));
        window.dispatchEvent(new CustomEvent('turtle-native-keyboard-frame', { detail: { height: 394, duration: .25, curve: 0, startedAt: Date.now() } }));
        if (platform === 'ios') await settled(weight); else await frames(20);
        if (platform === 'ios') {
          weight.blur();
          window.dispatchEvent(new CustomEvent('turtle-native-keyboard-frame', { detail: { height: 0, duration: 0, startedAt: Date.now() } }));
          await frames(2);
          weight.focus({ preventScroll: true });
          window.dispatchEvent(new CustomEvent('turtle-native-keyboard-frame', { detail: { height: 394, duration: .25, curve: 0, startedAt: Date.now() } }));
          await frames(2);
          length.focus({ preventScroll: true });
          await settled(length);
          weight.focus({ preventScroll: true });
          await settled(weight);
        }
        const nativeOnlyField = weight.getBoundingClientRect();
        const nativeOnlyError = Math.abs((nativeOnlyField.top + nativeOnlyField.bottom) / 2 - (document.querySelector('.topbar').getBoundingClientRect().bottom + 12 + 438) / 2);
        if (platform === 'ios' && nativeOnlyError >= 4) throw Error('native keyboard geometry must work before visualViewport updates: ' + nativeOnlyError);
        const motion = [];
        for (const height of [790, 700, 600, 510, 450]) { keyboard(height); await frames(2); motion.push(sample()); }
        await frames(20);
        if (platform === 'ios') {
          const stable = sample().field;
          // WKWebView may report a stale or panned visual viewport after the
          // native keyboard frame has already settled. It must not recenter us.
          for (const [height, pan] of [[280, 0], [330, 80], [450, 30], [450, 0]]) {
            keyboard(height, pan); await frames(2);
            if (Math.abs(sample().field - stable) > 4) throw Error('WebKit viewport drift moved an input despite a stable native keyboard frame');
          }
        }
        const beforeSwitch = sample();
        const switches = [];
        for (let i = 0; i < 6; i++) {
          const field = i % 2 ? weight : length;
          field.focus({ preventScroll: true }); switches.push(await settled(field)); motion.push(sample());
        }
        const field = document.activeElement.getBoundingClientRect();
        const header = document.querySelector('.topbar').getBoundingClientRect();
        const finalError = Math.abs((field.top + field.bottom) / 2 - (Math.max(12, header.bottom + 12) + 438) / 2);
        document.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -100 }));
        main.scrollTop = 50; await frames(20); const manual = main.scrollTop;
        document.activeElement.blur();
        window.dispatchEvent(new Event('keyboardWillHide'));
        window.dispatchEvent(new CustomEvent('turtle-native-keyboard-frame', { detail: { height: 0, duration: .25, curve: 0, startedAt: Date.now() } }));
        for (const height of [510, 650, 760, 844]) { keyboard(height); await frames(2); motion.push(sample()); }
        window.dispatchEvent(new Event('keyboardDidHide')); await frames(20);
        return { motion, switches, nativeOnlyError, beforeSwitch, finalError, manual, afterHide: sample(), paddingCleared: !document.querySelector('[data-input-focus-space]') };
      }, platform);
      assert.ok(trace.finalError < 4, JSON.stringify(trace));
      assert.equal(trace.manual, 50, 'manual scrolling cancels automatic alignment');
      assert.equal(trace.paddingCleared, true);
      if (process.env.REQUIRE_INPUT_TIMING === '1') assert.ok(trace.switches.every(ms => ms <= 400), 'native field switching exceeded 400ms: ' + JSON.stringify(trace.switches));
      if (platform === 'ios') for (const sample of trace.motion) {
        assert.equal(sample.root, 0, 'keyboard/field switches must not move the root document');
        assert.equal(sample.header, layout.header, 'header stays stationary throughout keyboard motion');
      }
      // Use real pointer actions too: programmatic focus alone does not cover
      // the native focus/default-click ordering reported in the recording.
      const pointerSwitches = [];
      for (const name of ['weight', 'carapaceLength']) {
        await page.locator(`#turtleForm [name="${name}"]`).click();
        await page.evaluate(() => {
          Object.defineProperty(visualViewport, 'height', { configurable: true, get: () => 450 });
          window.dispatchEvent(new CustomEvent('turtle-native-keyboard-frame', { detail: { height: 394, duration: 0, curve: 0, startedAt: Date.now() } }));
          visualViewport.dispatchEvent(new Event('resize'));
        });
        await page.waitForFunction(name => {
          const field = document.querySelector(`#turtleForm [name="${name}"]`), box = field.getBoundingClientRect();
          const target = (document.querySelector('.topbar').getBoundingClientRect().bottom + 12 + 438) / 2;
          return document.activeElement === field && Math.abs((box.top + box.bottom) / 2 - target) < 2 && !mobileInputFocus?.moving;
        }, name);
        pointerSwitches.push(name);
      }
      await page.locator('#turtleForm textarea[name="note"]').click();
      const composition = await page.evaluate(() => {
        const field = document.activeElement;
        field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
        field.value = '龟友测试';
        field.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true, inputType: 'insertCompositionText', data: '龟友测试' }));
        field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '龟友测试' }));
        field.dispatchEvent(new InputEvent('input', { bubbles: true, data: '龟友测试' }));
        return { value: field.value, retainedFocus: document.activeElement === field };
      });
      assert.deepEqual(composition, { value: '龟友测试', retainedFocus: true });
      await page.evaluate(() => {
        window.dispatchEvent(new CustomEvent('turtle-native-keyboard-frame', { detail: { height: 0, duration: .18, curve: 0, startedAt: Date.now() } }));
        Object.defineProperty(visualViewport, 'height', { configurable: true, get: () => 844 });
        visualViewport.dispatchEvent(new Event('resize'));
      });
      await page.waitForFunction(() => !document.documentElement.classList.contains('keyboard-open') && !mobileIOSKeyboardMotion);
      const dismiss = await page.evaluate(() => ({ active: document.activeElement?.name, moving: Boolean(mobileInputFocus), value: document.querySelector('#turtleForm textarea[name="note"]').value }));
      assert.deepEqual(dismiss, { active: 'note', moving: false, value: '龟友测试' }, 'keyboard dismissal must keep draft/focus without a second centering movement');
      assert.deepEqual(errors, []);
      results.push({ width, layout, trace, pointerSwitches, composition, dismiss });
      await context.close(); page = null;
    }
    recordResult(root, 'native-input-viewport.json', { status: 'passed', mobilePlatform: platform, timingRequired: process.env.REQUIRE_INPUT_TIMING === '1', results });
    console.log(`PASS ${platform}/${engine}: native archive form shell, animated keyboard geometry, repeated field switching, fixed title, manual cancellation and hide cleanup at 280/390/720px.`);
  } catch (error) {
    recordResult(root, 'native-input-viewport.json', { status: 'failed', mobilePlatform: platform, results, error: error.message });
    await page?.screenshot({ path: path.join(root, 'output', `native-input-viewport-${engine}-failure.png`) }).catch(() => {});
    throw error;
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
