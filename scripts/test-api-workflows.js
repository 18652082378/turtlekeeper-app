/*
 * End-to-end API regression test.
 *
 * The server is started with TURTLE_RUNTIME_DIR pointing at a temporary
 * directory, so this checks real authentication, uploads, records, market,
 * community, and chat workflows without touching any real user data.
 */
const assert = require("assert/strict");
const crypto = require("crypto");
const fs = require("fs/promises");
const net = require("net");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const root = process.env.API_TEST_ROOT ? path.resolve(process.env.API_TEST_ROOT) : path.resolve(__dirname, "..");
const serverFile = path.join(root, "server", "server.js");
const password = "RegressionPass123";
const tinyPng = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL9eAAAAABJRU5ErkJggg==",
  "base64"
);

function auth(user) {
  return { phone: user.phone, token: user.token };
}

function communityId(phone) {
  return crypto.createHash("sha256").update(`community:${phone}`).digest("hex").slice(0, 20);
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const listener = net.createServer();
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", () => {
      const address = listener.address();
      listener.close(error => error ? reject(error) : resolve(address.port));
    });
  });
}

async function waitFor(check, timeoutMs = 10000) {
  const started = Date.now();
  let lastError;
  while (Date.now() - started < timeoutMs) {
    try {
      const result = await check();
      if (result) return result;
    } catch (error) {
      lastError = error;
    }
    await new Promise(resolve => setTimeout(resolve, 80));
  }
  throw lastError || new Error("Timed out waiting for isolated API server");
}

async function main() {
  const runtime = await fs.mkdtemp(path.join(os.tmpdir(), "turtlekeeper-api-regression-"));
  const port = await getFreePort();
  const base = `http://127.0.0.1:${port}`;
  let output = "";
  let child;
  let testConnection, testSchema;

  async function request(pathname, payload, options = {}) {
    const headers = { ...(options.headers || {}) };
    let body;
    if (Object.hasOwn(options, "rawBody")) {
      body = options.rawBody;
    } else {
      headers["Content-Type"] = headers["Content-Type"] || "application/json";
      body = JSON.stringify(payload || {});
    }
    const response = await fetch(`${base}${pathname}`, { method: options.method || "POST", headers, body });
    const json = await response.json().catch(() => ({}));
    if (options.status !== undefined) {
      assert.equal(response.status, options.status, `${pathname} should return HTTP ${options.status}: ${JSON.stringify(json)}`);
    } else if (!response.ok || json.ok === false) {
      throw new Error(`${pathname} failed (${response.status}): ${json.message || JSON.stringify(json)}`);
    }
    return { response, json };
  }

  async function register(phone, accountName) {
    const sms = await request("/api/sms/send", { phone, purpose: "register" });
    assert.equal(sms.json.mode, "mock", "regression server must use local SMS mode");
    assert.match(String(sms.json.code || ""), /^\d{6}$/);
    const registered = await request("/api/account/register", {
      phone,
      password,
      code: sms.json.code,
      termsAccepted: true,
      accountName
    });
    assert.ok(registered.json.user?.token, "registration should issue an auth token");
    return { phone, token: registered.json.user.token };
  }

  try {
    let realMysqlUrl = '';
    if (process.env.TURTLE_TEST_MYSQL_URL) {
      testConnection = await require('mysql2/promise').createConnection(process.env.TURTLE_TEST_MYSQL_URL);
      const name = 'tk_api_test_' + crypto.randomBytes(8).toString('hex');
      await testConnection.query(`CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4`);
      testSchema = name;
      await testConnection.query(`USE \`${name}\``);
      await testConnection.query('CREATE TABLE turtlekeeper_app_state (id TINYINT PRIMARY KEY, payload JSON NOT NULL) ENGINE=InnoDB');
      await testConnection.execute('INSERT INTO turtlekeeper_app_state VALUES (1, ?)', [JSON.stringify({ users: {} })]);
      await require('../server/mysql-record-store').migrate(testConnection, { users: {} });
      const url = new URL(process.env.TURTLE_TEST_MYSQL_URL); url.pathname = '/' + name; realMysqlUrl = url.toString();
    }
    const recordMode = !realMysqlUrl && process.env.TURTLE_TEST_RECORD_DRIVER === '1';
    child = spawn(process.execPath, [...(recordMode ? ['--require', path.join(root, 'scripts/mysql-record-test-preload.js')] : []), serverFile], {
      cwd: root,
      windowsHide: true,
      env: {
        ...process.env,
        PORT: String(port),
        HOST: "127.0.0.1",
        MYSQL_URL: realMysqlUrl, MYSQL_HOST: recordMode ? "isolated-test-driver" : "", MYSQL_STORAGE_MODE: (recordMode || realMysqlUrl) ? "records" : "legacy",
        MIN_SUPPORTED_APP_BUILD: "95",
        LATEST_APP_BUILD: "99",
        TURTLE_RUNTIME_DIR: runtime,
        FFMPEG_PATH: path.join(runtime, "disabled-ffmpeg"), // Encoding is covered by test-media-variants.js.
        SMS_PROVIDER: "mock",
        NODE_ENV: "test", SMS_MOCK: "true",
        ADMIN_PHONE: "13900000001"
      },
      stdio: ["ignore", "pipe", "pipe"]
    });
    child.stdout.on("data", chunk => { output += chunk.toString(); });
    child.stderr.on("data", chunk => { output += chunk.toString(); });
    child.once("error", error => { output += `\nprocess error: ${error.message}`; });

    await waitFor(async () => {
      const response = await fetch(`${base}/api/app/version?build=1`);
      return response.ok;
    });

    const health = await fetch(`${base}/api/app/version?build=1`).then(response => response.json());
    assert.equal(health.ok, true);
    assert.equal(health.minimumBuild, 137, "The published iOS 1.1.9 support boundary starts at build 137");
    assert.equal(health.latestBuild, 139, "The published App Store release is build 139");
    const androidVersion = await fetch(base + '/api/app/version?platform=android&channel=beta').then(response => response.json());
    assert.equal(androidVersion.platform, 'android');
    assert.equal(androidVersion.channel, 'beta');
    assert.equal(androidVersion.appStoreUrl, '');
    const legacyAndroidVersion = await fetch(base + '/api/app/version?build=10', { headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 15)' } }).then(response => response.json());
    assert.equal(legacyAndroidVersion.minimumBuild, 0);
    for (const host of ['invalid host', '%', 'localhost:invalid-port']) {
      // fetch may replace Host with its own authority. Use a real HTTP request
      // to exercise the malformed header received by the server.
      const status = await new Promise((resolve, reject) => {
        const request = require('node:http').get(base + '/', { headers: { Host: host } }, response => {
          response.resume(); response.on('end', () => resolve(response.statusCode));
        });
        request.on('error', reject);
      });
      assert.equal(status, 400, 'invalid Host must not cause an unhandled rejection or stop the API');
    }
    assert.equal((await fetch(base + '/api/app/version')).status, 200, 'API remains available after malformed requests');
    // Check status codes only: never copy private file contents into test logs.
    for (const pathname of ['/server/server.js', '/server/.env', '/server/data/app-data.json', '/.git/HEAD',
      '/output/turtlekeeper-build108.bundle', '/scripts/test-api-workflows.js', '/package.json',
      '/assets/%2e%2e%2fserver%2fserver.js', '/assets/%2e%2e%5cserver%5cserver.js']) {
      const response = await fetch(base + pathname);
      await response.body?.cancel();
      assert.equal(response.status, 403, `private static path must be blocked: ${pathname}`);
    }
    for (const pathname of ['/', '/app.js', '/config.js', '/styles.css', '/assets/turtle-batches.js',
      '/privacy.html', '/terms.html', '/apple-app-site-association']) {
      const response = await fetch(base + pathname);
      await response.body?.cancel();
      assert.equal(response.status, 200, `public client resource must remain available: ${pathname}`);
    }
    for (const build of [95, 99, 117, 119, 120, 121, 122, 123, 124, 125, 126, 127, 128, 129, 130, 131, 132, 133, 134, 135, 136]) assert.ok(build < health.minimumBuild, `Build ${build} must require a forced update`);
    for (const build of [137, 138, 139, 140]) assert.ok(build >= health.minimumBuild, `Installed build ${build} must remain usable`);

    await request("/api/upload/image", { image: "data:image/png;base64,AAAA" }, { status: 401 });

    const seller = await register("13900000001", "Regression Seller");
    const buyer = await register("13900000002", "Regression Buyer");

    if (process.env.API_TEST_LEGACY_SESSIONS === '1') {
      // The narrow team release intentionally preserves the live five-session pool.
      const originalSession = await register('13900000006', 'Live Sessions');
      let currentSession;
      for (let i = 0; i < 5; i++) currentSession = (await request('/api/account/login', { phone: originalSession.phone, password, termsAccepted: true })).json.user;
      await request('/api/account/load', auth(originalSession), { status: 401 });
      await request('/api/account/load', auth(currentSession));
    } else {
    const devices = await register("13900000006", "Device Sessions");
    const deviceLogin = async (id, platform) => {
      const result = await request('/api/account/login', {
        phone: devices.phone, password, termsAccepted: true,
        ...(id ? { deviceId: `test-installation-${id}`, devicePlatform: platform } : {})
      });
      return { phone: devices.phone, token: result.json.user.token };
    };
    let active = devices;
    for (const [id, platform] of [['iphone-a', 'ios'], ['iphone-b', 'ios'], ['android', 'android'], ['desktop', 'web'], [null, null], ['iphone-b', 'ios']]) {
      const previous = active;
      active = await deviceLogin(id, platform);
      for (const route of ['/api/account/load', '/api/account/session', '/api/community/unread', '/api/account/save', '/api/team']) {
        const denied = await request(route, auth(previous), { status: 401 });
        assert.equal(denied.json.code, 'ACCOUNT_SESSION_REPLACED', route);
        assert.match(denied.json.message, /其他设备登录/);
      }
      await request('/api/account/session', auth(active));
      await request('/api/account/load', auth(active));
      await request('/api/account/login', { phone: devices.phone, password: 'wrong-password', termsAccepted: true }, { status: 401 });
      await request('/api/account/session', auth(active));
      await request('/api/account/logout', auth(previous));
      await request('/api/account/session', auth(active));
    }
    await request('/api/account/logout', { phone: devices.phone, token: buyer.token });
    await request('/api/account/session', auth(active));
    const concurrent = await Promise.all([deviceLogin('race-a', 'ios'), deviceLogin('race-b', 'android')]);
    const results = await Promise.all(concurrent.map(u => request('/api/account/session', auth(u), { status: undefined }).then(() => true, () => false)));
    assert.equal(results.filter(Boolean).length, 1, 'only the final successful login remains valid');
    const winner = concurrent[results.indexOf(true)];
    await request('/api/account/logout', auth(winner));
    await request('/api/account/logout', auth(winner));
    await request('/api/account/session', auth(winner), { status: 401 });
    await request('/api/account/load', auth(buyer));

    // ADMIN_PHONE points at the isolated seller account; never use a live admin.
    const adminLogin = async (id, platform = 'ios') => (await request('/api/account/login', {
      phone: seller.phone, password, termsAccepted: true,
      deviceId: `admin-installation-${id}`, devicePlatform: platform
    })).json.user;
    const adminA = await adminLogin('a');
    const adminB = await adminLogin('b', 'android');
    const adminC = await adminLogin('c', 'web');
    for (const device of [adminA, adminB, adminC]) {
      for (const route of ['/api/account/session', '/api/account/load', '/api/community/unread']) await request(route, auth(device));
      await request('/api/team', auth(device), { status: 404 }); // Auth succeeds; no team has been created yet.
    }
    const adminB2 = await adminLogin('b', 'android');
    const renewed = await request('/api/account/session', auth(adminB), { status: 401 });
    assert.equal(renewed.json.code, 'ACCOUNT_SESSION_REPLACED');
    for (const device of [adminA, adminB2, adminC]) await request('/api/account/session', auth(device));
    const adminD = await adminLogin('d');
    const evicted = await request('/api/account/session', auth(adminA), { status: 401 });
    assert.equal(evicted.json.code, 'ACCOUNT_SESSION_REPLACED');
    await request('/api/account/login', { phone: seller.phone, password: 'wrong-password', termsAccepted: true }, { status: 401 });
    await request('/api/account/logout', auth(adminA));
    for (const device of [adminB2, adminC, adminD]) await request('/api/account/session', auth(device));
    await request('/api/account/logout', auth(adminC));
    await request('/api/account/session', auth(adminC), { status: 401 });
    for (const device of [adminB2, adminD]) await request('/api/account/session', auth(device));
    const adminRace = await Promise.all(['race-a', 'race-b', 'race-c', 'race-d'].map(id => adminLogin(id)));
    const adminRaceValid = await Promise.all(adminRace.map(device => request('/api/account/session', auth(device)).then(() => true, () => false)));
    assert.equal(adminRaceValid.filter(Boolean).length, 3, 'concurrent admin logins retain exactly three installations');
    seller.token = adminRace[adminRaceValid.indexOf(true)].token;
    console.log('Admin API sessions passed: three devices, same-device renewal, fourth-device eviction, wrong password, logout isolation and concurrent logins.');
    }

    const feedback = (await request('/api/feedback/create', { ...auth(buyer), content: '仅限客服查看的测试反馈' })).json.feedbacks[0];
    assert.equal((await request('/api/feedback/list', auth(buyer))).json.feedbacks[0].id, feedback.id);
    // Use a second ordinary account even when the seller is the test admin.
    const unrelated = await register("13900000071", "Unrelated Feedback Viewer");
    assert.deepEqual((await request('/api/feedback/list', auth(unrelated))).json.feedbacks, []);
    for (const action of ['like', 'comment', 'delete', 'comment/delete']) {
      await request('/api/feedback/' + action, { ...auth(unrelated), feedbackId: feedback.id, content: '测试', commentId: 'missing' }, { status: 404 });
    }
    await request('/api/admin/feedback/action', { ...auth(seller), feedbackId: feedback.id, status: 'resolved', reply: '客服测试回复' });
    assert.equal((await request('/api/feedback/list', auth(buyer))).json.feedbacks[0].adminReply, '客服测试回复');
    const operationsRoute = '/api/admin/operations/overview';
    const freeTeam = (await request('/api/team', { ...auth(buyer), action: 'create' })).json.team;
    assert.equal(freeTeam.active, true);
    for (const route of ['/api/apple/purchases', '/api/alipay/team/purchases']) {
      const { json } = await request(route, { ...auth(buyer), action: 'prepare' });
      assert.equal(json.configured, false);
      assert.deepEqual(json.products, []);
      await request(route, { ...auth(buyer), action: 'create', plan: 'monthly' }, { status: 410 });
    }
    await request(operationsRoute, { ...auth(buyer), tab: 'analytics' }, { status: 403 });
    await request(operationsRoute, { ...auth(seller), tab: 'toString' }, { status: 400 });
    const oldOperations = (await request(operationsRoute, auth(seller))).json;
    for (const [tab, fields] of Object.entries({
      analytics: ['analytics', 'growthMonthly', 'userUsage'], market: ['market'], feedback: ['feedback'],
      safety: ['safety'], health: ['health'], chats: ['conversations']
    })) {
      const { json } = await request(operationsRoute, { ...auth(seller), tab });
      assert.equal(json.tab, tab);
      assert.deepEqual(Object.keys(json).sort(), ['ok', 'tab', 'date', ...fields].sort());
      for (const field of fields.filter(name => !['analytics', 'health'].includes(name))) {
        assert.deepEqual(json[field], oldOperations[field], tab + ' data matches the legacy overview');
      }
    }
    const restricted = (await request('/api/account/save', { ...auth(unrelated), data: {
      subscriptionPlan: 'pro', subscriptionCycle: 'annual', subscriptionExpiresAt: '2099-01-01', turtles: [{ id: 'plain', code: '普通档案' }]
    } })).json.user.data;
    assert.equal(restricted.subscriptionPlan, 'free');
    assert.equal(restricted.subscriptionExpiresAt, '');
    assert.equal(restricted.turtles[0].id, 'plain');
    const existingSms = await request('/api/sms/send', { phone: unrelated.phone, purpose: 'register' }, { status: 429 });
    assert.equal(existingSms.json.code, 'RATE_LIMITED');
    const signedOutA = { phone: '13900000072', purpose: 'reset_password' };
    const signedOutB = { phone: '13900000073', purpose: 'reset_password' };
    assert.deepEqual((await request('/api/sms/send', signedOutA)).json, (await request('/api/sms/send', signedOutB)).json);
    const login = { phone: unrelated.phone, password: 'wrong-test-password', termsAccepted: true };
    for (let i = 0; i < 8; i++) await request('/api/account/login', login, { status: 401 });
    const throttled = await request('/api/account/login', login, { status: 429 });
    assert.equal(throttled.json.code, "RATE_LIMITED");
    assert.ok(throttled.response.headers.has('retry-after'));

    // 1.0.7 removes a lost turtle but retains the original purchase and the
    // user-entered loss amount. A shared server must not migrate that ledger.
    const legacy = await register("13900000003", "Legacy Client");
    const legacyTurtle = { id: "legacy-lost", speciesName: "果核蛋龟", price: 100, status: "正常饲养", photo: "/uploads/shared.png?media-v=compat-test" };
    const legacyPurchase = { id: "legacy-purchase", type: "purchase", turtleId: legacyTurtle.id, amount: 100, turtleSnapshot: legacyTurtle };
    const legacyLoss = { id: "legacy-loss", type: "loss", turtleId: legacyTurtle.id, amount: 25, turtleSnapshot: legacyTurtle };
    const legacyData = {
      turtles: [],
      ledgerRecords: [legacyLoss, legacyPurchase],
      memos: [{ id: "legacy-memo", turtleId: legacyTurtle.id, reminderEnabled: true }],
      turtlePools: [{ id: "legacy-pool", name: "旧版龟池", type: "hatchling", count: 12 }]
    };
    const legacySaved = await request("/api/account/save", { ...auth(legacy), data: legacyData });
    const legacyLoaded = await request("/api/account/load", auth(legacy));
    for (const result of [legacySaved, legacyLoaded]) {
      const data = result.json.user.data;
      assert.deepEqual(data.turtles, [], "1.0.7 losses must not reappear in archives");
      assert.deepEqual(data.ledgerRecords, legacyData.ledgerRecords, "server must preserve 1.0.7 purchase and loss amounts");
      assert.deepEqual(data.memos, legacyData.memos, "server must not migrate legacy reminders");
      assert.equal(data.turtlePools[0].count, 12, "legacy pool counts must remain unchanged");
      assert.equal(result.json.user.termsVersion, "2026-08-12", "legacy saves and loads must keep the compatible agreement");
    }
    const legacyDeleted = await request("/api/account/save", {
      ...auth(legacy), data: { ...legacyData, ledgerRecords: [legacyPurchase] }
    });
    assert.deepEqual(legacyDeleted.json.user.data.ledgerRecords, [legacyPurchase], "1.0.7 can still delete a loss without rewriting its purchase");

    // Build 103 performs its own accounting migration. The same endpoints
    // must round-trip its metadata and shared image URLs as ordinary JSON.
    const modern = await register("13900000004", "Build 103 Client");
    const accounting = require("../assets/loss-accounting");
    const modernData = accounting.reconcile(legacyData);
    const modernSaved = await request("/api/account/save", { ...auth(modern), data: modernData });
    const modernLoaded = await request("/api/account/load", auth(modern));
    for (const result of [modernSaved, modernLoaded]) {
      assert.deepEqual(result.json.user.data.turtles, modernData.turtles);
      assert.deepEqual(result.json.user.data.ledgerRecords, modernData.ledgerRecords);
      assert.deepEqual(result.json.user.data.memos, modernData.memos);
    }
    const undone = accounting.undoLoss(modernLoaded.json.user.data, modernLoaded.json.user.data.ledgerRecords.find(record => record.id === legacyLoss.id));
    const undoSaved = await request("/api/account/save", { ...auth(modern), data: undone });
    assert.deepEqual(undoSaved.json.user.data.ledgerRecords, undone.ledgerRecords);
    assert.equal(undoSaved.json.user.data.turtles[0].status, "正常饲养");
    await request("/api/account/save", { ...auth(modern), baseUpdatedAt: "2000-01-01T00:00:00.000Z", data: modernData }, { status: 409 });
    const afterStaleWrite = await request("/api/account/load", auth(modern));
    assert.ok(Number.isFinite(Date.parse(afterStaleWrite.json.user.updatedAt)), "account/load must actually return the revision timestamp");
    assert.match(afterStaleWrite.json.user.dataRevision, /^[a-f0-9]{64}$/, "account/load must return a data revision");
    assert.deepEqual(afterStaleWrite.json.user.data.ledgerRecords, undone.ledgerRecords, "stale device cannot overwrite newer ledger records");
    await request("/api/account/save", { ...auth(modern), baseUpdatedAt: afterStaleWrite.json.user.updatedAt, data: undone });

    const baseForNotification = (await request("/api/account/load", auth(modern))).json.user;
    await request("/api/notifications/device/register", { ...auth(modern), deviceToken: "ab".repeat(32), platform: "ios" });
    const afterNotification = (await request("/api/account/load", auth(modern))).json.user;
    assert.equal(afterNotification.dataRevision, baseForNotification.dataRevision, "notification registration is not an account data edit");
    const newMemoData = { ...baseForNotification.data, memos: [...baseForNotification.data.memos, { id: "sync-revision-memo", text: "new care note" }] };
    const savedWithRevision = (await request("/api/account/save", { ...auth(modern), baseUpdatedAt: "2000-01-01T00:00:00.000Z", baseDataRevision: baseForNotification.dataRevision, data: newMemoData })).json.user;
    assert.notEqual(savedWithRevision.dataRevision, baseForNotification.dataRevision, "actual edits change the revision");
    const rejectedOldRevision = await request("/api/account/save", { ...auth(modern), baseDataRevision: baseForNotification.dataRevision, data: baseForNotification.data }, { status: 409 });
    assert.equal(rejectedOldRevision.json.code, "ACCOUNT_DATA_CONFLICT");
    assert.ok((await request("/api/account/load", auth(modern))).json.user.data.memos.some(item => item.id === "sync-revision-memo"));
    const partialSave = (await request('/api/account/save', { ...auth(modern), baseDataRevision: savedWithRevision.dataRevision,
      data: { keptSpecies: ['GHG'] } })).json.user;
    assert.deepEqual(partialSave.data.turtles, savedWithRevision.data.turtles, 'omitted archives survive a partial save');
    assert.deepEqual(partialSave.data.memos, savedWithRevision.data.memos, 'omitted reminders survive a partial save');
    await request('/api/account/save', { ...auth(modern), baseDataRevision: partialSave.dataRevision, data: { turtles: null } }, { status: 400 });
    const staleArchive = await request('/api/account/save', { ...auth(modern), data: { turtles: [{ id: 'replacement', code: '旧端档案' }] } }, { status: 409 });
    assert.equal(staleArchive.json.code, 'ARCHIVE_REMOVAL_NOT_CONFIRMED');
    assert.deepEqual((await request('/api/account/load', auth(modern))).json.user.data, partialSave.data);

    const privateCode = "CUS-" + crypto.randomUUID();
    const { createLegacyData, legacyNormalize } = require('./legacy-upgrade-fixture');
    const batches = require('../assets/turtle-batches');
    const upgradeAccount = await register('13900000005', 'Upgrade Regression');
    const oldAccount = legacyNormalize(createLegacyData(500, 1000.01));
    await request('/api/account/save', { ...auth(upgradeAccount), data: oldAccount });
    const oldCloud = (await request('/api/account/load', auth(upgradeAccount))).json.user;
    const allocated = batches.normalizeLegacyPurchaseCosts(oldCloud.data);
    const upgradedAccountData = { ...allocated, turtles: batches.normalizeHatchBatches(allocated.turtles) };
    const upgradedCloud = (await request('/api/account/save', { ...auth(upgradeAccount), baseDataRevision: oldCloud.dataRevision, data: upgradedAccountData })).json.user;
    assert.equal(batches.group(upgradedCloud.data.turtles).length, 3);
    assert.equal(upgradedCloud.data.ledgerRecords.filter(record => record.type === 'purchase').length, 1);
    assert.equal(batches.summary(upgradedCloud.data.turtles.filter(turtle => turtle.source === '购买')).cost, 1000.01);
    const legacyResave = legacyNormalize(upgradedCloud.data);
    await request('/api/account/save', { ...auth(upgradeAccount), data: legacyResave });
    assert.deepEqual((await request('/api/account/load', auth(upgradeAccount))).json.user.data, upgradedCloud.data, '1.0.7 ordinary save preserves upgraded batch data');
    await request("/api/account/species/create", { code: privateCode, name: "私有测试品种" }, { status: 401 });
    await request("/api/account/species/create", { ...auth(seller), code: privateCode, name: "乱码\uFFFD品种" }, { status: 400 });
    const custom = await request("/api/account/species/create", { ...auth(seller), code: privateCode, name: "私有测试品种" });
    assert.equal(custom.json.customSpecies.length, 1);
    assert.equal(custom.json.species.code, privateCode);
    const repeated = await request("/api/account/species/create", { ...auth(seller), code: privateCode, name: "私有测试品种" });
    assert.equal(repeated.json.customSpecies.length, 1, "retries must not create duplicates");
    const otherAccount = await request("/api/account/load", auth(buyer));
    assert.equal(otherAccount.json.user.data.customSpecies.length, 0, "private species must not leak to another account");
    await request("/api/account/species/create", { phone: seller.phone, token: buyer.token, code: privateCode, name: "越权品种" }, { status: 401 });

    const accountData = {
      turtles: [{
        id: "regression-turtle",
        code: "Regression Turtle",
        speciesCode: "GHG",
        speciesName: "果核蛋龟",
        gender: "未知",
        weight: "88",
        carapaceLength: "6"
      }],
      ledgerRecords: [{
        id: "regression-ledger",
        type: "expense",
        amount: 12,
        title: "Regression feed",
        createdAt: new Date().toISOString()
      }]
    };
    const saved = await request("/api/account/save", { ...auth(seller), data: accountData, accountName: "Regression Seller" });
    assert.equal(saved.json.user.data.turtles.length, 1);
    assert.equal(saved.json.user.data.customSpecies[0].code, privateCode, "an old client save must preserve private species");
    const loaded = await request("/api/account/load", auth(seller));
    assert.equal(loaded.json.user.data.turtles[0].id, "regression-turtle");
    await request("/api/account/save", { ...auth(seller), data: {}, accountName: "Regression Seller" }, { status: 409 });

    const dataUrl = `data:image/png;base64,${tinyPng.toString("base64")}`;
    const uploadedImage = await request("/api/upload/image", { ...auth(seller), kind: "regression", image: dataUrl });
    assert.match(uploadedImage.json.url || "", /^\/uploads\//);
    const uploadedImageResponse = await fetch(`${base}${uploadedImage.json.url}`);
    assert.equal(uploadedImageResponse.status, 200);
    assert.equal(await uploadedImageResponse.arrayBuffer().then(buffer => buffer.byteLength), tinyPng.length);

    const streamedImage = await request("/api/upload/media", null, {
      rawBody: tinyPng,
      headers: {
        "Content-Type": "image/png",
        "X-Auth-Phone": seller.phone,
        "X-Auth-Token": seller.token,
        "X-Media-Duration": "0"
      }
    });
    assert.equal(streamedImage.json.mediaType, "image");
    const ranged = await fetch(`${base}${streamedImage.json.url}`, { headers: { Range: "bytes=0-3" } });
    assert.equal(ranged.status, 206, "uploaded images must support range reads");

    await request("/api/upload/media", null, {
      rawBody: Buffer.from("not-a-video"),
      headers: {
        "Content-Type": "video/mp4",
        "X-Auth-Phone": seller.phone,
        "X-Auth-Token": seller.token,
        "X-Media-Duration": "31"
      },
      status: 400
    });
    const uploadedVideo = await request("/api/upload/media", null, {
      rawBody: Buffer.from("regression-video-stream"),
      headers: {
        "Content-Type": "video/mp4",
        "X-Auth-Phone": seller.phone,
        "X-Auth-Token": seller.token,
        "X-Media-Duration": "1"
      }
    });
    assert.equal(uploadedVideo.json.mediaType, "video");

    const post = await request("/api/community/create", {
      ...auth(seller),
      title: "Regression turtle post",
      content: "Regression community post",
      mediaItems: [{ url: uploadedImage.json.url, type: "image" }]
    });
    const postId = post.json.posts[0]?.id;
    assert.ok(postId, "community post should be returned after creation");
    await request("/api/community/daily-push/preference", {}, { status: 401 });
    const preference = await request("/api/community/daily-push/preference", { ...auth(buyer), enabled: false });
    assert.equal(preference.json.enabled, false);
    assert.equal((await request("/api/community/daily-push/preference", auth(buyer))).json.enabled, false);
    assert.equal((await request("/api/community/daily-push/preference", auth(seller))).json.enabled, true);
    await request("/api/community/admin/action", { ...auth(buyer), postId, action: "dailyPushApprove", confirmNoAdvertising: true }, { status: 403 });
    await request("/api/community/admin/action", { ...auth(seller), postId, action: "dailyPushApprove" }, { status: 400 });
    await request("/api/community/admin/action", { ...auth(seller), postId, action: "dailyPushApprove", confirmNoAdvertising: true });
    await request("/api/community/admin/action", { ...auth(seller), postId, action: "dailyPushReject" });
    for (const text of ["出售小龟500元", "加微信联系我", "扫码查看联系方式", "出龟包邮", "https://example.com"]) {
      const selected = await request("/api/community/create", { ...auth(seller), title: "审核测试：" + text, content: text, mediaItems: [{ url: uploadedImage.json.url, type: "image" }] });
      const selectedId = selected.json.posts.find(item => item.title === "审核测试：" + text)?.id;
      assert.ok(selectedId);
      await request("/api/community/admin/action", { ...auth(buyer), postId: selectedId, action: "dailyPushApprove", confirmNoAdvertising: true }, { status: 403 });
      await request("/api/community/admin/action", { ...auth(seller), postId: selectedId, action: "dailyPushApprove" }, { status: 400 });
      await request("/api/community/admin/action", { ...auth(seller), postId: selectedId, action: "dailyPushApprove", confirmNoAdvertising: true });
      await request("/api/community/delete", { ...auth(seller), postId: selectedId });
    }
    await request("/api/community/create", {
      ...auth(seller), title: "Objectionable turtle post", content: "提供 色-情 裸聊服务"
    }, { status: 400 });
    await request("/api/community/create", {
      ...auth(seller), title: "Video turtle post", content: "Regression video rejection", mediaItems: [{ url: uploadedVideo.json.url, type: "video" }]
    }, { status: 400 });
    await request("/api/community/like", { ...auth(buyer), postId });
    await request("/api/community/comment", { ...auth(buyer), postId, content: "Regression comment" });
    const activityInbox = await request("/api/community/unread", auth(seller));
    assert.equal(activityInbox.json.notificationSummary.interactions.unread, 2, "like and comment share one unread badge");
    const activityPage = await request("/api/community/notifications", { ...auth(seller), group: "interactions", limit: 1 });
    assert.equal(activityPage.json.notifications.length, 1);
    assert.equal(activityPage.json.hasMore, true);
    const displayedId = activityPage.json.notifications[0].id;
    await request("/api/community/notifications", {}, { status: 401 });
    await request("/api/community/unread", { ...auth(buyer), readNotificationIds: [displayedId] });
    const unchangedActivity = await request("/api/community/unread", auth(seller));
    assert.equal(unchangedActivity.json.notificationSummary.interactions.unread, 2, "reading or a different account's acknowledgment cannot clear activity");
    const activityAck = await request("/api/community/unread", { ...auth(seller), readNotificationIds: [displayedId] });
    assert.equal(activityAck.json.notificationSummary.interactions.unread, 1, "only the displayed notification is acknowledged");
    await request("/api/community/comment", {
      ...auth(buyer), postId, content: "这是一个网赌 平台"
    }, { status: 400 });
    const community = await request("/api/community/list", auth(seller));
    assert.equal(community.json.posts[0].likeCount, 1);
    assert.equal(community.json.posts[0].comments[0].content, "Regression comment");
    const commentId = community.json.posts[0].comments[0].id;
    assert.equal(community.json.posts[0].comments[0].authorId, communityId(buyer.phone), "comment avatar must link to the actual author's public profile");
    assert.equal(community.json.posts[0].comments[0].authorPhoneRaw, undefined, "profile navigation must not expose private phone numbers");
    assert.equal(community.json.posts[0].comments[0].canDelete, false, "post owner cannot delete another user's comment");
    const ownComments = await request("/api/community/list", auth(buyer));
    assert.equal(ownComments.json.posts[0].comments[0].canDelete, true);
    await request("/api/community/comment/delete", { postId, commentId }, { status: 401 });
    await request("/api/community/comment/delete", { ...auth(seller), postId, commentId, canDelete: true }, { status: 403 });
    const replyResult = await request("/api/community/comment", { ...auth(seller), postId, content: "Keep this reply", replyToCommentId: commentId });
    const replyId = replyResult.json.posts[0].comments.find(item => item.content === "Keep this reply").id;
    const replyInbox = await request('/api/community/notifications', { ...auth(buyer), group: 'interactions' });
    const replyNotice = replyInbox.json.notifications.find(item => item.commentId === replyId);
    assert.equal(replyNotice?.replyToYou, true, 'the comment author receives a reply even when the responder owns the post');
    const sellerReplyInbox = await request('/api/community/notifications', { ...auth(seller), group: 'interactions' });
    assert.ok(!sellerReplyInbox.json.notifications.some(item => item.commentId === replyId), 'no self notification');
    await request("/api/community/comment/like", { ...auth(seller), postId, commentId });
    const removed = await request("/api/community/comment/delete", { ...auth(buyer), postId, commentId });
    assert.equal(removed.json.posts[0].comments.length, 1);
    assert.equal(removed.json.posts[0].comments[0].id, replyId, "other people's replies survive deletion");
    assert.equal(removed.json.posts[0].comments[0].replyToCommentId, "");
    const afterDeleteUnread = await request("/api/community/unread", auth(seller));
    assert.ok(!afterDeleteUnread.json.notifications.some(item => item.preview === "Regression comment"), "deleted comment preview must be removed");
    await request("/api/community/comment/delete", { ...auth(buyer), postId, commentId }, { status: 404 });
    await request("/api/community/comment/delete", { ...auth(buyer), postId, commentId: replyId }, { status: 403 });
    await request("/api/community/comment/delete", { ...auth(seller), postId, commentId: replyId });

    // A three-person discussion notifies both participants without duplicate/self notifications.
    const discussion = await request('/api/community/create', { ...auth(seller), title: 'Interaction regression', content: 'Three participants', visibility: 'public' });
    const discussionId = discussion.json.posts.find(item => item.title === 'Interaction regression').id;
    async function addDiscussionComment(user, content, replyToCommentId = '') {
      const result = await request('/api/community/comment', { ...auth(user), postId: discussionId, content, replyToCommentId });
      return result.json.posts.find(item => item.id === discussionId).comments.find(item => item.content === content).id;
    }
    async function noticesFor(user, commentId) {
      const result = await request('/api/community/notifications', { ...auth(user), group: 'interactions' });
      return result.json.notifications.filter(item => item.commentId === commentId);
    }
    const rootReplyId = await addDiscussionComment(buyer, 'Root discussion reply');
    const thirdReplyId = await addDiscussionComment(modern, 'Third participant response', rootReplyId);
    assert.equal((await noticesFor(seller, thirdReplyId)).length, 1);
    assert.equal((await noticesFor(buyer, thirdReplyId))[0]?.replyToYou, true);
    assert.equal((await noticesFor(modern, thirdReplyId)).length, 0);
    const toOwnerId = await addDiscussionComment(buyer, 'Reply to post author comment', await addDiscussionComment(seller, 'Author response', rootReplyId));
    assert.equal((await noticesFor(seller, toOwnerId)).length, 1, 'owner and reply target receive only one notification');
    const selfId = await addDiscussionComment(buyer, 'Reply to my own comment', rootReplyId);
    assert.equal((await noticesFor(buyer, selfId)).length, 0);
    await request('/api/users/block', { ...auth(buyer), userId: communityId(modern.phone), mode: 'screen' });
    const blockedReplyId = await addDiscussionComment(modern, 'Blocked actor response', rootReplyId);
    assert.equal((await noticesFor(buyer, blockedReplyId)).length, 0, 'blocked actors cannot trigger reply notices');
    await request('/api/users/unblock', { ...auth(buyer), userId: communityId(modern.phone) });
    await request('/api/community/comment/delete', { ...auth(modern), postId: discussionId, commentId: thirdReplyId });
    assert.equal((await noticesFor(buyer, thirdReplyId)).length, 0, 'deletion removes the corresponding reply notice');
    const retryPayload = { ...auth(modern), postId: discussionId, content: 'Retry after lost acknowledgement', replyToCommentId: rootReplyId, submissionId: 'comment-retry-regression' };
    const retryResponses = await Promise.all([request('/api/community/comment', retryPayload), request('/api/community/comment', retryPayload)]);
    assert.equal(retryResponses.filter(result => result.json.duplicate).length, 1);
    const retryComments = retryResponses[1].json.posts.find(item => item.id === discussionId).comments.filter(item => item.content === retryPayload.content);
    assert.equal(retryComments.length, 1, 'a concurrent retry creates exactly one comment');
    assert.equal((await noticesFor(buyer, retryComments[0].id)).length, 1, 'a repeated submission does not duplicate notifications');
    const otherUserRetry = await request('/api/community/comment', { ...retryPayload, ...auth(buyer) });
    assert.equal(otherUserRetry.json.duplicate, undefined, 'submission identifiers are isolated by author');
    await request('/api/community/delete', { ...auth(seller), postId: discussionId });

    const sellerId = communityId(seller.phone);
    const buyerId = communityId(buyer.phone);
    const privatePost = await request("/api/community/create", {
      ...auth(seller), title: "Private turtle post", content: "Only the author can see this", visibility: "private"
    });
    const privatePostId = privatePost.json.posts.find(item => item.title === "Private turtle post")?.id;
    const followersPost = await request("/api/community/create", {
      ...auth(seller), title: "Followers turtle post", content: "Followers can see this", visibility: "followers"
    });
    const followersPostId = followersPost.json.posts.find(item => item.title === "Followers turtle post")?.id;
    const buyerBeforeFollow = await request("/api/community/list", auth(buyer));
    assert.ok(!buyerBeforeFollow.json.posts.some(item => item.id === privatePostId || item.id === followersPostId));
    await request("/api/community/follow/toggle", { ...auth(buyer), userId: sellerId });
    const buyerAfterFollow = await request("/api/community/list", auth(buyer));
    assert.ok(buyerAfterFollow.json.posts.some(item => item.id === followersPostId));
    assert.ok(!buyerAfterFollow.json.posts.some(item => item.id === privatePostId));
    const sent = await request("/api/community/chat/send", {
      ...auth(buyer),
      userId: sellerId,
      content: "价格 100 元"
    });
    await request("/api/community/chat/send", {
      ...auth(buyer), userId: sellerId, content: "刷单返利，联系我"
    }, { status: 400 });
    assert.ok(sent.json.messages.length >= 2, "price discussion should include the official safety notice");
    const unread = await request("/api/community/unread", auth(seller));
    assert.ok(unread.json.unreadCount >= 1);
    const followsPage = await request("/api/community/notifications", { ...auth(seller), group: "follows" });
    assert.ok(followsPage.json.notifications.every(item => item.type === "follow"));
    assert.equal(unread.json.notificationSummary.follows.unread, 1);
    const followAck = await request("/api/community/unread", { ...auth(seller), readNotificationIds: followsPage.json.notifications.map(item => item.id) });
    assert.equal(followAck.json.notificationSummary.follows.unread, 0);
    assert.equal(followAck.json.unreadCount, unread.json.unreadCount, "activity acknowledgments preserve private chat unread counts");
    const conversation = await request("/api/community/chat/list", { ...auth(seller), userId: buyerId });
    assert.ok(conversation.json.messages.some(message => message.content.includes("100")));
    const afterRead = await request("/api/community/unread", auth(seller));
    assert.equal(afterRead.json.unreadCount, 0, "opening a conversation should clear its unread count");
    await request("/api/community/chat/pin", { ...auth(seller), userId: buyerId });
    const chatList = await request("/api/community/unread", auth(seller));
    assert.equal(chatList.json.friends[0]?.pinned, true);

    const market = await request("/api/market/create", {
      ...auth(seller),
      submissionId: "regression-submission-1",
      turtleId: "regression-turtle",
      title: "Regression 果核蛋龟",
      speciesCode: "GHG",
      stage: "juvenile",
      gender: "未知",
      weight: "88",
      shellLength: "6",
      price: 100,
      city: "南京市",
      locationSource: "device",
      latitude: 32.0603,
      longitude: 118.7969,
      delivery: "可快递",
      description: "Regression listing",
      mediaItems: [{ url: uploadedImage.json.url, type: "image" }]
    });
    const listingId = market.json.myListings[0]?.id;
    assert.ok(listingId, "market listing should be returned after publishing");
    const createdListing = market.json.myListings[0];
    assert.equal(createdListing.availabilityPolicy, 'confirmation-30d-v1');
    assert.equal(Date.parse(createdListing.expiresAt) - Date.parse(createdListing.confirmedAt), 30 * 86400000);
    assert.equal(Date.parse(createdListing.confirmationDueAt) - Date.parse(createdListing.confirmedAt), 7 * 86400000);
    await request('/api/market/confirm', { ...auth(buyer), listingId }, { status: 403 });
    await request('/api/market/confirm', { phone: seller.phone, token: buyer.token, listingId }, { status: 401 });
    await request('/api/market/confirm', { ...auth(seller), listingId: 'missing' }, { status: 404 });
    const confirmed = (await request('/api/market/confirm', { ...auth(seller), listingId })).json.myListings.find(item => item.id === listingId);
    assert.equal(confirmed.refreshedAt, createdListing.refreshedAt, 'confirmation preserves exposure timestamp');
    assert.equal(confirmed.needsConfirmation, false);
    const refreshed = (await request('/api/market/refresh', { ...auth(seller), listingId })).json.myListings.find(item => item.id === listingId);
    assert.equal(refreshed.confirmedAt, refreshed.refreshedAt, 'legacy refresh also confirms availability');
    await request('/api/market/confirm', { ...auth(seller), listingId });
    await request('/api/market/refresh', { ...auth(seller), listingId }, { status: 429 });
    await request("/api/market/seller-phone", { listingId }, { status: 401 });
    await request("/api/market/seller-phone", { ...auth(buyer), listingId, isAdmin: true }, { status: 403 });
    await request("/api/market/seller-phone", { phone: seller.phone, token: buyer.token, listingId }, { status: 401 });
    const sellerPhone = await request("/api/market/seller-phone", { ...auth(seller), listingId });
    assert.equal(sellerPhone.json.sellerPhone, seller.phone);
    await request("/api/market/seller-phone", { ...auth(seller), listingId: "missing-listing" }, { status: 404 });
    await request("/api/market/create", {
      ...auth(seller), submissionId: "regression-no-location", title: "缺少定位的商品", speciesCode: "GHG", price: 100
    }, { status: 400 });
    await request("/api/market/create", {
      ...auth(seller),
      submissionId: "regression-blocked-listing",
      title: "黄色网站推广",
      speciesCode: "GHG",
      price: 100
    }, { status: 400 });
    const duplicate = await request("/api/market/create", {
      ...auth(seller),
      submissionId: "regression-submission-1",
      title: "Regression 果核蛋龟",
      speciesCode: "GHG",
      price: 100
    });
    assert.equal(duplicate.json.duplicate, true, "retrying a publish request must not duplicate a product");
    await request('/api/market/list', {}, { status: 401 });
    const shared = await request('/api/market/detail', { listingId });
    assert.equal(shared.json.listing.id, listingId);
    assert.equal(shared.json.listing.sellerIsAdmin, false);
    assert.equal(shared.json.listing.turtleId, '');
    assert.equal(shared.response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(shared.response.headers.get('cache-control'), 'no-store');
    for (const [route, field] of [['impression', 'impressionCount'], ['view', 'viewCount']]) {
      await request('/api/market/' + route, { listingId }, { status: 401 });
      const first = (await request('/api/market/' + route, { ...auth(buyer), listingId })).json;
      const duplicateMetric = (await request('/api/market/' + route, { ...auth(buyer), listingId })).json;
      assert.equal(first[field], Number(shared.json.listing[field]) + 1);
      assert.equal(duplicateMetric[field], first[field]);
    }
    const marketForBuyer = await request("/api/market/list", { ...auth(buyer), thumbnails: true });
    assert.equal(marketForBuyer.json.total, 1);
    assert.equal(marketForBuyer.json.rankingSession, undefined, "legacy clients retain their original list protocol");
    // Seed a completed immutable derivative, then verify protocol opt-in without changing originals.
    const originalMediaPath = new URL(uploadedImage.json.url, base).pathname;
    const originalMediaFile = path.join(runtime, originalMediaPath);
    const mediaStat = await fs.stat(originalMediaFile);
    const derivativeHash = crypto.createHash("sha256").update(`delivery-v1:${originalMediaPath}:${mediaStat.size}:${mediaStat.mtimeMs}`).digest("hex").slice(0, 24);
    const variants = { thumbnailUrl: "/uploads/2026/09/ready-thumb.jpg", displayUrl: "/uploads/2026/09/ready-detail.jpg" };
    await fs.writeFile(path.join(path.dirname(originalMediaFile), `delivery-${derivativeHash}.json`), JSON.stringify({ hash: derivativeHash, variants }));
    const optimizedFeed = await request("/api/market/list", { ...auth(buyer), mediaVariantsVersion: 1 });
    assert.equal(new URL(optimizedFeed.json.listings[0].mediaItems[0].displayUrl, base).pathname, variants.displayUrl);
    assert.equal(optimizedFeed.json.listings[0].mediaItems[0].url, uploadedImage.json.url, "original remains accessible for zoom and old clients");
    const legacyFeed = await request("/api/market/list", auth(buyer));
    assert.equal(legacyFeed.json.listings[0].mediaItems[0].displayUrl, undefined);
    const optimizedDetail = await request("/api/market/detail", { ...auth(buyer), listingId, mediaVariantsVersion: 1 });
    assert.equal(new URL(optimizedDetail.json.listing.mediaItems[0].displayUrl, base).pathname, variants.displayUrl);

    const cheap = await request("/api/market/create", {
      ...auth(seller), submissionId: "ranking-cheaper", title: "另一只果核蛋龟", speciesCode: "GHG",
      stage: "juvenile", gender: "未知", price: 50, city: "南京市", locationSource: "device",
      latitude: 32.0603, longitude: 118.7969, delivery: "仅自提", description: "排序回归测试商品",
      mediaItems: [{url: uploadedImage.json.url, type:"image"}]
    });
    const cheapId = cheap.json.myListings.find(item => item.id !== listingId)?.id;
    assert.ok(cheapId);
    const rankedQuery = {...auth(buyer), rankingVersion:1, priceOrder:"asc", limit:1};
    const rankedFirst = (await request("/api/market/list", rankedQuery)).json;
    assert.equal(rankedFirst.listings[0]?.id, cheapId);
    assert.equal(rankedFirst.hasMore, true);
    assert.ok(rankedFirst.rankingSession);
    const rankedNext = (await request("/api/market/list", {...rankedQuery, offset:rankedFirst.nextOffset, rankingSession:rankedFirst.rankingSession})).json;
    assert.equal(rankedNext.listings[0]?.id, listingId);
    assert.equal(rankedNext.hasMore, false);
    const otherOwner = (await request("/api/market/list", {...rankedQuery, ...auth(seller), offset:1, rankingSession:rankedFirst.rankingSession})).json;
    assert.equal(otherOwner.rankingReset,true);
    const deliveryOnly = (await request("/api/market/list", {...rankedQuery,delivery:"可快递"})).json;
    assert.equal(deliveryOnly.listings[0]?.id,listingId);
    assert.equal(deliveryOnly.total,1);
    const descriptionMatch = (await request("/api/market/list", {...rankedQuery, keyword:"排序回归测试"})).json;
    assert.equal(descriptionMatch.listings[0]?.id,cheapId);
    await request("/api/market/offline", {...auth(seller),listingId:cheapId});
    const relisted = (await request('/api/market/confirm', { ...auth(seller), listingId: cheapId })).json.myListings.find(item => item.id === cheapId);
    assert.equal(relisted.status, 'active');
    assert.equal(relisted.refreshedAt, cheap.json.myListings.find(item => item.id === cheapId).refreshedAt, 'relisting through confirmation does not boost exposure');
    await request('/api/market/offline', { ...auth(seller), listingId: cheapId });
    await request("/api/market/detail", { ...auth(buyer), listingId });
    const wanted = await request("/api/market/want", { ...auth(buyer), listingId });
    assert.equal(wanted.json.wantCount, 1);
    await request("/api/market/status", {
      ...auth(seller),
      listingId,
      status: "sold",
      saleMethod: "自有客户成交",
      salePrice: 100
    });
    const marketAfterSale = await request("/api/market/list", auth(buyer));
    await request('/api/market/confirm', { ...auth(seller), listingId }, { status: 400 });
    assert.equal(marketAfterSale.json.total, 0, "sold listings must be hidden from the public market");
    const removedPage = (await request("/api/market/list", {...rankedQuery,offset:1,rankingSession:rankedFirst.rankingSession})).json;
    assert.equal(removedPage.listings.length,0,"rank snapshots cannot reveal sold or offline listings");
    const sellerAfterSale = await request("/api/account/load", auth(seller));
    assert.ok(sellerAfterSale.json.user.data.ledgerRecords.some(record => record.marketListingId === listingId));

    // Manual sale cities are limited to the authenticated designated account
    // and configured administrator, independently of client-supplied flags.
    const cityUser = await register("17302554044", "City permission fixture");
    const cityPayload = { title: "城市权限测试商品", speciesCode: "GHG", stage: "juvenile", gender: "未知", shellLength: "6", price: 100,
      locationSource: "manual", city: "杭州市", delivery: "可快递", description: "隔离城市权限回归", mediaItems: [{ url: uploadedImage.json.url, type: "image" }] };
    for (const owner of [seller, cityUser]) {
      const created = (await request('/api/market/create', { ...auth(owner), ...cityPayload })).json;
      const item = created.myListings.find(item => item.title === cityPayload.title);
      assert.equal(item.city, '杭州市', 'authorized create must retain a manually selected city without GPS');
      const edited = (await request('/api/market/update', { ...auth(owner), ...cityPayload, listingId: item.id, city: '上海市' })).json;
      assert.equal(edited.myListings.find(listing => listing.id === item.id).city, '上海市');
      const readBack = (await request('/api/market/detail', { ...auth(buyer), listingId: item.id })).json;
      assert.equal(readBack.listing.city, '上海市', 'new reads must preserve the manually edited city');
      await request('/api/market/update', { ...auth(owner), ...cityPayload, listingId: item.id, city: '   ' }, { status: 400 });
      if (owner === cityUser) await request('/api/market/update', { ...auth(cityUser), ...cityPayload, listingId: cheapId }, { status: 403 });
    }
    await request('/api/market/create', { ...auth(buyer), ...cityPayload, isAdmin: true, manualCityAllowed: true }, { status: 400 });
    await request('/api/market/create', { ...cityPayload, phone: cityUser.phone, token: buyer.token }, { status: 401 });
    const ordinaryListing = (await request('/api/market/create', { ...auth(buyer), ...cityPayload, locationSource: 'device', latitude: 32.06, longitude: 118.79 })).json.myListings[0];
    await request('/api/market/update', { ...auth(buyer), ...cityPayload, listingId: ordinaryListing.id, city: '上海市', isAdmin: true }, { status: 400 });
    const ordinaryDetail = (await request('/api/market/detail', { ...auth(buyer), listingId: ordinaryListing.id })).json;
    assert.equal(ordinaryDetail.listing.city, '杭州市', 'denied manual edit must not change ordinary listing');
    await request('/api/account/delete', { ...auth(cityUser), password, confirmation: 'DELETE' });

    await request("/api/community/chat/delete", { ...auth(seller), userId: buyerId });
    await request("/api/account/delete", { ...auth(buyer), password, confirmation: "DELETE" });
    await request("/api/account/delete", { ...auth(seller), password, confirmation: "DELETE" });

    console.log("API workflow regression passed: auth, safe account saves, images, video streaming, community, chat, unread state, and market publishing.");
  } finally {
    if (child && !child.killed) {
      child.kill();
      await new Promise(resolve => child.once("exit", resolve));
    }
    if (testConnection) {
      try { if (testSchema) await testConnection.query(`DROP DATABASE \`${testSchema}\``); }
      finally { await testConnection.end(); }
    }
    assert.equal(path.dirname(path.resolve(runtime)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(runtime).startsWith('turtlekeeper-api-regression-'));
    await fs.rm(runtime, { recursive: true, force: true });
    if (output && process.env.DEBUG_API_REGRESSION === "1") console.error(output);
  }
}

async function writeWorkflowReport(status, error) {
  const folder = path.join(__dirname, '..', 'output', 'api-workflow-qa');
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(path.join(folder, 'results.json'), JSON.stringify({
    status, checkedAt: new Date().toISOString(), platform: process.platform, node: process.version,
    scope: 'Isolated local API server and synthetic records; no production service or user data.',
    ...(error ? { error: { name: error.name, code: error.code, message: error.message, stack: error.stack,
      actual: error.actual, expected: error.expected } } : {})
  }, null, 2) + '\n');
}

main().then(() => writeWorkflowReport('passed')).catch(async error => {
  console.error("API workflow regression failed:", error.stack || error.message);
  process.exitCode = 1;
  try { await writeWorkflowReport('failed', error); }
  catch (reportError) { console.error('Could not save API workflow diagnostics:', reportError.message); }
});
