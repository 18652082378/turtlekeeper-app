const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { launchBrowser, artifactName } = require('./browser-test-engine.cjs');
const root = path.resolve(__dirname, '..');
const platform = process.env.MOBILE_UI_PLATFORM || '';
const assetRoot = platform === 'ios' ? path.join(root, 'ios/App/App/public') : platform === 'android' ? path.join(root, 'android/app/src/main/assets/public') : root;
const uiFixture = require('./ui-audit-fixture.cjs');
const outcomes = [];

(async () => {
  const browser = await launchBrowser();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.hostname !== 'ui-experience.test') return route.abort();
    if (url.pathname === '/config.js') return route.fulfill({ contentType: 'text/javascript', body: 'window.TURTLE_API_BASE_URL="";' });
    if (url.pathname.startsWith('/api/')) return route.fulfill({ json: { ok: true, minimumBuild: 0, latestBuild: 0, posts: [], listings: [], notifications: [], items: [] } });
    const file = path.resolve(assetRoot, '.' + (url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)));
    if (!file.startsWith(assetRoot + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ body: fs.readFileSync(file), contentType: ({ '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg' })[path.extname(file)] || 'application/octet-stream' });
  });
  const tick = page => page.evaluate(() => new Promise(requestAnimationFrame));
  async function check(name, run) {
    if (process.env.UI_EXPERIENCE_CASE && !process.env.UI_EXPERIENCE_CASE.split(',').some(part => name.includes(part))) return;
    const page = await context.newPage();
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      await page.goto('https://ui-experience.test/?skipIntro=1');
      await page.evaluate(() => {
        window.dismissTradeIntro?.();
        state = { ...state, ...emptyAccountData(), loggedInPhone: 'preview', cloudToken: '', policyConsentRequired: false, page: 'home' };
        render();
        const fixture = document.createElement('div'); fixture.id = 'uiAudit';
        fixture.style.cssText = 'position:fixed;top:160px;left:20px;right:20px;z-index:1500;background:white;color:black';
        fixture.innerHTML = '<button id="auditOpen">打开</button><aside id="auditOriginalInert" inert>原本不可交互</aside>';
        document.body.append(fixture);
        window.auditDialog = (id, z = 3000, parent = document.body) => {
          const layer = document.createElement('div'); layer.id = id + '-layer';
          layer.style.cssText = `position:fixed;inset:110px 20px auto;z-index:${z};background:white;color:black;padding:16px`;
          layer.innerHTML = `<section id="${id}" role="dialog" aria-modal="true"><h2>${id}</h2><button id="${id}-close" aria-label="关闭">关闭</button><input id="${id}-input" placeholder="输入内容"><button id="${id}-last">继续</button></section>`;
          parent.append(layer);
          layer.querySelector('button').onclick = () => layer.remove();
          return layer.querySelector('section');
        };
      });
      await run(page);
      assert.deepEqual(errors, [], 'no uncaught runtime errors');
      outcomes.push({ name, pass: true });
    } catch (error) { outcomes.push({ name, pass: false, error: error.message }); console.error('FAIL ' + name + ': ' + error.message); }
    finally { await page.close(); }
  }
  try {
    await check('modal traps Tab, hides background and restores opener without removing authored inert', async page => {
      await page.evaluate(() => { auditOpen.focus(); auditOpen.onclick = () => auditDialog('first'); auditOpen.click(); });
      await tick(page);
      assert.equal(await page.evaluate(() => document.activeElement.id), 'first');
      assert.equal(await page.evaluate(() => document.getElementById('uiAudit').inert), true);
      await page.keyboard.press('Tab'); assert.equal(await page.evaluate(() => document.activeElement.id), 'first-close');
      await page.keyboard.press('Shift+Tab'); assert.equal(await page.evaluate(() => document.activeElement.id), 'first-last');
      await page.keyboard.press('Tab'); assert.equal(await page.evaluate(() => document.activeElement.id), 'first-close');
      await page.keyboard.press('Escape'); await tick(page);
      assert.equal(await page.evaluate(() => document.activeElement.id), 'auditOpen');
      assert.equal(await page.evaluate(() => document.getElementById('uiAudit').inert), false);
      assert.equal(await page.evaluate(() => document.getElementById('auditOriginalInert').inert), true);
    });
    await check('synchronous autofocus in real account dialog restores opener on cancel', async page => {
      await page.evaluate(() => { auditOpen.focus(); auditOpen.onclick = () => openAccountDeleteDialog(); auditOpen.click(); });
      await tick(page);
      assert.equal(await page.locator('.account-delete-dialog input[name="password"]').evaluate(el => el === document.activeElement), true);
      await page.keyboard.press('Escape'); await tick(page);
      assert.equal(await page.locator('.account-delete-overlay').count(), 0);
      assert.equal(await page.evaluate(() => document.activeElement.id), 'auditOpen');
      assert.equal(await page.evaluate(() => state.loggedInPhone), 'preview', 'cancel cannot execute deletion');
    });
    await check('closing nested modal restores its opener, then the original opener', async page => {
      await page.evaluate(() => { auditOpen.focus(); auditOpen.onclick = () => auditDialog('outer'); auditOpen.click(); });
      await tick(page);
      await page.evaluate(() => {
        const button = document.getElementById('outer-last'); button.focus();
        button.onclick = () => auditDialog('inner', 4000); button.click();
      });
      await tick(page);
      assert.equal(await page.evaluate(() => document.getElementById('outer-layer').inert), true);
      await page.keyboard.press('Escape'); await tick(page);
      assert.equal(await page.evaluate(() => document.activeElement.id), 'outer-last');
      assert.equal(await page.evaluate(() => document.getElementById('outer-layer').inert), false);
      assert.equal(await page.evaluate(() => document.getElementById('uiAudit').inert), true);
      await page.keyboard.press('Escape'); await tick(page);
      assert.equal(await page.evaluate(() => document.activeElement.id), 'auditOpen');
    });
    await check('a pointer opener restores focus even when the platform leaves another field focused', async page => {
      await page.evaluate(() => {
        const input = document.createElement('input'); input.id = 'previousField'; document.getElementById('uiAudit').append(input); input.focus();
        auditOpen.onclick = () => auditDialog('pointerOpened'); auditOpen.click();
      });
      await tick(page); await page.keyboard.press('Escape'); await tick(page);
      assert.equal(await page.evaluate(() => document.activeElement.id), 'auditOpen');
    });
    for (const mode of ['hidden', 'style', 'class']) await check(`modal hidden by ${mode} releases background and can reopen`, async page => {
      await page.addStyleTag({ content: '.audit-concealed{display:none!important}' });
      await page.evaluate(() => { auditOpen.focus(); auditOpen.onclick = () => auditDialog('toggle'); auditOpen.click(); });
      await tick(page);
      await page.evaluate(mode => {
        const layer = document.getElementById('toggle-layer');
        if (mode === 'hidden') layer.hidden = true;
        if (mode === 'style') layer.style.display = 'none';
        if (mode === 'class') layer.classList.add('audit-concealed');
      }, mode); await tick(page);
      assert.equal(await page.evaluate(() => document.getElementById('uiAudit').inert), false);
      assert.equal(await page.evaluate(() => document.activeElement.id), 'auditOpen');
      await page.evaluate(mode => {
        const layer = document.getElementById('toggle-layer');
        const second = document.createElement('button'); second.id = 'auditReopen'; second.textContent = '再次打开';
        document.getElementById('uiAudit').append(second);
        second.onclick = () => {
          if (mode === 'hidden') layer.hidden = false;
          if (mode === 'style') layer.style.removeProperty('display');
          if (mode === 'class') layer.classList.remove('audit-concealed');
        };
        second.click();
      }, mode); await tick(page);
      assert.equal(await page.evaluate(() => document.getElementById('uiAudit').inert), true);
      assert.equal(await page.evaluate(() => document.activeElement.id), 'toggle');
      await page.keyboard.press('Escape'); await tick(page);
      assert.equal(await page.evaluate(() => document.activeElement.id), 'auditReopen', 'reused dialog restores its new opener');
    });
    await check('mandatory modal cannot be dismissed by Escape', async page => {
      await page.evaluate(() => { const dialog = auditDialog('mandatory'); dialog.querySelector('button').remove(); });
      await tick(page); await page.keyboard.press('Escape'); await tick(page);
      assert.equal(await page.locator('#mandatory').count(), 1);
      assert.equal(await page.evaluate(() => document.getElementById('uiAudit').inert), true);
    });
    for (const key of ['Enter', 'Space']) await check(`growth card opens its real archive with ${key}`, async page => {
      await page.evaluate(seed => {
        state = { ...initialState, ...emptyAccountData(), ...seed, page: 'growth' };
        render();
      }, uiFixture());
      const card = page.locator('.growth-update-card').first();
      await card.focus();
      const turtleId = await card.getAttribute('data-view-turtle');
      await page.keyboard.press(key);
      assert.deepEqual(await page.evaluate(() => ({ page: state.page, id: state.selectedTurtleId })), { page: 'turtleDetail', id: turtleId });
    });
    await check('keyboard deletion inside growth history cancels without activating the parent card', async page => {
      page.on('dialog', dialog => dialog.dismiss());
      await page.evaluate(seed => {
        seed.turtles[0].measureHistory = [{ id: 'ui-keyboard-measure', updatedAt: '2026-09-28T03:00:00Z', oldSnapshot: { weight: 100 }, newSnapshot: { weight: 110 } }];
        seed.breedingRecords = [];
        state = { ...initialState, ...emptyAccountData(), ...seed, page: 'growth' };
        render();
      }, uiFixture());
      await page.locator('[data-delete-growth-update]').focus();
      await page.keyboard.press('Space');
      assert.equal(await page.evaluate(() => state.page), 'growth');
      assert.equal(await page.evaluate(() => state.turtles[0].measureHistory.length), 1);
    });
    for (const media of ['image', 'video']) for (const nextAction of ['ghost', 'pointer', 'keyboard'])
      await check(`${media} close suppresses only its ghost click, next ${nextAction} action stays correct`, async page => {
        await page.evaluate(media => {
          window.auditMediaClicks = 0; auditOpen.onclick = () => auditMediaClicks++;
          if (media === 'image') openImagePreview('data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="green"/></svg>'));
          else openVideoPreview('data:video/mp4;base64,AAAA');
        }, media);
        await tick(page);
        await page.evaluate(() => document.querySelector('.image-preview-close').dispatchEvent(new PointerEvent('pointerup', {
          bubbles: true, cancelable: true, pointerType: 'touch', isPrimary: true, pointerId: 42
        })));
        await tick(page);
        assert.equal(await page.locator('.image-preview-overlay').count(), 0);
        await page.evaluate(nextAction => {
          if (nextAction === 'pointer') auditOpen.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 43, pointerType: 'touch', isPrimary: true }));
          if (nextAction === 'keyboard') auditOpen.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' }));
          auditOpen.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: nextAction === 'keyboard' ? 0 : 1 }));
        }, nextAction);
        assert.equal(await page.evaluate(() => auditMediaClicks), nextAction === 'ghost' ? 0 : 1);
      });
    await check('form labels and existing accessible names survive enhancement', async page => {
      const result = await page.evaluate(() => {
        document.getElementById('uiAudit').innerHTML = '<div class="form-row"><label>龟池名称</label><input id="pool"></div><input id="query" type="search" placeholder="查找乌龟"><input id="explicit" aria-label="已有名称" placeholder="替代提示"><input id="count" type="number"><input id="decimal" type="number" step="0.1">';
        TurtleUI.enhance(document.getElementById('uiAudit'));
        return { label: document.getElementById('pool').labels[0]?.textContent, query: document.getElementById('query').getAttribute('aria-label'), existing: document.getElementById('explicit').getAttribute('aria-label'), count: document.getElementById('count').inputMode, decimal: document.getElementById('decimal').inputMode, enter: document.getElementById('query').getAttribute('enterkeyhint') };
      });
      assert.deepEqual(result, { label: '龟池名称', query: '查找乌龟', existing: '已有名称', count: 'numeric', decimal: 'decimal', enter: 'search' });
    });
    await check('validation errors remain associated without duplicating or losing existing help', async page => {
      await page.evaluate(() => {
        document.getElementById('uiAudit').innerHTML = '<small id="fieldHelp">只填写数字</small><input id="requiredField" required aria-describedby="fieldHelp">';
        document.getElementById('requiredField').checkValidity(); document.getElementById('requiredField').checkValidity();
      });
      assert.equal(await page.locator('#uiAudit .ui-field-error').count(), 1);
      assert.equal(await page.locator('#requiredField').getAttribute('aria-invalid'), 'true');
      assert.match(await page.locator('#requiredField').getAttribute('aria-describedby'), /^fieldHelp ui-error-/);
      await page.locator('#requiredField').fill('3');
      assert.equal(await page.locator('#uiAudit .ui-field-error').count(), 0);
      assert.equal(await page.locator('#requiredField').getAttribute('aria-describedby'), 'fieldHelp');
      assert.equal(await page.locator('#requiredField').getAttribute('aria-invalid'), null);
    });
    await check('registration validation keeps field labels and agreement text intact', async page => {
      const before = await page.evaluate(() => {
        state = { ...initialState, ...emptyAccountData(), page: 'account', loggedInPhone: '', accountMode: 'register' };
        render();
        return [...document.querySelectorAll('#accountForm label')].map(label => label.textContent);
      });
      await page.evaluate(() => document.querySelector('#accountForm').checkValidity());
      assert.deepEqual(await page.locator('#accountForm label').allTextContents(), before, 'error descriptions must not become part of field labels');
      assert.equal(await page.locator('#accountForm label .ui-field-error').count(), 0);
      assert.equal(await page.locator('#accountForm .ui-field-error').count(), 5);
      assert.equal(await page.locator('#accountForm input[aria-invalid="true"]').evaluateAll(fields => fields.every(field => (field.getAttribute('aria-describedby') || '').split(/\s+/).some(id => document.getElementById(id)?.classList.contains('ui-field-error')))), true);
      await page.locator('#accountForm input[name="termsAccepted"]').check();
      assert.equal(await page.locator('#accountForm .ui-field-error').count(), 4, 'checking agreement clears its own error only');
    });
    await check('invalid required fields reveal nested details and keep their label and help readable', async page => {
      await page.evaluate(() => {
        uiAudit.innerHTML = '<form id="foldedForm"><details id="outerFold"><summary>更多信息</summary><details id="innerFold"><summary>测量数据</summary><label>体重<input id="foldedRequired" name="weight" required></label><small id="measureHelp">单位为克</small></details></details><button type="submit">保存</button></form>';
        foldedRequired.setAttribute('aria-describedby', 'measureHelp');
        foldedForm.requestSubmit();
      });
      await tick(page);
      assert.equal(await page.locator('#outerFold').getAttribute('open'), '');
      assert.equal(await page.locator('#innerFold').getAttribute('open'), '');
      assert(await page.locator('#foldedRequired').isVisible());
      assert.equal(await page.locator('#foldedForm .ui-field-error').innerText(), '请填写此项');
      assert.match(await page.locator('#foldedRequired').getAttribute('aria-describedby'), /^measureHelp ui-error-/);
      assert.equal(await page.locator('#foldedForm label').innerText(), '体重');
    });
    await check('number, selection, checkbox and email validation uses clear Chinese feedback without changing values', async page => {
      const result = await page.evaluate(() => {
        uiAudit.innerHTML = '<form><label>数量<input id="rangeField" type="number" min="1" max="5" step="1"></label><label>品种<select required id="choiceField"><option value="">选择</option></select></label><label>同意<input id="agreeField" type="checkbox" required></label><label>邮箱<input id="emailField" type="email"></label><input id="customField"></form>';
        const messages = [];
        for (const value of ['0', '6', '1.5']) { rangeField.value = value; rangeField.checkValidity(); messages.push(document.getElementById(rangeField.dataset.uiErrorId).textContent); }
        choiceField.checkValidity(); agreeField.checkValidity(); emailField.value = 'invalid'; emailField.checkValidity();
        customField.setCustomValidity('这个编号已存在，请换一个'); customField.checkValidity();
        messages.push(...[choiceField, agreeField, emailField, customField].map(field => document.getElementById(field.dataset.uiErrorId).textContent));
        return { messages, number: rangeField.value, email: emailField.value };
      });
      assert.deepEqual(result, { messages: ['数值不能小于 1', '数值不能大于 5', '请填写整数', '请选择一项', '请勾选后继续', '请输入有效的邮箱地址', '这个编号已存在，请换一个'], number: '1.5', email: 'invalid' });
    });
    await check('background validation does not take focus away from the active editor', async page => {
      await page.evaluate(() => { uiAudit.innerHTML = '<input id="activeEditor"><input id="otherRequired" required>'; activeEditor.focus(); otherRequired.checkValidity(); });
      await tick(page);
      assert.equal(await page.evaluate(() => document.activeElement.id), 'activeEditor');
    });
    await check('late report completion does not unlock or steal focus from a newer report dialog', async page => {
      const result = await page.evaluate(async () => {
        canUseCommunity = () => true;
        let complete; apiPost = () => new Promise(resolve => { complete = resolve; });
        auditOpen.focus(); openContentReportDialog('community', 'older-report');
        document.querySelector('[data-content-report-form] select').value = 'other';
        document.querySelector('[data-content-report-form]').requestSubmit();
        document.querySelector('[data-content-report-close]').click();
        openContentReportDialog('community', 'newer-report');
        const detail = document.querySelector('[data-content-report-form] textarea');
        detail.value = '新举报的文字'; detail.focus();
        complete({ ok: true }); await Promise.resolve(); await Promise.resolve();
        return { locked: document.body.classList.contains('content-report-open'), active: document.activeElement === detail,
          value: detail.value, dialogs: document.querySelectorAll('[data-content-report-form]').length };
      });
      assert.deepEqual(result, { locked: true, active: true, value: '新举报的文字', dialogs: 1 });
    });
    await check('report dialog preserves composition Escape and closes on ordinary Escape', async page => {
      await page.evaluate(() => { canUseCommunity = () => true; openContentReportDialog('community', 'synthetic-report'); });
      const detail = page.locator('[data-content-report-form] textarea');
      await detail.fill('还在输入中文');
      await detail.evaluate(input => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true })));
      assert.equal(await page.locator('[data-content-report-form]').count(), 1);
      await detail.evaluate(input => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 229, bubbles: true })));
      assert.equal(await page.locator('[data-content-report-form]').count(), 1);
      await detail.press('Escape');
      assert.equal(await page.locator('[data-content-report-form]').count(), 0);
    });
    await check('dialog focus restoration preserves the current page scroll', async page => {
      const result = await page.evaluate(() => {
        uiAudit.remove();
        $app.innerHTML = '<main style="height:2600px"><button id="offscreenOpener" style="margin-top:1800px">联系客服</button></main>';
        offscreenOpener.focus({ preventScroll: true });
        openGeneralServiceDialog();
        document.scrollingElement.scrollTop = 200;
        const before = document.scrollingElement.scrollTop;
        document.querySelector('[data-market-service-close]').click();
        return { before, after: document.scrollingElement.scrollTop, focused: document.activeElement.id };
      });
      assert.equal(result.before, result.after);
      assert.equal(result.focused, 'offscreenOpener');
    });
    await check('keyboard return hints follow editable fields and preserve authored send semantics', async page => {
      const result = await page.evaluate(() => {
        uiAudit.innerHTML = '<form id="hintForm"><input id="hintFirst"><input id="hintLast"><input type="hidden"><input disabled><input readonly><textarea hidden></textarea><fieldset disabled><input></fieldset></form><input id="hintSearch" type="search"><input id="hintSend" enterkeyhint="send"><input id="hintStandalone">';
        TurtleUI.enhance(uiAudit);
        const first = hintFirst.getAttribute('enterkeyhint'), last = hintLast.getAttribute('enterkeyhint');
        hintLast.disabled = true; hintFirst.focus();
        return { first, last, updated: hintFirst.getAttribute('enterkeyhint'), search: hintSearch.getAttribute('enterkeyhint'), send: hintSend.getAttribute('enterkeyhint'), standalone: hintStandalone.getAttribute('enterkeyhint') };
      });
      assert.deepEqual(result, { first: 'next', last: 'done', updated: 'done', search: 'search', send: 'send', standalone: 'done' });
    });
    await check('search candidate Enter prevents implicit submission, ordinary Enter still searches', async page => {
      const result = await page.evaluate(() => {
        TurtleSearch.open('community');
        const field = document.querySelector('[data-workspace-search]');
        const dispatch = extra => { const e = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...extra }); field.dispatchEvent(e); return e.defaultPrevented; };
        field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
        const composing = dispatch({ isComposing: true });
        field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
        return { composing, legacy: dispatch({ keyCode: 229 }), ordinary: dispatch({}) };
      });
      assert.deepEqual(result, { composing: true, legacy: true, ordinary: false });
    });
    await check('IME candidate confirmation cannot choose a market species before text composition ends', async page => {
      await page.evaluate(() => setState({ page: 'marketAdd' }, { skipSave: true }));
      const input = page.locator('[data-market-species-search]');
      await input.fill('果核');
      await input.evaluate(field => {
        field.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
        field.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter', isComposing: true }));
      });
      assert.equal(await page.locator('[data-market-species-value]').inputValue(), '');
      await input.evaluate(field => {
        field.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '果核' }));
        field.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter', keyCode: 229 }));
      });
      assert.equal(await page.locator('[data-market-species-value]').inputValue(), '');
      await input.press('Enter');
      assert.equal(await page.locator('[data-market-species-value]').inputValue(), 'GHG');
    });
    for (const outcome of ['success', 'http-error', 'network-error', 'malformed-json', 'invalid-json-type']) await check(`real apiPost ${outcome} clears busy state and prevents duplicate submits`, async page => {
      let release;
      const gate = new Promise(resolve => { release = resolve; });
      let requests = 0;
      await page.route('**/api/feedback/create', async route => {
        requests++; await gate;
        if (outcome === 'network-error') return route.abort('failed');
        if (outcome === 'malformed-json') return route.fulfill({ status: 200, contentType: 'text/html', body: '<html>upstream error</html>' });
        if (outcome === 'invalid-json-type') return route.fulfill({ status: 200, contentType: 'application/json', body: 'null' });
        return route.fulfill({ status: outcome === 'success' ? 200 : 503, json: { ok: outcome === 'success', message: '测试响应' } });
      });
      await page.evaluate(() => {
        document.getElementById('uiAudit').innerHTML = '<form id="auditForm"><button type="submit" id="auditSubmit" aria-busy="false">保存</button></form>';
        window.auditSubmits = 0; window.auditResult = '';
        document.getElementById('auditForm').onsubmit = event => {
          event.preventDefault(); auditSubmits++;
          apiPost('/api/feedback/create', {}).then(() => auditResult = 'success').catch(() => auditResult = 'error');
        };
        document.getElementById('auditSubmit').click();
      });
      await page.waitForFunction(() => document.getElementById('auditSubmit').hasAttribute('data-ui-pending'));
      await page.evaluate(() => { document.getElementById('auditSubmit').click(); document.getElementById('auditForm').requestSubmit(document.getElementById('auditSubmit')); });
      assert.equal(await page.evaluate(() => auditSubmits), 1);
      assert.equal(await page.locator('#auditSubmit').getAttribute('aria-busy'), 'true');
      release();
      await page.waitForFunction(() => auditResult);
      assert.equal(requests, 1);
      assert.equal(await page.locator('#auditSubmit').getAttribute('aria-busy'), 'false');
      assert.equal(await page.locator('#auditSubmit').getAttribute('data-ui-pending'), null);
      assert.equal(await page.locator('#auditSubmit').textContent(), '保存');
      assert.equal(await page.evaluate(() => auditResult), outcome === 'success' ? 'success' : 'error');
    });
    await check('overlapping requests keep busy state until both finish, with idempotent cleanup', async page => {
      const result = await page.evaluate(() => {
        auditOpen.onclick = () => {
          const first = TurtleUI.beginRequest('/api/upload/image');
          const second = TurtleUI.beginRequest('/api/community/create');
          first(); first();
          window.auditBusyMidway = auditOpen.hasAttribute('data-ui-pending');
          second(); second();
        }; auditOpen.click();
        return { midway: auditBusyMidway, ended: !auditOpen.hasAttribute('data-ui-pending'), restored: auditOpen.getAttribute('aria-busy') };
      });
      assert.deepEqual(result, { midway: true, ended: true, restored: null });
    });
    await check('background synchronization and polling never claim a recently clicked control', async page => {
      const marked = await page.evaluate(() => {
        auditOpen.click();
        return ['/api/account/save', '/api/account/load', '/api/account/session', '/api/analytics/visit', '/api/app/version', '/api/community/unread', '/api/community/list', '/api/market/list', '/api/market/view', '/api/market/impression', '/api/community/notifications', '/api/notifications/device/register'].filter(path => {
          const end = TurtleUI.beginRequest(path); const pending = auditOpen.hasAttribute('data-ui-pending'); end(); return pending;
        });
      });
      assert.deepEqual(marked, []);
    });
    for (const path of ['/api/market/status', '/api/market/confirm']) await check(`market mutation ${path} is protected while pending`, async page => {
      const result = await page.evaluate(path => {
        auditOpen.onclick = () => { window.auditEnd = TurtleUI.beginRequest(path); };
        auditOpen.click();
        const busy = auditOpen.hasAttribute('data-ui-pending');
        auditEnd();
        return { busy, cleared: !auditOpen.hasAttribute('data-ui-pending') };
      }, path);
      assert.deepEqual(result, { busy: true, cleared: true });
    });
    await check('navigation controls are not blocked by background requests started on entry', async page => {
      const pending = await page.evaluate(() => {
        auditOpen.setAttribute('data-page', 'market'); auditOpen.click();
        const end = TurtleUI.beginRequest('/api/community/friends');
        const pending = auditOpen.hasAttribute('data-ui-pending'); end(); return pending;
      });
      assert.equal(pending, false);
    });
    await check('viewport permits pinch zoom and enhanced navigation identifies the current tab', async page => {
      const viewport = await page.locator('meta[name="viewport"]').getAttribute('content');
      assert.doesNotMatch(viewport, /user-scalable\s*=\s*no|maximum-scale\s*=\s*1(?:\D|$)/i);
      assert.match(await page.locator('#app').evaluate(el => getComputedStyle(el).touchAction), /pinch-zoom/);
      assert.equal(await page.locator('#app > .bottom-nav').getAttribute('aria-label'), '主导航');
      assert.equal(await page.locator('#app > .bottom-nav [aria-current="page"]').count(), 1);
    });
    fs.mkdirSync(path.join(root, 'output'), { recursive: true });
    fs.writeFileSync(path.join(root, 'output', artifactName('ui-experience-regression' + (process.env.UI_EXPERIENCE_CASE ? '-focused' : '') + '.json')), JSON.stringify(outcomes, null, 2));
    console.log(JSON.stringify(outcomes, null, 2));
    assert.ok(outcomes.every(item => item.pass), 'all UI experience regression cases must pass');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
