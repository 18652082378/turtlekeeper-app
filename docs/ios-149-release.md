# iOS 1.2.5（149）构建说明

解压完整源码，在本目录使用 Git Bash 执行 `bash scripts/upload-ios-149.sh --check` 验证文件完整性；执行不带 --check 的同名命令会创建隔离 checkout 并推送 GitHub main，远端基线变化时自动停止。上传后在 Codemagic 选择 main 和 iOS TestFlight 工作流。

完整发布检查保留页面、保存、权限及版本隔离断言；不跳过失败项。发布证据在 RELEASE-VALIDATION.json。签名和 TestFlight 上传由云端环境执行。本机没有自动触发云端构建或部署服务器。
