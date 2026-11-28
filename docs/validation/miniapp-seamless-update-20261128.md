# 小程序无感更新验证记录 v2

更新时间：2026-11-28 04:14 PST (UTC-08:00)
测试源码：`4c69f6e1`，整合基线 `origin/dev` `8b122c67`。
状态：桌面源码与浏览器验证完成，未合并/发布生产 Runtime；配套 iOS 已完成 TEST 真机验收，完整结果见下方。

## 自动回归

- `pnpm run typecheck`、完整构建通过。
- 小程序、多人房间及服务架构回归：101 passed / 1 skipped。
- `TZ=UTC pnpm exec vitest run --maxWorkers=4`：19345 passed / 43 skipped / 3 failed。
- 3 项失败均为缺少外部命令 `zstd`，错误为 `spawn zstd ENOENT`。在任务目录构建官方 zstd 1.5.7 并补充 PATH 后，`tests/runtime-artifact-packager.test.ts` 6/6 通过；未重复跑第二次全量，原始全量日志并非零失败。

## 浏览器与真实 API

- 固定 localhost 端口 3219，官方 Harness Profile，使用本次源码构建。
- 通过插件原有 Keychain 登录机制恢复真实桌面账号，实际点击市集、我的扩展、习惯打卡体验；通知默认关闭，取消退出，未提交生产授权或发送消息。
- 最终源码复验中一次连接失败；只读 API 诊断及再次 UI 点击恢复，授权页正常。
- 写入流程全部在独立 TEST 404 账号完成，专用 fixture 为 `mp-5f3009cc00b84d65a3b257cb2c3b81e0`，未改写生产小程序。

| 阶段 | 实际行为 | 服务端 grants/get 回读 |
| --- | --- | --- |
| 首次 v1.0.0 | record:read 缩窄为 created_by_app，通知开启后启动 | 两项授权保存 |
| 普通更新 v1.0.1 | 无授权弹窗，直接打开，通知仍开启 | 新版本/哈希已续期，旧范围不变 |
| 新增 arrangement:read 的 v1.0.2 | 出现变更确认及“新增”标记，原范围和通知预填不变 | 未确认前仍是 v1.0.1 |
| 取消更新 | 关闭确认页 | 仍为 v1.0.1，未撤销旧授权 |
| 确认更新 | 打开 v1.0.2，通知仍开启 | 三项授权，record:read 仍为 created_by_app |

## 已处理的整合与样本陷阱

- `openLocal` / `openCloud` 同时保留 manifestCapabilities 与 display，避免同步最新 dev 时覆盖权限扩张检测或原生体感配置。
- 验收样本的 getPermissionStatus 应读取 `status === "granted"`；不能依赖不存在的 granted 字段显示错误结论。
- 安排读取使用 `arrangement:read`，`schedule:read` 会在打包校验时被拒绝。
- 原独立静态评审覆盖授权持久化与并发撤权；本轮补充真实服务端续期/取消/确认回读。未执行生产更新或 installed-client 升级验收。

配套草稿：[PR #1490](https://github.com/arkme-senx/arkme-dsh-plugin/pull/1490)。

## 配套 iOS 验收更新

- iOS 源码 `5468f3b87` 完整 Swift：7147 tests / 24 skipped / 0 failures。
- TEST404 / iPhone15 已完成首次安装、冷启动普通更新、手动回退、权限扩张预填/取消/确认；服务端 grants 回读与本地版本一致。
- 本轮额外发现并修复恢复记录编辑回执的墓碑别名冲突，真机完成删除→恢复→编辑→再次删除及冷启动核对；设备已归还。
- [iOS MR #141](https://codeup.aliyun.com/senguo/jotmo/jotmo-frontend-ios/change/141) 内 `docs/validation/miniapp-seamless-update-20261128.md` 区分真机包和最新 master 集成提交；完整证据保存在对应任务 artifact。
- 桌面生产 Runtime 与 iOS TestFlight 均未发布，不把源代码自测通过写成生产上线。
