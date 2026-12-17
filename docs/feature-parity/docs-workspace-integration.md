# 桌面端 DSH 即我文档入口、聊天协作卡片与 `@同事` 通知融合契约 v1

> 最新编辑时间：2026-12-12 10:02 (UTC-08:00)

本契约沉淀 `arkme-dsh-plugin` 集成即我文档（`docs.jotmo.cc` / `jotmo-docs.senguo.me`）Phase 2.5 生态能力的设计约束、接口锚点与踩坑，并与 `jotmo-docs/docs/feature-parity/web-docs-and-sheets-suite.md`（v6）保持跨端对齐。

## 1. DO NOTs（不可违背红线）
1. **严禁向外泄露账号 `refreshToken` 或跳过 `Host`/来源校验**：桌面端 `docs.open` 仅在本地 `127.0.0.1` 非 `webMode` 下颁发 60s 一次性 `handoff_nonce`，回调 `GET /arkme-self/api/docs-sso/complete` 严格核对 `req.socket.remoteAddress`、`Host == 127.0.0.1:<port>|localhost:<port>`、`used == false`、`accountScopedSession` 未切换账号后再调 `web-sso-code`（`audience="docs"`）并发出 302 跳转。`webMode` 下不挂载回环免密路由，直接新标签打开。
2. **严禁跨账号/跨环境残留私密文档预览或通知**：
   - `DocsService` 缓存的 `docsSessionCache` 与 `pendingHandoffs` 必须在 `runtime.subscribeAccountScope` 变化或 `dispose()` 时立即清空；
   - 客户端 `docsLinkPreviewClient` 与 `ArkmeDocsLinkCard`（`useSyncExternalStore(arkmeAuthStore)`）、`docsNotifications` 均以 `env:userId` 为作用域并在切换账号或跨环境时即时清空；
   - `presentation="detail"` 详览态与 Markdown 代码块/行内代码中的 URL 严禁触发链接预览。
3. **严禁泄露无权私密文档标题与空间名**：`docs.link.preview` 对无权查看链接仅渲染锁定占位卡（「暂无权限查看此文档」），不渲染任何私有标题与空间名；聊天消息中的 `#fragment` 在请求预览前剥离以保证去重命中。
4. **严禁在 `jotmo-docs` / `arkme-dsh-plugin` 另起平行的推送轮询通道**：实时失效唯一复用 `jotmo-im` SSE `t=25` `projection === 'docs_notifications'`（含重连 `reconcile` 兜底失效）驱动 `DocsNotificationStore` 刷新并聚合进桌面统一「通知」中心。

## 2. 三大能力域与源码锚点
- **免扫码回环 SSO 与直达入口**：
  - `src/docs-contract.ts`（`parseDocsLinkTarget` / `collectDocsLinkTargets` / `sanitizeDocsOpenPath` / `docsReturnPathFromInput`）
  - `src/services/docs-service.ts`（`prepareOpenUrl` / `completeSsoHandoff` / `previewLink` / `notificationSummary` / `listNotifications` / `markNotificationsRead`）
  - `src/docs-sso-routes.ts`、`src/host-api.ts`、`src/index.ts`、`src/standalone-core.ts`
  - `src/client/docs-open.ts`、`src/client/ArkmeProductNavigation.tsx`（左侧栏「文档」）、`src/client/redesign/contacts/TeamDetailPane.tsx`（团队详情「团队文档」）
- **聊天内 `docs.jotmo.cc` 富协作卡片**：
  - `src/client/docs-link-preview-client.ts`（并发 3 / 账号隔离 LRU 缓存）
  - `src/client/ArkmeDocsLinkCard.tsx`（Doc 蓝 / Sheet 绿 / 工作台 indigo / 公开分享 / 无权锁卡）
  - `src/client/ArkmeRichContent.tsx`（`ArkmeMessageContent` 在对话与团队消息复用同一渲染链路）
- **`@同事` 评论通知聚合与直达高亮**：
  - `src/client/docs-notification-store.ts`、`src/client/realtime-client-events.ts`（`docs_notifications`）
  - `src/client/ArkmeNotificationCenter.tsx`（「文档」筛选、未读数汇聚、自动与点击已读、点开直达 `?node=...&thread=...`）
  - `src/client/ArkmeNotificationMessage.tsx`、`assets/notification-icons/docs-linear.svg`

## 3. 验收检查项
1. `pnpm run typecheck && pnpm run build && arkme-gh preflight` 通过，且 `service-architecture.test.ts`、`host-operation-contract.test.ts` 与 `docs-integration.test.tsx` 全绿。
2. 团队详情点击「团队文档」、左侧栏点击「文档」、通知卡片点击「查看文档定位 →」、聊天链接点击卡片均正确透传回环 SSO 或深链。
3. 切换账号或发送无权文档链接后，客户端不触发越权预取、不保留上一账号缓存标题。
