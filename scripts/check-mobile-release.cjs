'use strict';
const fs = require('node:fs'), path = require('node:path'), { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
// Prefer the reproducible local browser cache if one was installed there.
if (!process.env.PLAYWRIGHT_BROWSERS_PATH && fs.existsSync(path.join(root, '.browser-tests'))) process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(root, '.browser-tests');
function run(script, args = [], extra = {}) {
  const result = spawnSync(process.execPath, [path.join(root, script), ...args], { cwd: root, env: { ...process.env, ...extra }, stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const target = [extra.MOBILE_UI_PLATFORM || extra.COMMUNITY_MOBILE_PLATFORM, extra.BROWSER_ENGINE].filter(Boolean).join('/');
    throw Error(script + ' failed (' + result.status + ')' + (target ? ' [' + target + ']' : ''));
  }
}
const args = process.argv.slice(2);
if (args.some(a => !['--prepared', '--prepare-only'].includes(a)) || args.length > 1) throw Error('Use --prepared or --prepare-only');
if (!args.includes('--prepared')) {
  run('scripts/prepare-android.cjs', [], { TURTLE_ANDROID_UPDATE_CHANNEL: process.env.TURTLE_ANDROID_UPDATE_CHANNEL || 'store' });
  run('node_modules/@capacitor/cli/bin/capacitor', ['copy', 'ios']);
  run('scripts/configure-ios-local-plugins.js');
}
run('scripts/verify-mobile-parity.cjs');
run('scripts/test-mobile-parity.cjs');
run('scripts/verify-ios-build.js', ['--native']);
if (!args.includes('--prepare-only')) {
  const failures = [];
  const serviceChecks = [
    'scripts/test-market-alerts.cjs', 'scripts/test-market-alerts-deploy.cjs', 'scripts/test-community-daily-push.js', 'scripts/test-push-deeplink.js',
    'scripts/test-mediation-applications.cjs',
    'scripts/test-mediation-deploy.cjs',
    'scripts/test-release-history-independence.cjs',
    'scripts/test-feed-server-latency.cjs', 'scripts/test-feed-client-latency.cjs',
    'scripts/test-turtle-share-server.cjs', 'scripts/test-api-request-resilience.cjs',
    'scripts/test-publish-navigation-boundaries.cjs', 'scripts/test-module-loading.cjs', 'scripts/test-account-sync-races.js',
    'scripts/test-feed-loading-recovery.js', 'scripts/test-notification-summary.js',
    'scripts/test-api-workflows.js', 'scripts/test-mysql-records.js', 'scripts/test-mysql-record-api.js',
    'scripts/test-archive-removal-protocol.cjs', 'scripts/test-archive-removal-installer.cjs',
    'scripts/test-production-sms-policy.cjs',
    'scripts/test-team-space.js', 'scripts/test-team-breeding.cjs', 'scripts/test-team-visibility.cjs',
    'scripts/test-reliability-guards.cjs', 'scripts/test-backup-storage.cjs', 'scripts/test-backup-restore.js', 'scripts/test-postrelease-server-audit.cjs',
    'scripts/test-turtle-batches.js', 'scripts/test-loss-accounting.js', 'scripts/test-batch-loss-storage.js',
    'scripts/test-turtle-price-update.js', 'scripts/test-turtle-medical-expense.js',
    'scripts/test-ios-signing.cjs', 'scripts/test-ios-release-readiness.cjs'
  ];
  for (const script of serviceChecks) {
    try { run(script); } catch (e) { failures.push(e.message); }
  }
  // Run both even when the first fails, so one report shows both platforms.
  for (const [platform, engine] of [['ios', 'webkit'], ['android', 'chromium']]) {
    try { run('scripts/test-mobile-layout.cjs', [], { MOBILE_UI_PLATFORM: platform, BROWSER_ENGINE: engine, ANDROID_STRICT: platform === 'android' ? '1' : '0' }); }
    catch (e) { failures.push(e.message); }
  }
  try { run('scripts/test-android-ui.cjs', [], { ANDROID_EXTENDED: '1', ANDROID_TYPOGRAPHY: '1', ANDROID_CARDS: '1', ANDROID_LEDGER: '1' }); }
  catch (e) { failures.push(e.message); }
  for (const script of ['scripts/test-ios-tab-scroll.cjs', 'scripts/test-active-dialog-layout.cjs', 'scripts/test-release-notes.cjs']) {
    try { run(script, [], { BROWSER_ENGINE: 'webkit' }); } catch (e) { failures.push(e.message); }
  }
  for (const platform of ['ios', 'android']) {
    for (const script of ['scripts/test-ledger-batch-picker-ui.js', 'scripts/test-turtle-batches-ui.js', 'scripts/test-growth-record-dates.cjs']) {
      try { run(script, [], { MOBILE_UI_PLATFORM: platform, BROWSER_ENGINE: platform === 'ios' ? 'webkit' : 'chromium' }); }
      catch (e) { failures.push(e.message); }
    }
    try { run('scripts/test-adaptive-page-ui.cjs', [], { MOBILE_UI_PLATFORM: platform, BROWSER_ENGINE: platform === 'ios' ? 'webkit' : 'chromium' }); }
    catch (e) { failures.push(e.message); }
    try { run('scripts/test-species-modules.cjs', [], { MOBILE_UI_PLATFORM: platform, BROWSER_ENGINE: platform === 'ios' ? 'webkit' : 'chromium' }); }
    catch (e) { failures.push(e.message); }
    try {
      run('scripts/test-navigation-lifecycle.cjs', [], {
        MOBILE_UI_PLATFORM: platform,
        BROWSER_ENGINE: platform === 'ios' ? 'webkit' : 'chromium',
        NAVIGATION_TEST_FILTER: 'keeps contact bar aligned,market detail native return,native continuous drag,global native,gesture return is available,registered pages restore'
      });
    } catch (e) { failures.push(e.message); }
    try { run('scripts/test-market-alerts-ui.cjs', [], { MOBILE_UI_PLATFORM: platform, BROWSER_ENGINE: platform === 'ios' ? 'webkit' : 'chromium' }); }
    catch (e) { failures.push(e.message); }
    try { run('scripts/test-mediation-applications-ui.cjs', [], { MOBILE_UI_PLATFORM: platform, BROWSER_ENGINE: platform === 'ios' ? 'webkit' : 'chromium' }); }
    catch (e) { failures.push(e.message); }
    try { run('scripts/test-team-refresh-races.cjs', [], { MOBILE_UI_PLATFORM: platform, BROWSER_ENGINE: platform === 'ios' ? 'webkit' : 'chromium' }); }
    catch (e) { failures.push(e.message); }
    for (const script of ['scripts/test-community-chat-keyboard-ui.cjs', 'scripts/test-feed-updates-ui.cjs', 'scripts/test-publishing-drafts.cjs', 'scripts/test-ui-experience.cjs', 'scripts/test-module-editing-ux.cjs', 'scripts/test-weather-reminders-ui.cjs', 'scripts/test-navigation-freshness.cjs', 'scripts/test-chat-send-gesture-ui.cjs', 'scripts/test-client-mutation-races.cjs', 'scripts/test-data-reliability.cjs', 'scripts/test-media-attribute-safety.cjs', 'scripts/test-single-device-ui.cjs', 'scripts/test-registration-state-ui.cjs', 'scripts/test-message-cache-ui.cjs']) {
      try { run(script, [], { MOBILE_UI_PLATFORM: platform, COMMUNITY_MOBILE_PLATFORM: platform, BROWSER_ENGINE: platform === 'ios' ? 'webkit' : 'chromium' }); }
      catch (e) { failures.push(e.message); }
    }
    try { run('scripts/test-community-page-polish.cjs', ['--bundle'], { BROWSER_ENGINE: platform === 'ios' ? 'webkit' : 'chromium' }); }
    catch (e) { failures.push(e.message); }
    try { run('scripts/test-community-release-138.cjs', [], { BROWSER_ENGINE: platform === 'ios' ? 'webkit' : 'chromium' }); }
    catch (e) { failures.push(e.message); }
    try { run('scripts/test-archive-filter-scroll.cjs', [], { BROWSER_ENGINE: platform === 'ios' ? 'webkit' : 'chromium' }); }
    catch (e) { failures.push(e.message); }
    try { run('scripts/test-archive-removal-client.cjs', [], { BROWSER_ENGINE: platform === 'ios' ? 'webkit' : 'chromium' }); }
    catch (e) { failures.push(e.message); }
    try { run('scripts/test-archive-save-recovery.cjs', [], { BROWSER_ENGINE: platform === 'ios' ? 'webkit' : 'chromium' }); }
    catch (e) { failures.push(e.message); }
    try { run('scripts/test-operations-tabs.cjs', [], { BROWSER_ENGINE: platform === 'ios' ? 'webkit' : 'chromium' }); }
    catch (e) { failures.push(e.message); }
    try { run('scripts/test-input-keyboard-scroll.cjs', [], { BROWSER_ENGINE: platform === 'ios' ? 'webkit' : 'chromium' }); }
    catch (e) { failures.push(e.message); }
    try { run('scripts/test-input-focus-motion.cjs', [], { BROWSER_ENGINE: platform === 'ios' ? 'webkit' : 'chromium' }); }
    catch (e) { failures.push(e.message); }
    try { run('scripts/test-native-input-viewport.cjs', [], { MOBILE_UI_PLATFORM: platform, BROWSER_ENGINE: platform === 'ios' ? 'webkit' : 'chromium' }); }
    catch (e) { failures.push(e.message); }
    try { run('scripts/test-team-editing-details.cjs', [], { BROWSER_ENGINE: platform === 'ios' ? 'webkit' : 'chromium' }); }
    catch (e) { failures.push(e.message); }
    try { run('scripts/test-bulk-measurements.cjs', [], { MOBILE_UI_PLATFORM: platform, BROWSER_ENGINE: platform === 'ios' ? 'webkit' : 'chromium' }); }
    catch (e) { failures.push(e.message); }
    try { run('scripts/test-community-single-photo.cjs', [], { BROWSER_ENGINE: platform === 'ios' ? 'webkit' : 'chromium' }); }
    catch (e) { failures.push(e.message); }
    try { run('scripts/test-turtle-emotes-ui.cjs', [], { EMOTE_PLATFORM: platform, BROWSER_ENGINE: platform === 'ios' ? 'webkit' : 'chromium' }); }
    catch (e) { failures.push(e.message); }
    try { run('scripts/test-web-community-detail.cjs', [], { COMMUNITY_MOBILE_PLATFORM: platform, BROWSER_ENGINE: platform === 'ios' ? 'webkit' : 'chromium' }); }
    catch (e) { failures.push(e.message); }
    try { run('scripts/test-discovery-workspace.cjs', [], { MOBILE_UI_PLATFORM: platform, BROWSER_ENGINE: platform === 'ios' ? 'webkit' : 'chromium' }); }
    catch (e) { failures.push(e.message); }
    try { run('scripts/test-form-intrinsic-layout.cjs', [], { MOBILE_UI_PLATFORM: platform, BROWSER_ENGINE: platform === 'ios' ? 'webkit' : 'chromium' }); }
    catch (e) { failures.push(e.message); }
    try { run('scripts/test-form-intrinsic-layout.cjs', [], { MOBILE_UI_PLATFORM: platform, BROWSER_ENGINE: platform === 'ios' ? 'webkit' : 'chromium', FORM_ERRORS: '1' }); }
    catch (e) { failures.push(e.message); }
    try { run('scripts/test-module-workspaces.cjs', [], { MOBILE_UI_PLATFORM: platform, BROWSER_ENGINE: platform === 'ios' ? 'webkit' : 'chromium' }); }
    catch (e) { failures.push(e.message); }
    try { run('scripts/test-market-publish-layout.cjs', [], { MOBILE_UI_PLATFORM: platform, BROWSER_ENGINE: platform === 'ios' ? 'webkit' : 'chromium' }); }
    catch (e) { failures.push(e.message); }
    try { run('scripts/test-visual-placeholders-ui.cjs', [], { MOBILE_UI_PLATFORM: platform, BROWSER_ENGINE: platform === 'ios' ? 'webkit' : 'chromium' }); }
    catch (e) { failures.push(e.message); }
    try { run('scripts/test-breeding-covers-ui.cjs', [], { MOBILE_UI_PLATFORM: platform, BROWSER_ENGINE: platform === 'ios' ? 'webkit' : 'chromium' }); }
    catch (e) { failures.push(e.message); }
    try { run('scripts/test-feed-media-delivery-ui.cjs', [], { MOBILE_UI_PLATFORM: platform, BROWSER_ENGINE: platform === 'ios' ? 'webkit' : 'chromium' }); }
    catch (e) { failures.push(e.message); }
    try { run('scripts/test-turtle-share-ui.cjs', [], { MOBILE_UI_PLATFORM: platform, BROWSER_ENGINE: platform === 'ios' ? 'webkit' : 'chromium' }); }
    catch (e) { failures.push(e.message); }
    try { run('scripts/test-archive-price-privacy-ui.cjs', [], { MOBILE_UI_PLATFORM: platform, BROWSER_ENGINE: platform === 'ios' ? 'webkit' : 'chromium' }); }
    catch (e) { failures.push(e.message); }
    try { run('scripts/test-home-filter-stats-ui.cjs', [], { MOBILE_UI_PLATFORM: platform, BROWSER_ENGINE: platform === 'ios' ? 'webkit' : 'chromium' }); }
    catch (e) { failures.push(e.message); }
    try { run('scripts/test-android-ledger-toolbar.cjs', [], { MOBILE_UI_PLATFORM: platform, BROWSER_ENGINE: platform === 'ios' ? 'webkit' : 'chromium' }); }
    catch (e) { failures.push(e.message); }
  }
  for (const script of ['scripts/test-android-fixed-navigation.cjs', 'scripts/test-android-native-boundaries.cjs', 'scripts/test-file-export.js', 'scripts/test-android-push-client.cjs', 'scripts/test-android-push.cjs', 'scripts/test-app-update-policy.cjs']) {
    try { run(script); } catch (e) { failures.push(e.message); }
  }
  if (failures.length) {
    for (const engine of ['webkit', 'chromium']) {
      if (!failures.some(message => message.startsWith('scripts/test-input-focus-motion.cjs failed') && message.includes('[' + engine + ']'))) continue;
      const file = path.join(root, 'output', 'input-focus-motion' + (engine === 'webkit' ? '-webkit' : '') + '.json');
      if (fs.existsSync(file)) console.error('FAILED INPUT FOCUS DETAILS ' + engine + ': ' + fs.readFileSync(file, 'utf8'));
    }
    if (failures.some(message => message.startsWith('scripts/test-api-workflows.js failed'))) {
      const file = path.join(root, 'output/api-workflow-qa/results.json');
      if (fs.existsSync(file)) {
        const report = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (report.status === 'failed') console.error('FAILED API WORKFLOW DETAILS: ' + JSON.stringify(report));
      }
    }
    // Keep actionable page details next to the final failure, even when later
    // checks produced several screens of otherwise successful output.
    for (const [platform, engine] of [['ios', 'webkit'], ['android', 'chromium']]) {
      const file = path.join(root, 'output/mobile-qa', platform + '-' + engine, 'results.json');
      if (!fs.existsSync(file)) continue;
      const report = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (report.status !== 'failed') continue;
      console.error('FAILED PAGE DETAILS ' + platform + '/' + engine + ': ' + JSON.stringify({
        errors: report.errors,
        failures: report.failures.map(({ dataset, route, width, height, theme, problems }) => ({ dataset, route, width, height, theme, problems }))
      }));
    }
    throw Error('Mobile release checks failed:\n' + failures.join('\n'));
  }
  console.log('PASS mobile release checks: current shared resources, iOS/WebKit and Android/Chromium layouts, push and update isolation. Native-device testing is still required.');
}
