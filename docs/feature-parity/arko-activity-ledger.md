# Arko 个人行为账本自动采集（桌面端 DSH 跨端契约） v8

> 最新编辑时间：2026-11-28 07:17 (UTC-08:00)

本契约记录 `arkme-dsh-plugin` 在 Phase 1 对「个人行为账本（Personal Activity Ledger）」客户端自动上报的实现口径、接口结构与避坑红线，与 `jotmo-memory-core` (`internal/activityledger`) 及 iOS 端保持一致。

## 1. 产品拍板与禁止项（DO NOTs）

1. **物理隔离，严禁复用运营埋点或写入 `memory_facts`**：
   - 行为账本事件仅通过 Bearer JWT 上报至 `jotmo-memory-core` 的 `POST /api/v1/activity-ledger/events/batch`，绝不走 `jotmo-bury` 或 `/api/v1/memory/write-facts`。
2. **零敏感原文采集红线与 `1536` 字节硬上限**：
   - 仅上报语义事件与标量指标；客户端在入队前先对**完整原始键名**做敏感词校验（`password` / `token` / `secret` / `authorization` / `cookie` / `api_key` / `private_key`），严禁先截断再校验，超长（>64 字符）或非法键名直接拒收，同时剔除嵌套对象/数组/非有限数，并按 UTF-8 `JSON.stringify(metrics)` 严格卡住服务端 `1536` 字节上限。
3. **非阻塞静默容错，绝不影响既有业务与 `recordOpen`**：
   - 行为采集永远不得阻塞小程序打开/关闭或抛出未捕获异常；不得破坏既有市场详情 `ExtensionPublishClient.recordOpen`。
4. **预览准备严禁计作真实用户打开**：
   - `registerSession`（含发布后自动准备的本地预览会话）只注册容器会话，**绝不**上报 `miniapp.open`；所有首次打开与重开均统一在 `ArkmeMiniAppPlayerModal` 真实挂载后经 `miniapps.desktop.visit-open` 上报。
5. **账号切换零串号且禁止迟到事件反洗新账号队列**：
   - `setActiveUser` 仅由认证生命周期 / `subscribeAccountScope` 拥有；`enqueue` 收到非当前激活账号的迟到事件或处于显式登出态时静默丢弃，绝不清空当前账号待发队列。
6. **`music.play` 固定 `duration_ms: 0`**：
   - 与 iOS 对齐，`music.play` 仅将 `played_ms`/`total_ms` 写入 `metrics`、顶层 `duration_ms` 固定为 `0`，防止与 `music.complete`/`music.skip` 在 `user_activity_daily_rollups` 中重复累计播放时长。

## 2. 上报协议与生命周期口径

- **Schema（`ActivityLedgerEvent`）**：
  - `event_id`, `occurred_at`（epoch ms）, `platform: "dsh"`, `domain`（`"miniapp" | "music" | "notification" | "app"`）, `target_id`, `target_name?`, `session_id?`, `launch_source?`, `kind`, `summary?`, `duration_ms?`（上限 `86,400,000`）, `metrics?`（最多 16 键、键长 ≤ 64、单字符串 ≤ 128 字符、序列化 UTF-8 ≤ 1536 字节）, `tags?`（最多 8 个、单个 ≤ 32 字符）, `dedupe_key?`。
- **队列与刷盘策略（`ActivityLedgerClient`）**：
  - 按环境/服务地址隔离的私有磁盘队列，最多 `500` 条 / `512 KiB`（超限淘汰最旧）；单条最多 `4096` 字节，单批最多 `50` 条；
  - 30s 真实滑动窗口本地去重（与服务端时间桶 `dedupe_key` 解耦，跨 30s 时钟边界不穿透）；
  - 攒满 `20` 条 / 间隔 `60s` / 显式 `flush()`（小程序关闭、宿主退出）自动触发上报；
  - `5xx` / `408` / `429` / 网络异常静默放回队头并指数退避重传（5s 起步、封顶 5min）；`4xx` 业务拒收直接静默丢弃；`401/403` 鉴权失效清空队列。
- **持久化与冷启恢复**：`files/activity-ledger/<env>-<service-hash>.json` 只存同账号事件（不存凭据）；串行原子替换、目录 `0700` / 文件 `0600`（Windows 私有 ACL）。冷启校验当前账号后立即刷盘/补传，不等新事件；请求中的事件保留至服务端确认，进程退出后沿用原 `event_id` 幂等重试；退出宿主先 `persistPending()`，登出/切号清空磁盘与内存。重复快照合并，避免突发事件造成重复磁盘写入。
- **桌面端自动接入范围**：
  - `miniapp.open` / `miniapp.close`：`ArkmeMiniAppPlayerModal` 每次挂载生成唯一 `visitId`，挂载时发送 `miniapps.desktop.visit-open({ sessionId, visitId })`、卸载/关闭时发送 `miniapps.desktop.close({ sessionId, visitId, durationMs })`；`ArkmeDesktopMiniAppRuntime` 按 `activeVisits: Map<visitId, ...>` 独立追踪每次访问，即使旧关闭延迟于新挂载到达也不互相覆盖，宿主退出先顺序 `await miniAppDesktopRuntime.close()` 关停所有活跃访问并有限超时刷盘，再调用 `service.dispose()`。
  - `music.play` / `music.complete` / `music.skip`：桌面端暂无独立音乐作品播放器，已在 `ActivityLedgerClient` 完整实现并完成单测覆盖，待桌面音乐播放页上线即接。

## 3. 核心源码锚点

- 采集客户端：`src/services/activity-ledger-client.ts`
- 服务挂载与账号清理：`src/arkme-service.ts`、`src/index.ts`
- 小程序生命周期接入：`src/miniapps/desktop-runtime.ts`、`src/host-api.ts`、`src/types.ts`、`src/client/api.ts`、`src/client/ArkmeMiniAppPlayerModal.tsx`
- 单元测试：`tests/services/activity-ledger-client.test.ts`

## 4. 避坑清单（Gotchas）

1. **预览准备与真实访问解耦 + 按 `visitId` Map 与 `pendingEarlyCloses` 兜底乱序**：`registerSession` 不发 `miniapp.open`；前端按每次弹窗挂载生成独立 `visitId`，先发起 `visit-open` 并在卸载时挂在 `openPromise.finally(...)` 串行发送 `close`（不阻塞 UI 卸载）；Host 侧除 `activeVisits` Map 隔离并发挂载外，另设有限容量 `pendingEarlyCloses` 在同 `visitId` 的 `close` 先于 `visit-open` 到达时兜底合流补发 `open + close` 并转入 `closedVisitIds` 保幂等。
2. **禁止并行 Cordis `dispose` 竞态**：绝不可将 `void miniAppDesktopRuntime.close()` 挂成独立非阻塞 effect，必须与 `service.dispose()` 合并在同一顺序异步 dispose 中先关停刷盘再销毁 `ServiceRuntime`。
3. **敏感指标键禁止先截断再校验，且须校验 UTF-8 `1536` 字节上限**：先对完整 `rawKey` 做敏感词匹配、拒绝 >64 字符键名，并按 `Buffer.byteLength(JSON.stringify(out), 'utf8') <= 1536` 逐项准入，防止多字节中文 metrics 触发服务端整条拒收。
4. **本地滑动 30s 去重与服务端时间桶 `dedupe_key` 必须解耦**：本地防抖键使用不含 `Math.floor(ts/30000)` 的稳定语义键并按 `|occurredAt - lastSeen| < 30000` 判重，防止 `29_999ms` 与 `30_001ms` 跨桶穿透。
5. **`ArkmeNotificationCenter` 调用 `miniapps.desktop.open` 参数勿随意增字段**：既有 UI 单测断言精确入参，由 Host 侧依据 `launchParams.notification_uid` 自动推导 `launch_source: "notification"`。
6. **新增 `src/services/*.ts` 须同步登记 `tests/service-architecture.test.ts`**：将 `activity-ledger-client.ts` 加入 `expectedServiceFiles`。

7. **账号域首次认证不是切号**：启动期账号权威完成首次 attestation 的通知不得清空尚未恢复的磁盘队列；真正切号仍立即清空内存并覆盖磁盘，防迟到请求反洗新账号。

8. **事件到达时间不是会话计时器**：真实 Web 两次访问为 514ms / 221ms；`duration_ms` 按可见会话实际计时，异步 Host 接收 `open`/`close` 的 `occurred_at` 差值不保证逐毫秒相等，禁止用该差值覆写已测时长。

## 5. 跨端验收检查项

- [ ] 仅准备预览会话未打开弹窗时零上报；弹窗真实挂载与重开按 `visitId` 独立上报 `miniapp.open` / `miniapp.close` 与准确 `duration_ms`，乱序到达不互踩。
- [ ] `5xx` 退避重试不丢事件，`4xx` 静默丢弃不死循环，切号/登出清空队列且旧账号迟到事件不污染/不清空新账号队列。
- [ ] 宿主退出先完成有界刷盘再执行 `service.dispose()`，`metrics` 序列化严格 ≤ 1536 UTF-8 字节，`music.play` 固定 `duration_ms: 0`。

- [x] 2026-11-28 接手回归：离线冷启自动补传、请求中退出保留原事件 ID、跨账号拒绝恢复与登出清理、首次账号 attestation 不丢积压事件。

- [x] 真实 TEST 账号 38673（桌面现有 Keychain）、固定 Web 端口 3197：实际点击发现/详情/体验/关闭，独立 iframe 运行；2 open + 2 close / 735ms，服务端与 Arko 回读一致。
- 详细证据与未完成的 iOS 真机门禁：`jotmo-meta/openspec/changes/c20261128-arko-activity-ledger/validation.md`。

- 2026-11-28 集成 dev `dbfddc75` 原生 UI 与 Linux 凭据隔离修复；冲突仅 INDEX 时间。保留 iframe 私有资产 origin/CSP、原生 UI fallback、返回/刷新 opt-in 与本契约的每次挂载独立visit ID、唯一close、持久化ACK/账号栅栏。不得因播放器控件更新把预览/详情计为使用；会话结束必须仍关联原挂载。

- 最终联合基线 `8cdf75c6`：类型检查、完整bundle与存储worker检查通过；14个相关文件119 passed / 1原有skip。严格optional属性检查要求先把 `ownerUserId ?? activeUserId` 保存到局部常量后收窄，不能把可选undefined写入队列；同步归属语义不变。
- 同一TEST38673、固定3197/ledger-acceptance profile，重启新源码后在内置浏览器实点发现→详情→运行→关闭，两次真实iframe截图已目视。新增2open/2close、53,355+8,032=61,387ms；独立session、open=0、唯一close均服务端回读，Arko run `ec2c1b5c…` 精确时间与汇总一致。原Chrome首轮4事件/735ms检查点另存，不把包准备计为使用。
