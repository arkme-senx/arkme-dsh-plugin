# 即我小程序统一缓存体系、首帧 SWR 秒开与双入口缓存管理契约 v3

> 最新编辑时间：2026-12-28 07:45 (UTC-08:00)

## 1. 目标与核心边界（DO NOTs）
- **物理三层隔离（严禁混放）**：
  1. **临时缓存（可随时清理重建）**：`mp.cache.*`（独立物理文件 `app_cache/<extId>.json`、2 MiB / 200 keys 自动 LRU、代次 `cacheEpoch` 防复活、TTL 过期）、旧宿主 `__cache__:*` 前缀降级键、非活跃历史版本包与图标缓存。
  2. **本机离线存档（永久受保护）**：裸键 `mp.local.*`（`local_kv/<extId>.json` / `local-kv-<owner>/<env>_u<uid>/<extId>.json`），用于游戏进度/本地设置/离线草稿。**点击任何「清理缓存」严禁删除裸键 `mp.local`、云端 `mp.storage`、当前活跃离线包或已授予权限**。
  3. **当前活跃离线包与授权**：用于已装小程序 Local-First `0ms` 秒开；仅通过「移除小程序并撤销授权」彻底卸载。
- **`strict_isolated` 绝对红线**：
  - 严禁声明 `display.boot_cache = "swr"`（服务端校验器与桌面打包器强拒）。
  - 严禁调用 `mp.cache.*`（服务端校验器、iOS `MiniAppChatImportBridge`/`MiniAppBridge`、桌面 `bridge-dispatch`/`bridge-storage` 四层硬阻断，返回 `forbidden`，不落盘任何缓存文件）。
  - 严禁进入 Local-First 跳过远端检查直开通道；`arkme-ui.js` 检测到 `window.__JOTMO_COMPANION_STRICT_ISOLATED__ === true` 时 `arkmeUI.swr()` 自动直连 `fetcher()` 零缓存落盘。
- **公共组件防误伤红线**：`arkme-ui.js` 严禁出现 `mp.activity.` 或静态字面量 `mp.cache.`（须用 `mp['cache']` 括号访问），防止静态校验误伤 `strict_isolated` 包。
- **能力治理零扰动**：`instant_boot_cache_v1` 为 `CapabilityTierOptional`（`optional` 级），豁免 `strict_isolated` 与 `room:*` 小程序，**严禁**计入 `pending_capability_upgrades` 触发红点或阻断上架。

## 2. 统一接口与跨端契约
- **Manifest 声明（可选，向后兼容）**：`display.boot_cache?: "swr" | "none"`（默认 `"none"`；服务端 `MiniAppDisplayDecl.BootCache` + `validateNativeUIDisplayJSON` + `jotmo-intelligent` 零代码提示词）。
- **零权限宿主桥 `mp.cache.*`**（iOS `MiniAppBridge` & Desktop `bridge-storage.ts`，批量接口，所有值须为字符串）：
  - `mp.cache.get({ keys })` → `{ items: { [k]: string | null }, epoch }`
  - `mp.cache.set({ items, ttl_ms?, boot_keys?, epoch? })` → `{ key_count, bytes_used, max_bytes, max_keys, epoch, ignored_stale_epoch }`；自动 LRU 淘汰（单值 ≤ 256 KiB、总计 ≤ 2 MiB、≤ 200 keys）；若传入 `epoch` 落后于当前 `epoch` 则拒绝写入并返回 `ignored_stale_epoch: true` 阻断在途旧请求复活已清缓存；需要首帧预注入的键通过 `boot_keys` 标记。
  - `mp.cache.remove({ keys })` / `mp.cache.getMeta()` / `mp.cache.clear()`（单调递增 `epoch`）。
- **Frame-0 首帧预注入**：
  - iOS：`MiniAppContainerController.open(..., initialBootCacheJSON:)` 在 `.atDocumentStart` 注入 `window.__ARKME_BOOT_CACHE__`。
  - Desktop：`http-server.ts` + `bridge-script.ts` 通过 `/__arkme_desktop_mp_bridge__.js` 注入 `window.__ARKME_BOOT_CACHE__`（严禁内联 HTML `<script>`，遵守严格 CSP `script-src ${sessionBase}`）。
  - 上限 ≤ 128 KiB（仅注入 `boot_keys` 标记且未过期条目）；`strict_isolated` 强制省略。
- **SDK 封装 `window.arkmeUI.swr(key, fetcher, opts)`**：
  - 优先同步读 `window.__ARKME_BOOT_CACHE__`，未命中再读 `mp['cache'].get({ keys })`，`<= 2.5.0` 旧宿主自动降级至 `mp.local` 的 `__cache__:` 前缀（且仅淘汰 `__cache__:` 键，永不触碰裸键）。
  - 选项 `{ boot?: boolean, ttlMs?: number, onCached?: (data, { savedAt, fromBoot, source }) => void, onFresh?: (data, { savedAt, hadCached }) => void, onError?: (err, { hadCached }) => void }` 实现首帧 0ms 渲染 + 后台静默拉新回写（校验前后 `epoch` 防复活）。
- **Local-First `0ms` 打开与后台静默更新**：
  - iOS `MiniAppInstalledOpenUpdater.isEligibleForLocalFirstFastOpen` + `NativeMiniAppCoordinator.prepareOpenInstalledWithUpdateCheck`。
  - Desktop `DesktopMiniAppRuntime.openCloud` 本地已验签 `resolved-meta` 快路径 + 后台 `resolve-install`（同时覆盖带 `conversationContext` 的对话内小程序：宿主先核验会话上下文，再基于 SHA-256 验签本地清单校验 `validateManifestConversationContext(..., cached.extensionId)` 后 0ms 秒开；`openPolicyMode` 统一走 `isLocalFirstCacheableOpenPolicyMode` fail-closed 白名单，放行 `undefined` / `'direct_auto'` / **已确认授权（`restored.grantsConfirmed === true`）的 `'single_card'`**，未确认授权的 `'single_card'` 仍走实时在线单卡确认流；当在线 `resolve-install` 遇纯网络传输离线错误且本地已完整验签与确认授权时，允许在 30 天有界离线宽限窗口内以本地缓存兜底打开，HTTP 4xx/吊销错误严禁回退）。
  - 仅对已安装、非 `strict_isolated`、非团队/硬件受限作用域、本地包完整、授权已同步、未吊销的小程序生效；后台发现 `app_revoked`、可见性变更或策略收紧为不可缓存模式时立即删除 `resolved-meta` 并销毁该账号活跃会话。
  - **绑定对话 Frame-0 `window.__ARKME_BOOTSTRAP__.chat_stats` 与宿主可重建日历快照**：桌面 `http-server.ts` 在 `hasBoundConversationChatRead(session)` 且非 `strict_isolated` 时同步从宿主 `CalendarService` 内存/SQLite（`calendar_stats_cache`）读取白名单脱敏统计（零 `chat_session_uid`/`record_uid`/`record_owner_user_id`）注入首帧 `bootstrap.chat_stats`，对齐 iOS `MiniAppChatSheetBootstrap` 零瀑布首绘；「清理缓存」（`miniapps.desktop.clear-cache`）同步清宿主日历快照与锚点表，保护 `mp.local` 存档与活跃包授权。
- **桌面端 `mp.local.*` 持久化修复**：`DesktopMiniAppLocalStorageManager` 将桌面已安装云端小程序 `mp.local.*` 持久化到 `local-kv-<owner>/<env>_u<uid>/<extId>.json`（`strict_isolated` 与本地预览维持纯内存），并与 `app-cache-<owner>` 物理隔离。

## 3. 双入口缓存管理 UI 规范
- **入口 1：单小程序 `···` 菜单**
  - iOS：`MiniAppMorePanelActionID.cacheStorage`（「缓存与存储」）内嵌子面板，展示「可清理临时缓存 / 本机离线存档（已保护）/ 当前离线包」并支持一键「清理临时缓存」；`设置与权限` 红色按钮改名为「移除小程序并撤销授权」，官方系统小程序「清理临时缓存」改调 `clearRebuildableCache`（不再误删 `local_kv`）。
  - Desktop：顶栏 `···` 菜单新增「清理临时缓存」快捷项，设置弹窗挂载 `ArkmeMiniAppSingleCacheCard`（通过 `miniapps.desktop.storage-summary` / `miniapps.desktop.clear-cache` / `miniapps.desktop.clear-bundle` RPC）。
- **入口 2：App 设置全局管理**
  - iOS：`我的 → 数据管理 → 本地缓存数据` 中 `.miniApps` 统计并清理 `app_cache + __cache__:* + 非活跃旧包`（与 `.appCaches` 下 `icon_cache` 零重复计费），`保留的本地数据` 保护活跃包 + 裸键 `local_kv`；新增 `小程序存储明细 ›` 二级页（`NativeMiniAppStorageDetailPage`）按小程序展示三类占用并支持全局/单应用「清缓存」。
  - Desktop：`设置 → 数据管理 → 小程序缓存管理` 挂载 `ArkmeMiniAppGlobalCachePanel`，支持全局「清理全部临时缓存」、按应用「清缓存」与「删离线包（保留存档）」。

## 4. 关键源码锚点
- `jotmo-extension-publish`：`internal/extension/miniapp_models.go`、`internal/publication/{miniapp_native_ui,miniapp_validator,miniapp_capabilities,miniapp_workshop_service}.go`、`internal/publication/nativeui/arkme-ui.js`
- `jotmo-intelligent`：`internal/miniappworkshop/{client,orchestrator}.go`
- `arkme-dsh-plugin`：`src/miniapps/native-ui/arkme-ui.js`（三端单一真源）、`src/miniapps/desktop-runtime/{local-store,bridge-storage,bridge-dispatch,bridge-script,http-server}.ts`、`src/miniapps/{desktop-runtime,types,validator,publisher,arko-skill,external-skill,template,blueprints}.ts`、`src/client/{ArkmeMiniAppCachePanel,ArkmeDataManagementSettings,ArkmeMiniAppWindowHeader,ArkmeMiniAppPlayerModal}.tsx`、`src/client/miniapp-player/ArkmeMiniAppSettingsAndDiag.tsx`
- `jotmo-frontend-ios`：`Sources/JotmoCore/{MiniAppWaveASupport,MiniAppPackageStore,MiniAppContainer,MiniAppChatImportBridge,MiniAppBridge,MiniAppSecurityPolicy,MiniAppMorePanelPolicy,MobileLocalCacheProjectionOwner,MiniAppNativeUIAssets}.swift`、`App/{NativeMiniAppCoordinator,NativeMiniAppMorePanel,NativeMiniAppShellView,NativeLocalCacheModel,NativeLocalCacheRoute}.swift`

## 5. 踩坑与回归验收要点
- **三端 `arkme-ui.js` 字节一致**：修改后必跑 `node scripts/sync-miniapp-native-ui.mjs --publish ... --ios ...`。
- **桌面端打包曾剥离 `privacy_tier`**：`publisher.ts#buildServerContractManifest` 必须保留 `privacy_tier`，否则 `strict_isolated` 隔离策略在打包后失效。
- **验收项**：① 再次进入已装标准小程序 0ms 直开且首屏 SWR 无白屏；② 清理单/全局临时缓存后裸键 `mp.local` 存档、授权与活跃包 100% 完好；③ 清缓存期间在途旧请求不复活已清缓存；④ `strict_isolated` 零落盘且调用 `mp.cache.*` 返回 `forbidden`；⑤ iOS 真机操作全程 0 `即我 xxx ms` 卡顿。
