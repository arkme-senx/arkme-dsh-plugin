# 平台能力演进与存量小程序兼容治理（桌面端 DSH 跨端契约） v2

> 最新编辑时间：2026-12-01 04:52 (UTC-08:00)

本契约记录 `arkme-dsh-plugin` 在 Milestone C（平台能力演进与存量小程序兼容治理）中的桌面端数据透传、设置降级态、市集一键升级兼容与平台作者通知路由边界，供 iOS / Android / HarmonyOS / Web 对齐。

## 1. 产品拍板与禁止项（DO NOTs）

1. **禁止对未声明 `activity:write` 的存量小程序渲染可交互开关或静默注入权限**：
   - `ArkmeMiniAppPlayerModal` 权限设置抽屉中，仅当小程序在 `manifest.permissions` 中声明了 `activity:write` 时才渲染可交互开关；未声明时必须渲染只读弱化提示卡片（`data-miniapp-capability-unadapted="activity_semantic_v1"`）：标题「记录应用内活动足迹」+ 弱化标签「暂未适配」+ 副标题「当前版本未接入应用内操作明细，仅记录打开、关闭与停留时长」，严禁渲染 checkbox/toggle。
   - 即使存量小程序 `permissions` 为空数组，只要无需启动授权确认（`!needsConsent`），顶部仍需展示「权限设置」入口以便查看降级说明与平台能力支持清单。
2. **禁止点击平台作者升级通知时直接调用 `miniapps.desktop.open`**：
   - `extensionId === "platform-miniapp-capabilities"` 或 `route` 匹配 `/platform/author-upgrades`（严格边界匹配，防止 `/platform/author-upgrades-evil` 前缀伪造）的通知属于平台作者治理通知，**必须**在调用 `miniapps.desktop.open` 之前拦截，标为已读并调用 `arkmeUi.showMarketplace({ tab: 'mine', scope: 'miniapp', upgradeOnly: true, capabilityId })` 直达市集「我的扩展」待升级小程序视图，严禁报错「该小程序已下架或暂不可用」。
3. **禁止阻塞存量小程序正常使用或自动代发新版本**：
   - 市集「我的扩展」顶部汇总条（`data-miniapp-upgrade-summary="true"`）与卡片徽标（`可升级兼容`）均为非阻断引导；点击「一键让 Arko 升级兼容」仅预填升级指令到 Arko 聊天输入框（`arkmeUi.showArkoWithPrefill` + `arkmeComposerDraftStore`），不自动发送、不自动修改或发布源码。
4. **禁止将后端 `omitempty` 省略的 `pending_capability_upgrades` 回退覆盖为旧缓存**：
   - 后端 Go `omitempty` 会在小程序升级完毕、无待升级项时省略 `pending_capability_upgrades`（同时返回最新的 `platform_capabilities`）。凡最新响应包含 `platform_capabilities !== undefined`，必须将省略的 `pending_capability_upgrades` 视为 `[]`，严禁回退读取旧列表/缓存中的 `pending_capability_upgrades` 导致已升级小程序复活过期的「可升级兼容」提示。
5. **禁止在空态/非发现页触发多余的 `extensions.catalog.list` 预拉取**：
   - 从平台升级通知直达 `tab: 'mine'` 时仅拉取 `extensions.mine.list` 与本地安装列表，不得在后台误触发发现页全量目录请求。

## 2. 关键交互口径与视觉边界

- **小程序设置抽屉（`ArkmeMiniAppPlayerModal`）**：
  - 未声明 `activity:write`：展示只读弱化卡 `记录应用内活动足迹` + `暂未适配`。
  - 当 `session.platformCapabilities` 非空时：展示紧凑「平台能力支持」区块，`supported` 显示 `✓ 已支持`，`not_adopted` 显示 `○ 暂未适配` 及可选 `user_missing_hint`。
- **市集「我的扩展」（`ArkmeMarketplace`）**：
  - 有待升级兼容小程序时展示汇总条：`平台新增能力：{count} 个小程序可一键升级兼容` + `仅看可升级` / `查看全部` 切换按钮。
  - 待升级小程序卡片展示 `可升级兼容` 徽标（`data-miniapp-upgrade-badge={extensionId}`）与 `一键让 Arko 升级兼容` 按钮（`data-miniapp-upgrade-button={extensionId}`），通过 `pending_capability_upgrades: string[]` 在 `platform_capabilities` 中反查能力元信息与后端下发的 `arko_upgrade_prompt`，缺失时自动拼装内置升级提示词。
  - 小程序详情弹窗展示紧凑「平台能力支持」列表（`data-miniapp-detail-capabilities="true"`），作者本人视角同步提供一键升级按钮。
- **「通知」对话（`ArkmeNotificationCenter` / `ArkmeNotificationMessage`）**：
  - 平台作者升级通知按钮文案显示「查看可升级小程序 →」，点击直达市集待升级筛选态。

## 3. 后端接口契约与本仓源码锚点

- **增量可选字段（跨端统一冻结契约，对齐 `jotmo-extension-publish` 与 `jotmo-frontend-ios`）**：
  - `platform_capabilities?: MiniAppPlatformCapability[]`（完整能力元数据：`capability_id`、`title`、`tier`、`status`、`introduced_at?`、`summary?`、`user_missing_hint?`、`author_upgrade_hint?`、`arko_upgrade_prompt?`）。
  - `pending_capability_upgrades?: string[]`（待升级兼容的 `capability_id` 字符串列表，如 `["activity_semantic_v1"]`；全量适配完成后后端按 Go `omitempty` 省略）。
  - `/api/v1/extensions/my-list`：单项 `platform_capabilities?`、`pending_capability_upgrades?: string[]`；顶层 `pending_capability_upgrade_summary?`（经 `ArkmeOwnedExtensionInventory` 透传至 `extensions.mine.list`）。
  - `/api/v1/miniapps/detail` 与 `/api/public/v1/extensions/detail`：`platform_capabilities?`、`pending_capability_upgrades?: string[]`。
  - `/api/v1/extensions/resolve-install`：`platform_capabilities?`、`pending_capability_upgrades?: string[]`（经 `ArkmeDesktopMiniAppRuntime.openCloud` 规范化挂至 `DesktopMiniAppSessionSummary`）。
  - 平台作者升级通知：`extensionId = "platform-miniapp-capabilities"`、`appName = "即我小程序平台"`、`sourceKind = "platform"`、`route = "/platform/author-upgrades?capability=<id>"`。
- **核心源码文件**：
  - 类型与透传：`src/extensions/types.ts`、`src/extensions/publish-client.ts`、`src/extensions/owned-types.ts`、`src/extensions/owned-inventory.ts`、`src/extensions/manager.ts`、`src/miniapps/publisher.ts`、`src/miniapps/desktop-runtime.ts`
  - 通知路由：`src/miniapp-notification-contract.ts`、`src/client/ArkmeNotificationCenter.tsx`、`src/client/ArkmeNotificationMessage.tsx`
  - 导航与 UI：`src/client/ui-controller.ts`、`src/client/ArkmeSidebar.tsx`、`src/client/ArkmeArkoSurface.tsx`、`src/client/ArkmeMiniAppPlayerModal.tsx`、`src/client/ArkmeMarketplace.tsx`

## 4. 实测与避坑清单（Gotchas）

1. **`pending_capability_upgrades` 线格式严格为 `string[]`**：完整能力描述与 `arko_upgrade_prompt` 统一保存在 `platform_capabilities` 中；客户端通过 `resolvePendingCapabilityDetails(pendingIds, platformCapabilities)` 按 `capability_id` 反查，杜绝对象数组与字符串数组契约漂移。
2. **防 Go `omitempty` 引发旧缓存复活**：所有 fresh/cache 合并统一走 `mergeFreshCapabilityCompat(fresh, cached)`；只要 fresh 响应带有 `platform_capabilities !== undefined`，省略的 `pending_capability_upgrades` 立即归一化为 `[]`，覆盖旧列表/缓存中的待升级 ID，避免升级完成后界面仍残余过期升级入口。
3. **`extensions.mine.list` 由 `ArkmeOwnedExtensionInventory` 投影**：市集「我的扩展」走 `extensions.mine.list`，须在 `owned-inventory.ts` 保留 `pending_capability_upgrade_summary` 与每项能力兼容态。
4. **Arko 预填避免 `setTimeout` 竞态**：通过 `arkmeUi.showArkoWithPrefill(prompt)` 写入带递增 `revision` 的 `arkoPrefillDraft` 并同步写入 `arkmeComposerDraftStore`，由 `ArkmeArkoSurface` 挂载后幂等消费。

## 5. 跨端验收检查项

- [ ] 未声明 `activity:write` 的存量小程序在设置抽屉显示只读弱化卡「记录应用内活动足迹 · 暂未适配」，已声明版本显示可交互开关。
- [ ] `resolve-install` / `detail` / `my-list` 使用 `pending_capability_upgrades: string[]` 并正确从 `platform_capabilities` 解析展示信息与升级提示词。
- [ ] 小程序升级完成后，fresh `detail` / `preview` / `mine.list` 省略 `pending_capability_upgrades` 时能立即清除缓存中的旧升级徽标与按钮。
- [ ] 点击平台升级通知跳转到市集「我的扩展」待升级小程序视图，不触发 `miniapps.desktop.open` 且无下架报错。
