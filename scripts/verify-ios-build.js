const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const plist = require("plist");

const root = path.resolve(__dirname, "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");
require('./verify-notification-extension.cjs').verifyNotificationExtension(root, read);
const version = JSON.parse(read("package.json")).version;
assert.equal(JSON.parse(read('capacitor.config.json')).plugins.Keyboard.resize, 'none', 'iOS keyboard must not perform a delayed second root resize');
assert.match(read('ios/App/App/TurtleEdgeBackPlugin.swift'), /keyboardWillChangeFrameNotification/, 'Native keyboard frame notifications must remain connected');
assert.match(read('ios/App/App/TurtleEdgeBackPlugin.swift'), /keyboardAnimationDurationUserInfoKey/, 'Keyboard motion must use the native animation duration');
assert.match(read('app.js'), /turtle-native-keyboard-frame/, 'Native keyboard frame geometry must reach the UI');
const project = read("ios/App/App.xcodeproj/project.pbxproj");
// A successful Xcode archive alone does not prove the app can launch: SDK 27
// requires scene adoption. Check the storyboard and the compiled delegate too.
const info = plist.parse(read('ios/App/App/Info.plist'));
const scenes = info.UIApplicationSceneManifest;
assert.equal(scenes?.UIApplicationSupportsMultipleScenes, false, 'Keep one app window in the Scene lifecycle');
const sceneConfigs = scenes?.UISceneConfigurations?.UIWindowSceneSessionRoleApplication;
assert.equal(sceneConfigs?.length, 1, 'Missing or ambiguous application Scene configuration');
assert.equal(sceneConfigs[0].UISceneDelegateClassName, '$(PRODUCT_MODULE_NAME).SceneDelegate', 'Incorrect Scene delegate class');
assert.equal(sceneConfigs[0].UISceneStoryboardFile, 'Main', 'Scene must load the existing Main storyboard');
assert.ok(!Object.hasOwn(info, 'UIMainStoryboardFile'), 'Legacy app storyboard must not own the Scene window');
assert.match(read('ios/App/App/AppDelegate.swift'), /class SceneDelegate:\s*UIResponder,\s*UIWindowSceneDelegate/, 'Scene delegate is missing from the compiled AppDelegate source');
assert.match(read('ios/App/App/Base.lproj/Main.storyboard'), /customClass="CAPBridgeViewController"\s+customModule="Capacitor"/, 'Scene storyboard must load the Capacitor bridge');
const compiledSources = project.slice(project.indexOf('/* Begin PBXSourcesBuildPhase section */'), project.indexOf('/* End PBXSourcesBuildPhase section */'));
assert.ok(compiledSources.includes('AppDelegate.swift in Sources'), 'Scene delegate source is not compiled');
const sceneResources = project.slice(project.indexOf('/* Begin PBXResourcesBuildPhase section */'), project.indexOf('/* End PBXResourcesBuildPhase section */'));
assert.ok(sceneResources.includes('Main.storyboard in Resources'), 'Scene storyboard is not bundled');
const versions = [...project.matchAll(/MARKETING_VERSION\s*=\s*([^;]+);/g)].map(match => match[1].trim());
const builds = [...project.matchAll(/CURRENT_PROJECT_VERSION\s*=\s*(\d+);/g)].map(match => Number(match[1]));
// User-supplied 龟友手账 artwork, exported as an opaque 1024px icon.
// Check the actual Xcode catalog, rather than a separate Android/logo source.
const iconDir = 'ios/App/App/Assets.xcassets/AppIcon.appiconset';
const iconCatalog = JSON.parse(read(`${iconDir}/Contents.json`));
assert.equal(iconCatalog.images.length, 1, 'Review every iOS icon variant before release');
const iconFile = iconCatalog.images[0].filename;
assert.equal(iconFile, 'AppIcon-512@2x.png', 'Unexpected iOS icon catalog file');
const iconBytes = fs.readFileSync(path.join(root, iconDir, iconFile));
assert.equal(crypto.createHash('sha256').update(iconBytes).digest('hex'),
  '9acdcd3907816ebca33394916471afb5ffe9e81b3b9d598f83d289a307da8a91',
  'iOS icon differs from the approved 龟友手账 artwork');
assert.equal(iconBytes.readUInt32BE(16), 1024, 'iOS icon must be 1024px wide');
assert.equal(iconBytes.readUInt32BE(20), 1024, 'iOS icon must be 1024px high');
assert.equal(iconBytes[25], 2, 'iOS icon must be RGB without alpha');
assert.match(read('ios/App/App/Info.plist'), /<key>CFBundleDisplayName<\/key>\s*<string>龟友手账<\/string>/, 'Keep the installed app name 龟友手账');
assert.ok(versions.length && versions.every(value => value === version), "Debug/Release marketing versions must match package.json");
assert.ok(builds.length && builds.every(value => value === builds[0]), "Debug/Release build numbers must match");
for (const file of ["config.js", "www/config.js"]) {
  assert.equal(Number(read(file).match(/TURTLE_APP_BUILD\s*=\s*(\d+)/)?.[1]), builds[0], `${file} build number differs from Xcode`);
  assert.equal(read(file).match(/TURTLE_APP_VERSION\s*=\s*["']([^"']+)/)?.[1], version, `${file} update notes version differs from package.json`);
}
function filesUnder(folder) {
  return fs.readdirSync(path.join(root, folder), { withFileTypes: true }).flatMap(item => {
    const file = `${folder}/${item.name}`;
    return item.isDirectory() ? filesUnder(file) : [file];
  });
}
// Check all shipped web files, not a hand-picked subset that misses new UI
// modules, policy pages or binary assets. Hash comparisons keep errors concise.
const bundledSources = [...require('./web-asset-manifest.cjs'), ...filesUnder("assets")].sort();
const hash = file => crypto.createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex');
for (const file of bundledSources) {
  assert.equal(hash(`www/${file}`), hash(file), `Stale web asset: ${file}`);
}
assert.equal(filesUnder('www').map(file => file.slice(4)).sort().join('\n'), bundledSources.join('\n'), 'www contains missing or unexpected release files');
for (const match of read('index.html').matchAll(/(?:src|href)=["']\.\/([^"']+)/g)) {
  const file = match[1].split(/[?#]/)[0];
  assert.ok(bundledSources.includes(file), `Entry references an unbundled asset: ${file}`);
}
assert.ok(read('index.html').includes('./assets/team-space.js'), 'Team page script is missing from the app');
const purchases = read('ios/App/App/TurtlePurchasesPlugin.swift');
for (const product of ['keyoushouzhang.team.monthly', 'keyoushouzhang.team.yearly']) {
  assert.ok(purchases.includes(product) && read('server/apple-team-purchases.js').includes(product), `Missing product: ${product}`);
}
assert.ok(project.includes('TurtlePurchasesPlugin.swift in Sources'), 'StoreKit plugin is not compiled by Xcode');
assert.ok(project.includes('com.apple.InAppPurchase = { enabled = 1; }'), 'In-App Purchase capability is missing');
assert.ok(read('scripts/configure-ios-local-plugins.js').includes('plugins.add("TurtlePurchasesPlugin")'), 'StoreKit plugin registration is missing');
const localPlugins = fs.readdirSync(path.join(root, 'ios/App/App')).filter(file => /^Turtle\w+Plugin\.swift$/.test(file)).map(file => file.replace(/\.swift$/, ''));
const sourcePhases = project.slice(project.indexOf('/* Begin PBXSourcesBuildPhase section */'), project.indexOf('/* End PBXSourcesBuildPhase section */'));
for (const plugin of localPlugins) {
  assert.ok(sourcePhases.includes(`${plugin}.swift in Sources`), `${plugin} is not compiled by Xcode`);
  assert.ok(read('scripts/configure-ios-local-plugins.js').includes(`plugins.add("${plugin}")`), `${plugin} is missing from the local plugin configurator`);
}
// Apple lists contentModificationDateKey under FileTimestamp. This plugin
// inspects only its own app-container cache, matching the C617.1 reason.
const privacy = plist.parse(read('ios/App/App/PrivacyInfo.xcprivacy'));
const timestamp = privacy.NSPrivacyAccessedAPITypes?.find(item => item.NSPrivacyAccessedAPIType === 'NSPrivacyAccessedAPICategoryFileTimestamp');
assert.ok(timestamp?.NSPrivacyAccessedAPITypeReasons?.includes('C617.1'), 'File timestamp privacy reason C617.1 is missing');
const privacyReference = project.match(/([A-F0-9]+) \/\* PrivacyInfo\.xcprivacy \*\/ = \{isa = PBXFileReference;[^\n]*path = PrivacyInfo\.xcprivacy;/)?.[1];
const privacyBuild = privacyReference && project.match(new RegExp(`([A-F0-9]+) /\\* PrivacyInfo\\.xcprivacy in Resources \\*/ = \\{isa = PBXBuildFile; fileRef = ${privacyReference} `))?.[1];
const resourcesPhase = project.slice(project.indexOf('/* Begin PBXResourcesBuildPhase section */'), project.indexOf('/* End PBXResourcesBuildPhase section */'));
assert.ok(privacyBuild && resourcesPhase.includes(`${privacyBuild} /* PrivacyInfo.xcprivacy in Resources */`), 'PrivacyInfo.xcprivacy is missing from Xcode Resources');
for (const workflow of ['.github/workflows/ios-check.yml', 'codemagic.yaml']) {
  assert.match(read(workflow), /npx cap sync ios[\s\S]*node scripts\/configure-ios-local-plugins\.js[\s\S]*node scripts\/verify-ios-build\.js --native/, `iOS workflow ${workflow} must configure plugins and verify native assets after sync`);
}
assert.match(read('codemagic.yaml'), /node scripts\/verify-ios-signing\.cjs\s*\r?\n\s*xcode-project use-profiles --archive-method app-store\s*\r?\n\s*node scripts\/verify-ios-signing\.cjs --applied[\s\S]*- name: Build IPA/, 'Codemagic must validate both installed and applied signing profiles before Build IPA');
if (process.argv.includes('--native')) {
  const native = JSON.parse(read('ios/App/App/capacitor.config.json'));
  assert.ok(native.packageClassList.includes('KeyboardPlugin'), 'Keyboard plugin is missing from the iOS bundle');
  assert.equal(native.plugins.Keyboard.resize, 'none', 'Synced keyboard viewport ownership is stale');
  assert.match(read('ios/App/CapApp-SPM/Package.swift'), /\.product\(name: "CapacitorKeyboard", package: "CapacitorKeyboard"\)/, 'Keyboard package is not linked into the iOS target');
  for (const plugin of localPlugins) assert.ok(native.packageClassList.includes(plugin), `Synced iOS plugin registration is missing: ${plugin}`);
  for (const file of bundledSources) {
    assert.equal(hash(`ios/App/App/public/${file}`), hash(`www/${file}`), `Stale native asset: ${file}`);
  }
}
// Validate the bundled files themselves; adding a species must not break a
// cloud build because an old hard-coded image count was left behind.
const images = fs.readdirSync(path.join(root, "assets/species")).filter(file => file.endsWith(".jpg"));
assert.ok(images.length > 0, "No bundled species images");
for (const file of [...images, "manifest.json"]) {
  assert.ok(fs.readFileSync(path.join(root, "assets/species", file)).equals(
    fs.readFileSync(path.join(root, "www/assets/species", file))), `Missing or stale species asset: ${file}`);
}
console.log(`Verified iOS ${version} (${builds[0]}): ${bundledSources.length} matching web assets, ${images.length} bundled species photos, ${localPlugins.length} local plugins and the app privacy manifest. Xcode compilation/signing is not performed by this check.`);
