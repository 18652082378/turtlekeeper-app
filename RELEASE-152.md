# iOS 1.2.6 (152) — startup compatibility hotfix

Based on the frozen 151 source; 149/150/151 remain unchanged. Migrates the existing Capacitor Main storyboard to a single UIScene window. Keeps APNs registration callbacks and the existing Capacitor proxy for cold/warm links; exposes the scene window to the Keyboard plugin. No data schema, archive, media, login or cloud-save logic changes.

## Validation

- Full local mobile gate exited 0: 593 shared assets, 880 iOS/WebKit and 2640 Android/Chromium layout checks, existing save/draft/retry/navigation/keyboard regressions. Release notes passed both engines.
- Negative fixtures reject absent/incorrect Scene configuration, a missing compiled delegate and unbundled storyboard.
- Native workflow 48280813337 passed all three jobs: original 151 reproduces the specific missing-Scene native assertion on iOS 27; candidate 152 passes native window rendering, keyboard input, foreground draft retention and repeated cold launch on iOS 26 and 27.
- Runtime sources match tested commit 693d9b1bb06737510ddfebd3d973698597241bdd; only verification documents changed afterwards.

Native evidence: https://github.com/18652082378/turtlekeeper-app/actions/runs/48280813337
Local evidence: output-152-mobile-check.log, output-152-mobile-check.exit.txt, output-152-notes-chromium.log, output/release-acceptance/.

Earlier diagnostic failures are retained, not counted as passes: first runner lacked SDK 27; the temporary UI target initially had an empty product name; one baseline repeat did not satisfy the specific assertion check. The final run retained the same application/assertions and all checks passed.

## Limits and delivery

Fresh simulators only, with production API disabled. iOS 26 uses Xcode 26.6; iOS 27 uses Xcode 27.2. Affected users' OS versions remain unknown; no claim that every reported crash or all native-device behavior is resolved. Notification taps, purchase flows and universal-link handoff still need device acceptance.

Signed Codemagic build and App Store Connect upload have not yet run for 152.
