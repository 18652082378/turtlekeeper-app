'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { launchBrowser, engine } = require('./browser-test-engine.cjs');
const root = path.resolve(__dirname, '..');
(async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== 'https://archive-intent.test') return route.abort();
      if (url.pathname.endsWith('/config.js')) return route.fulfill({ contentType: 'text/javascript', body: 'window.TURTLE_API_BASE_URL="https://archive-intent.test";' });
      if (url.pathname.startsWith('/api/')) return route.fulfill({ status: 503, json: { ok: false } });
      const file = path.resolve(root, '.' + (url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname)));
      if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return route.fulfill({ status: 404 });
      return route.fulfill({ body: fs.readFileSync(file), contentType: ({ '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml' })[path.extname(file)] || 'application/octet-stream' });
    });
    await page.goto('https://archive-intent.test/?skipIntro=1');
    const initial = await page.evaluate(async () => {
      dismissTradeIntro?.(); TurtleReleaseNotes?.cancel(); window.confirm = () => true;
      apiPost = async () => { throw Error('offline'); };
      toast = () => {};
      window.intentUser = (data, revision = 'base', phone = '13900000091') => ({
        phone, token: 'token-' + phone, accountName: 'synthetic', termsVersion: POLICY_VERSION,
        dataRevision: revision, updatedAt: '2026-11-22T00:00:00Z', data
      });
      const turtles = ['a', 'b', 'c'].map(id => ({ id, code: id, speciesCode: 'GHG', status: '正常饲养', measureHistory: [] }));
      applyCloudUser(intentUser({ ...emptyAccountData(), turtles }), '', { skipCloud: true, skipMigration: true, page: 'home', cloudConfirmed: true });
      const rejected = setState({ turtles: state.turtles.slice(1), ledgerRecords: [{ id: 'should-not-save' }] });
      const equalCount = setState({ turtles: [{ id: 'replacement' }, ...state.turtles.slice(1)] });
      const preserved = state.turtles.map(item => item.id);
      const noHalfPatch = state.ledgerRecords.length === 0;
      deleteTurtle('a');
      const deletion = archiveRemovalIds();
      const deleted = state.turtles.map(item => item.id);
      setState({ turtles: [{ id: 'a', code: 'a', speciesCode: 'GHG' }, ...state.turtles] });
      const undo = archiveRemovalIds();
      const originalWrite = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === STORAGE || key.startsWith(PENDING_CLOUD_DATA_STORAGE)) throw new DOMException('quota', 'QuotaExceededError');
        return originalWrite.call(this, key, value);
      };
      try { deleteTurtle('a'); await deviceRecoveryWrite; }
      finally { Storage.prototype.setItem = originalWrite; }
      const recovery = await readDeviceRecovery(state.loggedInPhone);
      return { rejected, equalCount, preserved, noHalfPatch, deletion, deleted, undo,
        journalBeforeRecovery: readPendingCloudData().archiveRemovalIds,
        mirrorStillHasOriginal: TurtleLocalData.parse(localStorage.getItem(STORAGE)).turtles.some(item => item.id === 'a'),
        recoveryIntent: recovery.archiveRemovalIds };
    });
    assert.deepEqual(initial, { rejected: false, equalCount: false, preserved: ['a', 'b', 'c'], noHalfPatch: true,
      deletion: ['a'], deleted: ['b', 'c'], undo: [], journalBeforeRecovery: [], mirrorStillHasOriginal: true, recoveryIntent: ['a'] });
    await page.reload();
    await page.waitForFunction(() => state.loggedInPhone === '13900000091' && state.turtles.length === 2);
    const overlapping = await page.evaluate(async () => {
      toast = () => {}; window.confirm = () => true;
      if (cloudSyncTimer) clearTimeout(cloudSyncTimer); cloudSyncTimer = null;
      cloudHydrationComplete = true; cloudSyncInFlight = false; cloudSyncQueued = false;
      const restored = { ids: state.turtles.map(item => item.id), intent: archiveRemovalIds() };
      let finish, firstPayload;
      apiPost = (route, payload) => { if (route !== '/api/account/save') return Promise.reject(Error('offline')); firstPayload = structuredClone(payload); return new Promise(resolve => { finish = resolve; }); };
      const first = pushCloudDataNow(true);
      deleteTurtle('b');
      if (cloudSyncTimer) clearTimeout(cloudSyncTimer); cloudSyncTimer = null;
      const realQueue = queueCloudSave; queueCloudSave = () => {};
      finish({ user: { phone: state.loggedInPhone, data: firstPayload.data, dataRevision: 'revision-2', updatedAt: '2026-11-22T00:01:00Z' } });
      await first;
      const duringSave = { ids: state.turtles.map(item => item.id), intent: archiveRemovalIds(), journal: readPendingCloudData().archiveRemovalIds };
      let secondPayload;
      apiPost = async (route, payload) => {
        secondPayload = structuredClone(payload);
        return { user: { phone: state.loggedInPhone, data: payload.data, dataRevision: 'revision-3', updatedAt: '2026-11-22T00:02:00Z' } };
      };
      await pushCloudDataNow(true);
      queueCloudSave = realQueue;
      return { restored, firstIntent: firstPayload.removedTurtleIds, duringSave, secondIntent: secondPayload.removedTurtleIds,
        acknowledged: !readPendingCloudData(), cleared: archiveRemovalIds() };
    });
    assert.deepEqual(overlapping, {
      restored: { ids: ['b', 'c'], intent: ['a'] }, firstIntent: ['a'],
      duringSave: { ids: ['c'], intent: ['b'], journal: ['b'] }, secondIntent: ['b'], acknowledged: true, cleared: []
    });
    const serverRejection = await page.evaluate(async () => {
      // Simulate a corrupted old journal bypassing the new local patch guard.
      state = { ...state, turtles: [] };
      saveState({ keepPending: true });
      if (cloudSyncTimer) clearTimeout(cloudSyncTimer); cloudSyncTimer = null;
      let calls = 0;
      apiPost = async () => { calls++; throw Object.assign(Error('unconfirmed omission'), { code: 'ARCHIVE_REMOVAL_NOT_CONFIRMED', status: 409 }); };
      await pushCloudDataNow();
      await pushCloudDataNow();
      return { calls, paused: cloudSyncIsPaused(), retained: Boolean(readPendingCloudData()) };
    });
    assert.deepEqual(serverRejection, { calls: 1, paused: true, retained: true });
    const market = await page.evaluate(async () => {
      applyCloudUser({ phone: '13900000091', token: 'token-13900000091', accountName: 'synthetic', termsVersion: POLICY_VERSION,
        dataRevision: 'market-base', data: { ...emptyAccountData(), turtles: [{ id: 'market-turtle', code: 'M', speciesCode: 'GHG' }] } }, '',
      { skipCloud: true, skipMigration: true, cloudConfirmed: true, page: 'home' });
      requestMarketSaleDetails = async () => ({ saleMethod: '微信', salePrice: 100 });
      refreshAccountAfterMarketChange = async () => true;
      let messages = []; toast = message => messages.push(message);
      const listing = { id: 'listing', turtleId: 'market-turtle', status: 'active', ownerPhone: state.loggedInPhone, speciesCode: 'GHG' };
      setState({ page: 'marketDetail', selectedMarketListingId: listing.id, marketListings: [listing] }, { skipCloud: true });
      apiPost = async () => ({ listings: [], myListings: [], accountData: { turtles: [] } });
      await toggleMarketSold(listing.id);
      return { page: state.page, success: messages.some(message => message.includes('已售出')), error: messages.some(message => /isCurrent|returnToMarket/.test(message)) };
    });
    assert.deepEqual(market, { page: 'market', success: true, error: false });
    const quota = await page.evaluate(async () => {
      apiPost = async () => { throw Error('offline'); };
      queueCloudSave = () => {};
      state.ledgerDraftType = 'other';
      const form = document.createElement('form');
      form.innerHTML = '<input name="amount" value="12"><input name="otherTitle" value="quota-test"><input name="recordDate" value="2026-11-22">';
      const originalWrite = Storage.prototype.setItem;
      const store = window.TurtleAccountRecoveryStore;
      const originalRecovery = store.save;
      const messages = []; toast = text => messages.push(text);
      Storage.prototype.setItem = function (key, value) {
        if (key === STORAGE || key.startsWith(PENDING_CLOUD_DATA_STORAGE)) throw new DOMException('quota', 'QuotaExceededError');
        return originalWrite.call(this, key, value);
      };
      store.save = async () => false;
      try {
        submitLedgerRecord({ preventDefault() {}, currentTarget: form });
        await deviceRecoveryWrite;
        return { failed: localBackupFailed, successAnnounced: messages.some(text => /记录已保存/.test(text)),
          inMemory: state.ledgerRecords.some(item => item.title === 'quota-test') };
      } finally { Storage.prototype.setItem = originalWrite; store.save = originalRecovery; }
    });
    assert.deepEqual(quota, { failed: true, successAnnounced: false, inMemory: true });
    assert.deepEqual(errors, []);
    console.log(`PASS ${engine}: implicit local removal blocked; explicit delete/undo, journal, restart, overlapping acknowledgments, server refusal, market reconciliation and no false success on storage failure verified.`);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
