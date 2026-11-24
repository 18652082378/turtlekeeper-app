'use strict';
// Surgical service-only hotfix. Never reads or writes account data or credentials.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const OLD = `  const hasBase = Boolean(body.baseDataRevision || body.baseUpdatedAt);
  const changedWithoutBase = !hasBase && existingData.turtles.some(item => item?.id && !incomingTurtleIds.has(String(item.id)));
  if (changedWithoutBase) {
    return sendJson(res, 409, { ok: false, code: "ACCOUNT_DATA_CONFLICT", message: "删除或移出档案前需要核对云端版本，请更新应用并重新同步" });
  }`;
const NEXT = `  // A full snapshot is not a delete command, even with a current revision.
  // Require explicit intent for every removed identity; counts cannot detect
  // replacing two newly entered turtles with two stale records.
  const removedTurtleIds = existingData.turtles.filter(item => item?.id && !incomingTurtleIds.has(String(item.id))).map(item => String(item.id));
  const requestedRemovals = body.removedTurtleIds;
  const validRemovalIntent = typeof body.baseDataRevision === "string" && body.baseDataRevision.length > 0
    && Array.isArray(requestedRemovals) && requestedRemovals.length <= 10000
    && requestedRemovals.every(id => typeof id === "string" && id.length > 0 && id.length <= 256)
    && removedTurtleIds.every(id => requestedRemovals.includes(id));
  if (removedTurtleIds.length && !validRemovalIntent) {
    return sendJson(res, 409, { ok: false, code: "ARCHIVE_REMOVAL_NOT_CONFIRMED", message: "保存内容缺少已有档案，已停止覆盖云端；请更新应用后确认删除或售出操作，本机新增记录请保留" });
  }`;
function ensure(ok, message) { if (!ok) throw Error(message); }
function patchSource(original) {
  const source = original.replace(/\r\n/g, '\n');
  const start = source.indexOf('async function handleSaveAccount(');
  const end = source.indexOf('\n}', start);
  ensure(start >= 0 && end > start, 'UNRECOGNIZED_SAVE_HANDLER');
  const handler = source.slice(start, end);
  ensure(handler.includes('await writeDatabase(db);') && handler.includes('accountDataRevision(user)'), 'DURABLE_WRITE_GUARD_MISSING');
  if (source.split(NEXT).length === 2 && !source.includes(OLD)) return original;
  ensure(source.split(OLD).length === 2, 'SOURCE_DIFFERS_FROM_REVIEWED_GUARD');
  const next = source.replace(OLD, () => NEXT);
  new vm.Script(next, { filename: 'server.js' });
  return original.includes('\r\n') ? next.replace(/\n/g, '\r\n') : next;
}
function atomicWrite(file, bytes, mode) {
  const temporary = `${file}.archive-guard-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    const descriptor = fs.openSync(temporary, 'wx', mode);
    try { fs.writeFileSync(descriptor, bytes); fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
    fs.renameSync(temporary, file);
    if (process.platform !== 'win32') {
      const parent = fs.openSync(path.dirname(file), 'r');
      try { fs.fsyncSync(parent); } finally { fs.closeSync(parent); }
    }
  } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
}
async function install({ root = '/www/turtlekeeper-app', apply = false,
  run = args => execFileSync('pm2', args, { encoding: 'utf8', timeout: 45000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }),
  request = async (port, route, payload) => {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, {
      ...(payload ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) } : {}),
      signal: AbortSignal.timeout(4000), redirect: 'error'
    });
    return { status: response.status, body: await response.json() };
  }
} = {}) {
  const entry = path.resolve(root, 'server', 'server.js');
  ensure(fs.realpathSync(entry) === entry, 'SERVER_PATH_IS_NOT_REAL');
  const processes = JSON.parse(run(['jlist'])).filter(item => item.name === 'turtlekeeper-api');
  ensure(processes.length === 1, 'EXPECTED_ONE_API_PROCESS');
  const app = processes[0];
  ensure(app.pm2_env.status === 'online' && app.pm2_env.pm_exec_path === entry && app.pm2_env.exec_mode === 'fork_mode', 'API_PROCESS_PREFLIGHT_FAILED');
  const port = Number(app.pm2_env.env?.PORT || app.pm2_env.PORT || 8787);
  ensure(Number.isInteger(port) && port > 0 && port < 65536, 'INVALID_API_PORT');
  const original = fs.readFileSync(entry, 'utf8');
  const next = patchSource(original);
  const health = await request(port, '/api/app/version');
  ensure(health.status === 200 && health.body?.ok === true, 'PRE_INSTALL_HEALTH_FAILED');
  if (original === next) return { status: 'already-installed', serviceRestarted: false };
  if (!apply) return { status: 'compatible', applied: false, oldClientAddEdit: 'preserved', oldClientArchiveRemoval: 'rejected-until-client-update' };
  const info = fs.statSync(entry);
  const backup = `${entry}.pre-archive-guard-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.bak`;
  const disk = fs.statfsSync(path.dirname(entry));
  ensure(Number(disk.bavail) * Number(disk.bsize) > Buffer.byteLength(original) * 3 + 1024 * 1024, 'CODE_BACKUP_SPACE_INSUFFICIENT');
  const descriptor = fs.openSync(backup, 'wx', 0o600);
  try { fs.writeFileSync(descriptor, original); fs.fsyncSync(descriptor); } finally { fs.closeSync(descriptor); }
  ensure(hash(fs.readFileSync(backup)) === hash(original), 'CODE_BACKUP_VERIFICATION_FAILED');
  ensure(hash(fs.readFileSync(entry)) === hash(original), 'CODE_CHANGED_DURING_PREFLIGHT');
  try {
    atomicWrite(entry, next, info.mode & 0o777);
    run(['restart', String(app.pm_id)]);
    let healthy = false;
    for (let i = 0; i < 10 && !healthy; i++) {
      try {
        const version = await request(port, '/api/app/version');
        const unauthenticated = await request(port, '/api/account/save', { phone: '', token: '', data: {} });
        healthy = version.status === 200 && version.body?.ok === true && unauthenticated.status === 401;
      } catch {}
      if (!healthy) await new Promise(resolve => setTimeout(resolve, 500));
    }
    ensure(healthy && hash(fs.readFileSync(entry)) === hash(next), 'POST_INSTALL_HEALTH_FAILED');
    return { status: 'installed', changed: ['server/server.js'], codeBackup: path.basename(backup),
      apiChecks: 'passed', accountDataWritten: false, sourceSha256: hash(next) };
  } catch {
    if (hash(fs.readFileSync(entry)) === hash(original)) throw Error('DEPLOY_FAILED_ORIGINAL_CODE_UNCHANGED');
    ensure(hash(fs.readFileSync(entry)) === hash(next), 'DEPLOY_FAILED_EXTERNAL_CODE_CHANGE_NO_AUTO_ROLLBACK');
    atomicWrite(entry, original, info.mode & 0o777);
    try { run(['restart', String(app.pm_id)]); }
    catch { throw Error('DEPLOY_FAILED_CODE_RESTORED_SERVICE_RESTART_NEEDED'); }
    throw Error('DEPLOY_FAILED_PREVIOUS_CODE_RESTORED');
  }
}
module.exports = { patchSource, install, OLD, NEXT };
if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.some(arg => !['--check', '--apply'].includes(arg)) || args.length > 1) throw Error('Use --check or --apply');
  install({ apply: args.includes('--apply') }).then(result => console.log(JSON.stringify(result, null, 2)))
    .catch(error => { console.error(JSON.stringify({ installed: false, reason: error.message })); process.exitCode = 1; });
}
