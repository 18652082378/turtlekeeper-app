'use strict';
// Real HTTP handlers and the isolated transactional test driver; no live accounts.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const root = path.resolve(process.env.ARCHIVE_PROTOCOL_ROOT || path.join(__dirname, '..'));
(async () => {
  const runtime = await fs.mkdtemp(path.join(os.tmpdir(), 'tk-removal-protocol-'));
  const durable = path.join(runtime, 'durable-test.json');
  const listener = net.createServer();
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  let child, output = '';
  const start = async () => {
    child = spawn(process.execPath, ['--require', path.join(root, 'scripts/mysql-record-test-preload.js'), 'server/server.js'], {
      cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: {
        ...process.env, HOST: '127.0.0.1', PORT: String(port), MYSQL_URL: '', MYSQL_HOST: 'test-driver',
        MYSQL_STORAGE_MODE: 'records', TURTLE_RUNTIME_DIR: runtime, TURTLE_TEST_RECORD_DRIVER: '1',
        TURTLE_TEST_DURABLE_FILE: durable, TURTLE_TEST_COMMIT_DELAY: '100',
        NODE_ENV: 'test', SMS_PROVIDER: 'mock', SMS_MOCK: 'true', APNS_KEY_ID: '', APNS_KEY_PATH: '', APNS_TEAM_ID: ''
      }
    });
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { output += chunk; });
    for (let i = 0; i < 100; i++) {
      try { if ((await fetch(`http://127.0.0.1:${port}/api/app/version`)).ok) return; } catch {}
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw Error('Isolated API startup failed: ' + output);
  };
  const stop = async () => {
    if (child && child.exitCode === null) { child.kill(); await new Promise(resolve => child.once('exit', resolve)); }
  };
  const post = async (route, payload, status = 200) => {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload)
    });
    const body = await response.json();
    assert.equal(response.status, status, `${route}: expected ${status}, got ${response.status} (${body.code || ''})`);
    return body;
  };
  try {
    await fs.writeFile(durable, JSON.stringify({ users: {} }));
    await start();
    const phone = '13900000091';
    const sms = await post('/api/sms/send', { phone, purpose: 'register' });
    const { user } = await post('/api/account/register', { phone, code: sms.code, password: 'TestOnlyPass123', accountName: 'synthetic removal test', termsAccepted: true });
    const auth = { phone, token: user.token };
    const data = { ...user.data, turtles: Array.from({ length: 6 }, (_, i) => ({
      id: `archive-${i}`, code: `T${i}`, status: '正常饲养', measureHistory: []
    })) };
    const saved = (await post('/api/account/save', { ...auth, data, baseDataRevision: user.dataRevision })).user;
    const reduced = { ...saved.data, turtles: saved.data.turtles.slice(1) };
    const unchanged = async () => {
      assert.deepEqual((await post('/api/account/load', auth)).user.data, saved.data);
      assert.deepEqual(JSON.parse(await fs.readFile(durable, 'utf8')).users[phone].data, saved.data);
    };
    // Current revision + losing just one archive bypassed the former guards.
    for (const extra of [
      { baseDataRevision: saved.dataRevision },
      { baseUpdatedAt: saved.updatedAt },
      {},
      { baseDataRevision: saved.dataRevision, removedTurtleIds: ['unrelated'] },
      { baseUpdatedAt: saved.updatedAt, removedTurtleIds: ['archive-0'] },
      { baseDataRevision: saved.dataRevision, removedTurtleIds: 'archive-0' }
    ]) {
      const rejected = await post('/api/account/save', { ...auth, data: reduced, ...extra }, 409);
      assert.equal(rejected.code, 'ARCHIVE_REMOVAL_NOT_CONFIRMED');
      await unchanged();
    }
    const replacement = { ...reduced, turtles: [...reduced.turtles, { id: 'replacement', code: 'same-count' }] };
    await post('/api/account/save', { ...auth, data: replacement, baseDataRevision: saved.dataRevision }, 409);
    await unchanged();
    const removed = (await post('/api/account/save', {
      ...auth, data: reduced, baseDataRevision: saved.dataRevision, removedTurtleIds: ['archive-0']
    })).user;
    assert.deepEqual(JSON.parse(await fs.readFile(durable, 'utf8')).users[phone].data, removed.data,
      'explicit deletion acknowledgment waits for commit');
    const backups = path.join(runtime, 'backups', 'account-snapshots');
    const [folder] = await fs.readdir(backups);
    const snapshots = await fs.readdir(path.join(backups, folder));
    assert.ok(snapshots.some(file => file.endsWith('.json')), 'explicit removal retains a pre-change snapshot');
    await post('/api/account/save', {
      ...auth, data: { ...reduced, turtles: reduced.turtles.slice(1) }, baseDataRevision: saved.dataRevision,
      removedTurtleIds: ['archive-1']
    }, 409);
    // Existing old clients can continue adding and editing; no blanket upgrade gate.
    const added = { ...removed.data, turtles: [{ id: 'old-client-new', code: 'NEW' }, ...removed.data.turtles] };
    await post('/api/account/save', { ...auth, data: added });
    await stop(); await start();
    assert.deepEqual((await post('/api/account/load', auth)).user.data.turtles, added.turtles,
      'new records and confirmed removals survive restart');
    console.log('PASS: small omissions, equal-count replacement, legacy writes, stale intent rejected; explicit removal, pre-change snapshot, durable acknowledgment and restart verified.');
  } finally {
    await stop();
    assert.equal(path.dirname(path.resolve(runtime)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(runtime).startsWith('tk-removal-protocol-'));
    await fs.rm(runtime, { recursive: true, force: true });
  }
})().catch(error => { console.error(error.message); process.exitCode = 1; });
