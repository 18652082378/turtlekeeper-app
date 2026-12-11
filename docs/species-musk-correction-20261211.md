# 麝香蛋龟独立条目修正

基于 1.2.6 (152) 源码提交 7fd3729，在 codex/species-musk-separation 分支修正；不修改冻结发布目录或已提交审核的安装包。

## 原因与修正

旧目录把 GHG 果核蛋龟标为 Sternotherus odoratus，并把 MXD/MSG/PMG 全部作为 GHG 的旧代码，导致麝香蛋龟不再独立显示。实际果核泥龟为 Kinosternon baurii，麝香龟为 Sternotherus odoratus，是两个物种。

- GHG 保留果核蛋龟名称，纠正学名为 Kinosternon baurii；合并同物种 BWN 斑纹泥龟的别名和历史代码 TNG，使用已随包携带的 BWN.jpg 图版。
- 恢复 MXD 麝香蛋龟独立条目，别名含麝香龟、普通麝香龟等，承接 MSG/PMG，使用现有 MXD.jpg。
- 公共目录仍为 391 个物种，同学名不重复。所有旧代码仍可查询。
- 未进行用户档案自动重分类。已被旧版本保存为 GHG 的麝香档案无法仅凭代码区分，需用户确认后编辑选择；不能把全部 GHG 档案转为麝香。

资料依据：
- 美国农业部发布的中美允许进口水生动物名录，将 Sternotherus odoratus 对应麝香龟、Kinosternon baurii 对应果核泥龟：https://www.aphis.usda.gov/sites/default/files/chn-acceptable-aqua-animal-breeding-gd.pdf
- 爬行动物数据库：https://reptile-database.reptarium.cz/Kinosternon/baurii 与 https://reptile-database.reptarium.cz/Sternotherus/odoratus

## 验证与交付边界

scripts/test-species-modules.cjs 新增分类、唯一性、别名搜索、离线配图加载、建档切换及查看时不重写原档案的回归。旧源码复现失败保留在 output/species-musk-before.log。Chromium 与 WebKit 源码回归各 15 组通过，日志分别保存在 output/species-musk-chromium.log 和 output/species-musk-webkit.log。

本次不更新版本号、不上传商店、不部署生产服务。打包资源验证和真机发布属于不同阶段；当前没有真机安装验收。

重新生成两端资源后，iOS/WebKit 与 Android/Chromium 各 15 组回归通过（output/species-musk-ios-webkit.log、output/species-musk-android-chromium.log）。593 个共享资源一致性检查、iOS 原生配置静态检查及离线配图加载通过（output/species-musk-prepare.log）。未编译签名 IPA/APK。
