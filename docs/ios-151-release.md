# iOS 1.2.5（151）构建说明

本版基于已冻结的 150 源码，仅继续修复输入定位、键盘动画衔接及动画期间的冗余缓存读取。保留原来的页面布局、返回手势、草稿和数据保存逻辑。

发布前运行 `node scripts/check-mobile-release.cjs`。该命令重新生成并检查两端资源，执行 WebKit 与 Chromium 的隔离回归；Codemagic 保留 `REQUIRE_INPUT_TIMING=1`，不关闭时间或交互断言。使用 `node scripts/verify-ios-upload-manifest.cjs` 检查当前版本的源码清单。

源码推送到 GitHub 与签名安装包上传是不同阶段。Codemagic 选择 `main` 分支、`iOS TestFlight` 工作流及默认 macOS M2；版本应显示 1.2.5、构建号 151。必须观察签名构建和 App Store Connect 上传的实际结果。

浏览器回归无法证明所有 iPhone 上都没有卡顿。仍需在真机上验收键盘弹出/收起、数字与中文键盘切换、连续切换字段、手动拖动中止和前后台恢复。当前各阶段状态见 `RELEASE-VALIDATION.json`。
