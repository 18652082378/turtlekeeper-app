# iOS 1.2.5 (151) — interaction follow-up

Based on the frozen build 150 source (baf7b78). The user confirmed the new recording is from build 150. Browser tests are not evidence of a completely smooth native-device experience.

- Native iOS field positioning now uses the native keyboard/WebView coordinate system consistently. A late or panned WebKit visual viewport cannot retarget an already aligned input. Browser/Android fallback retains its existing viewport handling.
- Field movement shares the native keyboard animation clock and curve while it opens or changes height. Switching fields during that motion follows its remaining segment; switching after the keyboard settles retains the short bounded movement. No fixed delay was added.
- Repeated keyboard ticks outside a chat/comment composer no longer reload recent-emote storage every frame. Route/account transitions retain their reset behavior.
- Added reproductions that fail against build 150: changing the visual viewport while keeping the native keyboard frame stable must not move an aligned field, and field movement must follow the keyboard throughout its motion. Rapid switching during keyboard opening and repeated-sync storage reads are checked. Existing selection/composition/manual-cancellation tests remain enabled.

Validation: the complete local release gate exited 0 on 2026-12-05. It regenerated both bundles and checked 593 shared assets, 880 iOS/WebKit page layouts and 2640 Android/Chromium page layouts, plus the existing functional/interaction regressions. The packaged native-input test passed on WebKit and Chromium at 280/390/720px; separate packaged Chromium runs on both platforms passed with REQUIRE_INPUT_TIMING=1. Windows WebKit ran geometry assertions; strict macOS timing remains a required Codemagic gate.

Evidence: ../input-motion-150/151-final-full-check.log and its exit-code file, 151-packaged-strict-ios.log, 151-packaged-strict-android.log, viewport-drift-before.log and 151-clock-before.log. Synthetic accounts and isolated services only.

No native-device performance claim. Signed build/upload has not been triggered for 151. The user has temporarily prohibited desktop/screen control; all work in this phase used background source and isolated headless checks. GitHub source upload is distinct from TestFlight installation.
