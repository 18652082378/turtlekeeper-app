# iOS 1.2.6 (152) — startup compatibility hotfix

Migrates the existing Capacitor storyboard to a single UIScene window. AppDelegate retains APNs callbacks and the Scene delegate forwards cold/warm links to the existing Capacitor proxy; its window is also exposed to the Keyboard plugin. No user-data migration or deletion.

Evidence: original 151 crashes with the specific no-Scene assertion on iOS 27; candidate remains alive in the same simulator. GitHub run 48269649248. Full 152 regression and native UI checks are in progress. No signed upload yet.
