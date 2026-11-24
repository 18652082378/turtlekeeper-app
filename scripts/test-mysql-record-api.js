const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..');
(async () => {
  const runtime = await fs.mkdtemp(path.join(os.tmpdir(), 'tk-record-api-'));
  const durable = path.join(runtime, 'durable-test.json'), fail = path.join(runtime, 'fail-commit');
  const listener = net.createServer(); await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port; await new Promise(resolve => listener.close(resolve));
  const base = `http://127.0.0.1:${port}`;
  let child, output = '';
  const start = async () => {
    child = spawn(process.execPath, ['--require', path.join(root, 'scripts/mysql-record-test-preload.js'), 'server/server.js'], { cwd: root, windowsHide: true,
      env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), MYSQL_URL: '', MYSQL_HOST: 'test-driver', MYSQL_STORAGE_MODE: 'records',
        TURTLE_RUNTIME_DIR: runtime, TURTLE_TEST_RECORD_DRIVER: '1', TURTLE_TEST_DURABLE_FILE: durable, TURTLE_TEST_FAIL_FILE: fail,
        TURTLE_TEST_COMMIT_DELAY: '120', SMS_PROVIDER: 'mock', NODE_ENV: "test", SMS_MOCK: 'true', APNS_KEY_ID: '', APNS_KEY_PATH: '', APNS_TEAM_ID: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', chunk => { output += chunk; }); child.stderr.on('data', chunk => { output += chunk; });
    for (let i = 0; i < 100; i++) {
      try { if ((await fetch(base + '/api/app/version')).ok) return; } catch {}
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error('Test API startup failed: ' + output);
  };
  const stop = async () => { if (child && child.exitCode === null) { child.kill(); await new Promise(resolve => child.once('exit', resolve)); } };
  const post = async (route, payload, okay = true) => {
    const response = await fetch(base + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    const body = await response.json(); assert.equal(response.ok && body.ok === true, okay, route + ': ' + JSON.stringify(body)); return body;
  };
  try {
    await fs.writeFile(durable, JSON.stringify({ users: {}, legacyExtra: { keep: '旧版字段' } }));
    await start();
    const initialized = JSON.parse(await fs.readFile(durable, 'utf8'));
    assert.ok(Array.isArray(initialized.marketListings), 'older snapshots gain absent module defaults before serving requests');
    assert.equal(initialized.legacyExtra.keep, '旧版字段', 'startup preserves unknown legacy fields');
    const phone = '13900000019';
    const sms = await post('/api/sms/send', { phone, purpose: 'register' });
    const registered = await post('/api/account/register', { phone, code: sms.code, password: 'TestOnlyPass123', accountName: 'durability test', termsAccepted: true });
    assert.ok(JSON.parse(await fs.readFile(durable, 'utf8')).users[phone], 'registration cannot return before its delayed commit');
    const auth = { phone, token: registered.user.token };
    const data = { ...registered.user.data, turtles: [{ id: 'one', code: 'ONE', status: '正常饲养', measureHistory: [] }],
      ledgerRecords: [{ id: 'purchase', type: 'purchase', amount: 450, turtleId: 'one' }],
      memos: [{ id: 'memo-1', title: '喂食', repeat: true, remindTime: '10:00', lastCompletedDate: '2026-09-27' }],
      breedingRecords: [{ id: 'nest-1', eggCount: 5, fertileCount: 4, hatchCount: 2, hatchEvents: [{ id: 'hatch-1', count: 2, turtleIds: ['h1', 'h2'] }] }],
      turtlePools: [{ id: 'pool-1', name: '专项龟池', type: 'breeder', count: 3, countMode: 'additional', note: '检查关联' }],
      careRecords: [{ id: 'care-1', title: '喂食', itemId: 'feeding', date: '2026-09-27', note: '持久保存', sourceMemoId: 'memo-1', turtleRefs: [{ id: 'one', code: 'ONE', speciesName: '果核蛋龟' }] }],
      careCustomItems: [{ id: 'custom-1', title: '清洗过滤器' }], carePlans: [{ id: 'plan-1', name: '全选喂食', turtleRefs: [{ id: 'one' }] }] };
    await post('/api/account/save', { ...auth, accountName: 'durability test', data, baseDataRevision: registered.user.dataRevision });
    assert.equal(JSON.parse(await fs.readFile(durable, 'utf8')).users[phone].data.ledgerRecords[0].amount, 450, 'save response waits for ledger durability');
    const committedData = JSON.parse(await fs.readFile(durable, 'utf8')).users[phone].data;
    const visit = { ...auth, visitorId: 'synthetic-visitor', sessionId: 'synthetic-session', module: '看板' };
    await post('/api/analytics/visit', { ...visit, event: 'start' });
    await post('/api/analytics/visit', { ...visit, event: 'heartbeat', module: '账本' });
    await post('/api/analytics/visit', { ...visit, event: 'end' });
    const analyticsBefore = JSON.parse(await fs.readFile(durable, 'utf8')).appAnalytics;
    const sessionBefore = Object.values(Object.values(analyticsBefore.days)[0].sessions)[0];
    assert.equal(sessionBefore.activeModule, '看板');
    assert.ok(sessionBefore.endedAt);
    await stop(); await start();
    assert.deepEqual(JSON.parse(await fs.readFile(durable, 'utf8')).appAnalytics, analyticsBefore, 'real HTTP start/heartbeat/end survive restart with session storage');
    const loaded = await post('/api/account/load', auth);
    assert.deepEqual(loaded.user.data, committedData, 'all six modules and nested links survive record-store restart');
    assert.equal(loaded.user.data.ledgerRecords[0].amount, 450);
    assert.equal(loaded.user.data.careRecords[0].note, '持久保存');
    assert.equal(loaded.user.data.careRecords[0].sourceMemoId, 'memo-1');
    assert.equal(loaded.user.data.careRecords[0].turtleRefs[0].id, 'one');
    assert.equal(loaded.user.data.careCustomItems[0].title, '清洗过滤器');
    assert.equal(loaded.user.data.carePlans[0].name, '全选喂食');
    const replacement = { ...loaded.user.data, turtles: [{ ...loaded.user.data.turtles[0], id: 'another', code: 'ANOTHER' }] };
    const replaced = await post('/api/account/save', { ...auth, baseDataRevision: loaded.user.dataRevision, removedTurtleIds: ["one"], data: replacement });
    const folder = path.join(runtime, 'backups', 'account-snapshots', require('node:crypto').createHash('sha256').update(phone).digest('hex').slice(0, 32));
    const snapshots = await fs.readdir(folder);
    assert.equal(snapshots.length, 1, 'replacing an archive at the same count protects the old ID');
    const protectedAccount = JSON.parse(await fs.readFile(path.join(folder, snapshots[0]), 'utf8')).account;
    assert.deepEqual(protectedAccount.data, committedData);
    const { exportRecovery } = require('./export-account-recovery.cjs');
    const exportFile = path.join(runtime, 'recovery.json');
    exportRecovery({ snapshots: path.dirname(folder), account: phone, name: snapshots[0], destination: exportFile });
    const recovered = JSON.parse(await fs.readFile(exportFile, 'utf8'));
    assert.equal(recovered.backupFormat, 'turtlekeeper-account-v1');
    assert.deepEqual(recovered.data, committedData);
    assert.throws(() => exportRecovery({ snapshots: path.dirname(folder), account: phone, name: snapshots[0], destination: exportFile }), { code: 'EEXIST' });
    const restored = await post('/api/account/save', { ...auth, baseDataRevision: replaced.user.dataRevision, removedTurtleIds: ["another"], data: committedData });
    const beforeReduction = await fs.readdir(folder);
    const sameCountLedger = { ...committedData, ledgerRecords: [{ ...committedData.ledgerRecords[0], id: 'replacement-purchase' }] };
    const newLedger = await post('/api/account/save', { ...auth, baseDataRevision: restored.user.dataRevision, data: sameCountLedger });
    const afterReduction = await fs.readdir(folder);
    const ledgerSnapshotName = afterReduction.find(name => !beforeReduction.includes(name));
    assert.ok(ledgerSnapshotName, 'replacing an equal number of ledger records also creates a snapshot');
    assert.equal(JSON.parse(await fs.readFile(path.join(folder, ledgerSnapshotName))).account.data.ledgerRecords[0].id, 'purchase');
    const final = await post('/api/account/save', { ...auth, baseDataRevision: newLedger.user.dataRevision, data: committedData });
    await fs.writeFile(fail, 'test');
    const failingData = JSON.parse(JSON.stringify(loaded.user.data));
    for (const field of ['turtles', 'careRecords', 'memos', 'breedingRecords', 'turtlePools', 'ledgerRecords', 'careCustomItems', 'carePlans'])
      failingData[field][0] = { ...failingData[field][0], note: 'should roll back', title: 'should roll back', name: 'should roll back' };
    failingData.ledgerRecords.push({ id: 'failed', type: 'other', amount: 999 });
    const failingSave = post('/api/account/save', { ...auth, accountName: 'durability test', baseDataRevision: final.user.dataRevision, data: failingData }, false);
    // Several reads overlap the delayed commit. A pre-save snapshot is valid;
    // a failed, uncommitted write must never be acknowledged by a read.
    const overlappingReads = Array.from({ length: 4 }, async (_, index) => {
      await new Promise(resolve => setTimeout(resolve, (index + 1) * 20));
      const response = await fetch(base + '/api/account/load', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(auth) });
      if (response.ok) assert.equal((await response.json()).user.dataRevision, final.user.dataRevision);
    });
    await Promise.all([failingSave, ...overlappingReads]);
    assert.equal(JSON.parse(await fs.readFile(durable, 'utf8')).users[phone].data.ledgerRecords.length, 1, 'failed commit cannot leak half-written ledger records');
    assert.deepEqual(JSON.parse(await fs.readFile(durable, 'utf8')).users[phone].data, committedData, 'failed commit leaves the entire account intact');
    await post('/api/account/load', auth, false);
    await stop(); await fs.unlink(fail); await start();
    assert.equal((await post('/api/account/load', auth)).user.data.ledgerRecords.length, 1, 'restart reads committed data only');
    console.log('Record API durability passed: delayed commit acknowledgment, compatible old client payload, restart, failed commit returns an error and cannot persist partial changes.');
  } finally {
    await stop();
    assert.equal(path.dirname(path.resolve(runtime)), path.resolve(os.tmpdir())); assert.ok(path.basename(runtime).startsWith('tk-record-api-'));
    await fs.rm(runtime, { recursive: true, force: true });
  }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
