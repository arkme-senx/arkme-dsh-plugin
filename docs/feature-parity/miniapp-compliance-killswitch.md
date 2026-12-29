# 小程序与小游戏监管应急一键关停基建契约 v1

> 最新编辑时间：2026-12-28 12:12 (UTC-08:00)

## 1. 目标与核心红线（DO NOTs）

面向「版号/著作权等监管应急」场景，确保总后台一键操作后全端生效：
1. **市集入口隐藏**：关闭市集「小程序」入口、小游戏专区、「小游戏」二级筛选、创作入口与聊天「一起玩」。
2. **历史存量入口全拦截**：点击任意已有入口（最近使用、已安装、桌面快捷方式、iOS WebClip、桌面小组件、聊天/世界卡片、深链/分享页、本地离线缓存、Keep-Alive WebView）立即展示「已下架」提示且无法打开/游玩。

**绝对红线（DO NOTs）**：
- **禁止批量篡改 `extensions.status`**：必须使用 append-only 版本化覆盖策略集合 `miniapp_compliance_policies`（CAS `expected_version` + 幂等键 + 审计台账），一键恢复时绝不误恢复历史单个举报封禁/吊销作品。
- **禁止破坏系统/官方非游戏核心能力**：`trust_tier == "system"` 与 `trust_tier == "official"` 的非游戏组件（日历、通讯录、邮件、共同群聊、聊天统计、即我文档、设备安全、微信/钉钉导入、团队工作台等）始终豁免；**但任何小游戏（`miniapp_kind == "game"` 或含 `room` 能力或旧版内置游戏 ID）永不豁免**。
- **禁止无脑对老版本返回 `enabled: false`**：通过 `POST /api/v1/miniapps/feature` 的 `policy_v: 2`（与请求头 `X-MiniApp-Policy-V: 2`）能力协商；常规关停保持老版本 `enabled: true`（服务端全链路 HTTP 410 拦截且零误伤日历/共同群），仅管理员显式二次确认 `legacy_disable_all=true` 时才触发老版核按钮。
- **禁止污染永久吊销缓存或删除用户数据**：合规策略必须独立于 `revocationCache`/`revoked_ids.json` 持久化，绝不调用 `purgeRevoked` 或清理 `mp.local`/`mp.storage`，恢复 `normal` 后无缝继续使用。
- **禁止 BFF 静默丢弃非法白名单**：`allowlist_user_ids` / `exempt_extension_ids` / `offline_grace_seconds` / `audits` 分页参数异常必须 400 fail-closed，严禁把畸形灰度演练名单静默清空成全量关停。

## 2. 三档策略与全链路契约

| 模式 (`mode`) | 市集入口 | 小游戏 | 社区/个人实用工具 | 系统/官方非游戏 | 发布冻结 |
|---|---|---|---|---|---|
| `normal` | 正常 | 正常 | 正常 | 正常 | 不冻结 |
| `games_only` | 保留（隐藏小游戏专区/筛选/一起玩） | 全拦截（含官方游戏） | 正常 | 正常 | 冻结小游戏新建/上架/团队分发 |
| `market_off` | 隐藏市集小程序/小游戏/创作/一起玩 | 全拦截 | 全拦截（支持 `exempt_extension_ids` 与 `include_team_miniapps` 选项） | 正常 | 冻结受控小程序新建/上架/团队分发 |

### 2.1 后端接口（`jotmo-extension-publish`）
- **总后台 Staff API（JWT + StaffOnly，强制从 JWT 取 `operator_user_id`）**：
  - `POST /api/v1/staff/miniapps/compliance-policy/get`
  - `POST /api/v1/staff/miniapps/compliance-policy/update`（需 `expected_version` CAS、`mode === confirm_mode`、`reason` 2~300 字、`idempotency_key`；开启 `legacy_disable_all` 需 `confirm_legacy_disable_all: true`）
  - `POST /api/v1/staff/miniapps/compliance-policy/audits`
- **客户端与公开接口**：
  - `POST /api/v1/miniapps/feature`：支持 `policy_v: 2` + 返回 `{ enabled, policy: { version, mode, effective_for_user, market_miniapp_entry_enabled, game_entry_enabled, include_team_miniapps, takedown_notice, offline_grace_seconds, exempt_extension_ids, server_time_ms } }`（绝不暴露内部 `allowlist_user_ids`）。
  - 全量公共+鉴权路由响应头透传 `X-MiniApp-Policy-Version: <version>`；支持可选 `allowlist_user_ids` 灰度演练。
  - `POST /api/public/v1/miniapps/compliance-check`：Web 快捷方式轻量状态校验（零私有元数据泄露）。
  - 被拦截访问：新版（`X-MiniApp-Policy-V: 2`）返回 HTTP 410 + `error_code: "miniapp_policy_delisted"`；老版返回 HTTP 410 + `error_code: "extension_suspended"`；分享页返回 HTTP 410 + `code: 41031`；`resolve-updates` 新版标 `policy_delisted: true` 且不置 `revoked: true`。
  - 发布冻结覆盖：`CreatePublishSession`、`completeMiniAppContract`（用户侧 `complete`/`resume`）、`PublishMiniAppPublic`、`PublishMiniAppTeam`、`InternalPublishPrivateMiniApp`，返回 HTTP 403 `miniapp_compliance_publish_frozen`。
  - 多副本同步：Redis `compliance_policy` 频道秒级广播 + 5s 单飞 TTL 缓存 + 启动预热 + 单调版本保护。

### 2.2 端侧统一要求（iOS / Android / Desktop / HarmonyOS / Web）
- **总后台 Web**：`jotmo-frontend-web` 路径 `/manager/miniapp-compliance`（内容安全分组），BFF `/api/miniapp-compliance/[operation]` 严格 fail-closed 校验；公开页 `/miniapp-shortcut`、`/app/miniapp/[extensionId]`、`/share/extension/[shareRef]` 展示自定义「已下架」文案。
- **0ms 同步拦截与离线防绕过**：打开任意已安装小程序前（在 Local-First 秒开与离线回退前）同步执行 `evaluateLaunchCompliance`：命中拦截 0ms 弹出 `takedown_notice`；`normal` 模式下超过 `offline_grace_seconds`（默认 86400s）或系统时钟回拨 >60s 强制联网核验。
- **运行态清退与保活清理**：策略升级后实时清理 Keep-Alive / Parked WebView，运行中受控容器立即弹出「已下架」提示并关闭，不删本地存档。

## 3. 核心源码锚点
- 后端：`internal/extension/miniapp_compliance_{models,mongo,memory}.go`、`internal/publication/miniapp_compliance_service.go`、`gin/api/miniapp_compliance.go`
- Web：`apps/jotmo-web-pages/src/app/api/miniapp-compliance/[operation]/route.ts`、`src/service/miniapp-compliance.ts`、`src/app/manager/(m)/(page)/miniapp-compliance/page.tsx`、`src/app/miniapp-shortcut/page.tsx`
- iOS：`Sources/JotmoCore/MiniAppSecurityPolicy.swift`、`MiniAppServiceClient.swift`、`App/NativeMiniAppCoordinator.swift`、`NativeMiniAppShellView.swift`、`NativeUnifiedMarketView.swift`、`NativeDesktopWidgetSync.swift`、`NativeShareLinkRoutes.swift`
- Android：`core/.../miniapp/{MiniAppCoordinator,MiniAppServiceClient,MiniAppSecurityPolicy,MiniAppPackageStore}.kt`、`app/.../miniapp/ui/{MiniAppInstalledOpenHelper,MiniAppShellView,UnifiedMarketWave4Page,MiniAppEntry}.kt`、`ConversationBottomDockController.kt`
- Desktop：`src/miniapps/{compliance-policy,desktop-runtime}.ts`、`src/host-routes/extensions-miniapps-remote.ts`、`src/client/{miniapp-compliance-store,ArkmeUnifiedMarketPage,ArkmeConversationMiniAppStrip,ArkmeMiniAppPlayerModal}.tsx`
- HarmonyOS：`entry/src/main/ets/features/miniapp/{MiniAppCompliancePolicy,MiniAppServiceClient,MiniAppCoordinator}.ets`、`features/market/{UnifiedMarketService,UnifiedMarketPage,MarketCreationPage}.ets`、`features/home/HomeChatPage.ets`

## 4. 验收项
1. `normal` 态：市集小程序/小游戏正常、0ms 秒开正常。
2. 总后台一键切换 `games_only`：小游戏专区/筛选/一起玩隐藏；历史游戏（含官方游戏）点击即示「已下架」；实用工具与系统组件正常；新建/发布小游戏返回 403 冻结。
3. 总后台一键切换 `market_off`：市集小程序 Tab 隐藏；历史市集/缓存/分享/快捷方式点击即示「已下架」；日历/共同群/统计等系统与官方非游戏组件正常打开。
4. 灰度白名单 `allowlist_user_ids` 演练仅命中指定 UID，非白名单用户无感。
5. 一键恢复 `normal`：市集与历史小程序立即恢复可用，原用户数据完好，历史单独举报封禁作品不被误恢复。
