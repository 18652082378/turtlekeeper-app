'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { patchSource, install, OLD, NEXT } = require('./install-archive-removal-guard.cjs');
const root = path.resolve(__dirname, '..');
const hardened = fs.readFileSync(path.join(root, 'server/server.js'), 'utf8').replace(/\r\n/g, '\n');
assert.equal(hardened.split(NEXT).length, 2, 'hotfix and full server implement the same guard');
const original = hardened.replace(NEXT, OLD);
assert.equal(patchSource(original), hardened);
assert.equal(patchSource(hardened), hardened);
assert.equal(patchSource(original.replace(/\n/g, '\r\n')), hardened.replace(/\n/g, '\r\n'));
assert.throws(() => patchSource(original.replace('const hasBase = Boolean', 'const hasBase = !!')), /SOURCE_DIFFERS/);
const brokenHandler = original.replace('    await writeDatabase(db);\n  } catch (error) {\n    console.error("档案保存未确认提交："', '    writeDatabase(db);\n  } catch (error) {\n    console.error("档案保存未确认提交："');
assert.throws(() => patchSource(brokenHandler), /DURABLE_WRITE_GUARD_MISSING/);
(async () => {
  // macOS commonly exposes /private/var through the /var temporary alias.
  // The installer deliberately requires a real root, so canonicalize fixtures too.
  const temporaryRoot = fs.realpathSync(os.tmpdir());
  const temp = fs.mkdtempSync(path.join(temporaryRoot, 'tk-archive-installer-'));
  try {
    const entry = path.join(temp, 'server', 'server.js'); fs.mkdirSync(path.dirname(entry));
    let restarts = 0, failFirstRestart = false;
    const run = args => {
      if (args[0] === 'jlist') return JSON.stringify([{ name: 'turtlekeeper-api', pm_id: 7,
        pm2_env: { status: 'online', exec_mode: 'fork_mode', pm_exec_path: entry, PORT: 8787 } }]);
      assert.deepEqual(args, ['restart', '7']); restarts++;
      if (failFirstRestart) { failFirstRestart = false; throw Error('simulated restart failure'); }
      return '';
    };
    const request = async (port, route) => {
      assert.equal(port, 8787);
      return route === '/api/app/version' ? { status: 200, body: { ok: true } } : { status: 401, body: { ok: false } };
    };
    const options = { root: temp, run, request };
    fs.writeFileSync(entry, original);
    assert.equal((await install(options)).status, 'compatible');
    assert.equal(fs.readFileSync(entry, 'utf8'), original);
    assert.equal(restarts, 0);
    const installed = await install({ ...options, apply: true });
    assert.equal(installed.status, 'installed');
    assert.equal(installed.accountDataWritten, false);
    assert.equal(fs.readFileSync(entry, 'utf8'), hardened);
    assert.equal(fs.readFileSync(path.join(path.dirname(entry), installed.codeBackup), 'utf8'), original);
    assert.equal((await install({ ...options, apply: true })).status, 'already-installed');
    assert.equal(restarts, 1, 'idempotent install cannot restart again');
    fs.writeFileSync(entry, original); failFirstRestart = true;
    await assert.rejects(install({ ...options, apply: true }), /PREVIOUS_CODE_RESTORED/);
    assert.equal(fs.readFileSync(entry, 'utf8'), original);
    assert.equal(restarts, 3, 'failed restart restores code and restarts the prior version');
    await assert.rejects(install({ ...options, run: () => '[]', apply: true }), /EXPECTED_ONE_API_PROCESS/);
    assert.equal(fs.readFileSync(entry, 'utf8'), original);
    const alias = path.join(temp, 'alias-root');
    fs.symlinkSync(temp, alias, process.platform === 'win32' ? 'junction' : 'dir');
    try {
      await assert.rejects(install({ ...options, root: alias, apply: true }), /SERVER_PATH_IS_NOT_REAL/);
      assert.equal(restarts, 3, 'an alias must be rejected before any restart');
      assert.equal(fs.readFileSync(entry, 'utf8'), original);
    } finally { fs.unlinkSync(alias); }
    console.log('PASS: surgical hotfix parity, syntax, CRLF, unknown-source refusal, dry run, verified backup, idempotence and restart rollback. No production service touched.');
  } finally {
    assert.equal(path.dirname(path.resolve(temp)), temporaryRoot);
    assert.ok(path.basename(temp).startsWith('tk-archive-installer-'));
    fs.rmSync(temp, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
