# 桌面端微信/钉钉聊天记录导入官方小程序宿主底座与本地导入引擎契约 v2

> 最新编辑时间：2026-12-23 14:25 (UTC-08:00)

## 1. 目标与架构
- 升级桌面端小程序运行时桥接至 **`2.5.0`**（`DESKTOP_MINIAPP_BRIDGE_VERSION = '2.5.0'`），为官方签名小程序「钉钉聊天记录导入」（`privacy_tier: "strict_isolated"`）与「微信聊天记录导入」提供统一宿主桥接、不透明流式媒体代理（`./_media/archive_<token>`）与桌面端 Phase 2 后台本地导入引擎（`mp.importJob.*`）。
- 桌面端承担本地重度导入（目录/备份包选择、SHA-256 校验、后台断点续传，关闭小程序窗口任务仍继续运行，切换账号立即中止并清空内存态），并与移动端共享同一套响应式阅读小程序。

## 2. 负向红线（DO NOTs）
- **严禁**对 `privacy_tier: "strict_isolated"` 小程序写入 `activityLedger.recordMiniAppOpen` / `recordMiniAppClose`、自动注入 `activity:write` / `ai:complete` 基线权限、挂载悬浮 `ArkmeFloatingArkoCompanion` / `preferInHostTaskForm` / `mp.ui.askArko` / Arko 体检修复按钮，或放行 `mp.activity.*` / `mp.ai.*` / `mp.pipeline.*` / `mp.notification.*` / `mp.room.*`。
- **严禁**在播放器授权弹窗（`ArkmeMiniAppPlayerModal.tsx`）或运行时（`desktop-runtime.ts`）维护独立的 all-only 权限白名单副本；必须统一复用 `src/miniapps/types.ts` 导出的 `isMiniAppAllOnlyGrantScope()`，并在 `SCOPE_LABELS` 提供完整中文标题与风险说明（避免默认提交 `range="created_by_app"` 触发 `权限仅支持 range="all"` 阻塞启动）。
- **严禁**向小程序 JS 暴露原始 `oss_key`、预签名 URL 或宿主机本地绝对路径；目录/备份包选择仅返回脱敏 `directoryLabel`（basename）与统计摘要，媒体必须经 `/miniapp-preview/<sid>/_media/archive_<token>` 携带 `Content-Security-Policy: sandbox; default-src 'none'`、`X-Content-Type-Options: nosniff`、`Cache-Control: no-store` 且强校验实时 `currentUserId` 下发。
- **严禁**跨账号残留：`service.accountScope.subscribe(...)` 触发账号切换时，立即调用 `purgeSessionsForAccountSwitch()` 销毁所有会话、清空 `_media/archive_*` 句柄表并 `abortAllImportJobsForAccountSwitch()` 中止全部在途上传任务。
- **严禁**绕过 `/api/v1/extensions/runtime/authorize`（`queryDingtalkArchive` / `manageDingtalkArchive` / `queryWechatImport` / `manageWechatImport`）fail-closed 验权，或对非官方签名小程序开放聊天导入桥接。
- **严禁**微信批次删除走错误路径：必须遵循 `jotmo-data` 真实两段式删除（`/api/v1/import/history/delete/preview` → `preview/status` → `/api/v1/import/history/delete/execute`）。

## 3. 核心源码锚点
- `src/miniapps/types.ts`、`src/miniapps/validator.ts`、`src/miniapps/audit.ts`
- `src/miniapps/chat-import-host-bridge.ts`、`src/miniapps/desktop-import-job-manager.ts`、`src/miniapps/desktop-runtime.ts`
- `src/services/dingtalk-archive-service.ts`、`src/services/wechat-service.ts`、`src/arkme-service.ts`
- `src/client/ArkmeMiniAppPlayerModal.tsx`、`src/client/chat-import-miniapp-config.ts`
- `src/standalone-core.ts`、`src/index.ts`

## 4. 验收项
1. `tests/miniapp-chat-import-privacy.test.ts` 覆盖 `strict_isolated` 校验与运行时隔离、`_media/archive_*` 强校验、账号切换清理、`DesktopImportJobManager` 钉钉目录 SHA-256 预检/分片上传/暂停恢复/切换账号中止及微信 JSON 批量上传。
2. `arkme-gh preflight`（含 `tests/service-architecture.test.ts`）与受影响单测套件 100% 通过。
