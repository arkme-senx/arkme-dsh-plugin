# Arko 自定义头像与全场景（客户端 / Web / 小程序浮窗）实时同步契约（桌面端） v1

> 最新编辑时间：2026-12-28 08:20 (UTC-08:00)

本契约定义桌面端 `arkme-dsh-plugin`（同时承载 Electron 客户端主窗/快捷窗/独立小程序窗与 DSH Web `web.jiwo.cc`）对移动端设置的自定义 Arko 头像（含恢复默认）的解析、缓存、跨窗同步与展示规范；后端与 iOS 契约见 `jotmo-camellia/docs/feature-parity/arko-custom-avatar.md` 与 `jotmo-frontend-ios/docs/feature-parity/arko-custom-avatar.md`。

## 1. 负向红线（DO NOTs）
- **严禁持久化签名 `avatar_url`**：`ArkmeArkoProfile` 仅持有稳定站内引用 `avatarRef`（`""` 或 `file_asset://<uid>`）与 `avatarSpecified` 标记，绝不在类型、`ConversationDirectoryService.rememberSpecial`、`localStorage` 或 `BroadcastChannel` 载荷中携带带有效期的签名 URL。
- **严禁用双空启发式误清空或丢失显式重置**：`arkoProfileFromData` 严格按 `'avatar' in data` 判定 `avatarSpecified`；`mergeArkoProfile` 中低版本一律拒绝，高版本若部分 SSE 省略 `avatar` 则保留既有 `avatarRef`，显式 `""` 立即重置回默认 `ArkmeArkoMark`，同版本允许补齐/更新显式头像且不回滚 `displayName`/`thinkingMode`。
- **严禁突破个人私有边界**：个人自定义 Arko 头像仅属主本人私有 Arko 入口可见；`ArkmeTimelineAgentSourceBadge`（`Arko代发` 徽标）、跨用户 `sender_snapshot`、公开分享页与 OS 单色模板托盘图标严禁替换为个人自定义头像。
- **严禁遗漏独立窗口作用域激活**：独立随身快捷窗（`?arkmeQuickArko=1`）与独立小程序窗（`?arkmeMiniApp=1`）不挂载 `ArkmePersistentShell`，必须独立调用 `arkmeAvatarImages.activateScope(accountKey)` 与 `startArkoProfileForegroundSync`，确保按账号隔离持久化字节缓存与前台自愈。
- **严禁截断合法短 UID**：`file_asset://<uid>` 校验与后端 `^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$` 对齐（`ARKO_FILE_ASSET_REF_PATTERN`、`MediaService.readImage`、`isImmutableAvatarRef` 三处统一）。

## 2. 渲染覆盖面与跨窗同步机制
1. **统一单一展示入口**：`ArkmeArkoAvatar` 订阅 `arkmeArkoProfileStore` 并经 `useArkmeAvatarImage` 加载不可变 `file_asset://<uid>` 字节（命中内存/`BrowserAvatarPersistentCache`/磁盘缓存首帧 0ms，失败或重置自动回退默认 `ArkmeArkoMark`），提供 `forceDefault` 显式逃生口。
2. **全场景覆盖**：
   - 客户端主窗与 DSH Web（`web.jiwo.cc`）：左侧 Arko 会话行、Arko 首页、Arko 主对话气泡/详情/首页弹窗、分支线程、宽屏导览栏、对话顶栏（含 Harness 顶栏）、快记/消息 Arko 想法、`@Arko` 提及候选、主窗浮窗 Arko 浮球与面板顶栏。
   - 独立随身快捷窗（`?arkmeQuickArko=1`）：登录态顶栏头像与自定义名称、未登录态默认 `ArkmeArkoMark`。
   - 小程序内（桌面独立小程序窗 `?arkmeMiniApp=1`、弹窗小程序、Web 小程序播放器）：非 `strict_isolated` 小程序宿主浮窗 `ArkmeFloatingArkoCompanion(surface="miniapp")` 浮球与面板顶栏。
3. **跨窗与跨端收敛**：
   - 同源 iframe 复用 `topSameOriginWindow` 单例 store；同源独立 `BrowserWindow`（主窗 ↔ 快捷窗 ↔ 独立小程序窗）及多 Web 标签通过 `BroadcastChannel('arkme.arko-profile.v1')` + `storage` 脉冲实时扩散（仅携带无签名稳定引用并按 `userId` 隔离）。
   - 移动端修改头像后，活跃对话经 SSE `agent_profile` 即刻追齐；其余窗口经 `startArkoProfileForegroundSync`（聚焦/可见性切回 20s 冷却 + 可见期 60s 低频刷新 + 打开浮窗触发刷新）自动收敛。
   - `ArkoService` 在读到 `avatar_url` 时通过 `MediaService.seedFileAssetAvatarUrl` 写入 55s 内存受限白名单提示，冷启动免额外 `/api/v1/files/assets/query` RPC，提示失效自动回退原查询链路。

## 3. 核心源码锚点
- `src/contracts/ai-arko-billing.ts`
- `src/services/arko-service.ts`、`src/services/media-service.ts`、`src/services/conversation-directory-service.ts`
- `src/client/arko-profile-store.ts`、`src/client/ArkmeArkoAvatar.tsx`
- `src/client/ArkmeFloatingArkoCompanion.tsx`、`src/client/ArkmeMentionSuggestionRow.tsx`
- `src/client/ArkmePersistentShell.tsx`、`src/client/ArkmeMiniAppWindow.tsx`、`src/client/conversation-row-helpers.tsx`

## 4. 验收要点
- `tests/arko-custom-avatar.test.tsx`、`tests/arko-custom-avatar-service.test.ts`、`tests/arko-profile-store.test.ts`、`tests/arko-floating-companion-layout.test.tsx`、`tests/avatar-corner-shape.test.tsx`、`tests/service-architecture.test.ts` 全绿。
- 主窗、快捷窗、独立小程序窗及 Web 端在移动端设置/更换/恢复默认 Arko 头像后全部同步展示一致，且 `Arko代发` 徽标始终保持默认品牌图标。
