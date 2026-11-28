# 小程序开放通知能力与「通知」对话聚合（桌面端 DSH 跨端契约） v6

> 最新编辑时间：2026-11-28 02:36 (UTC-08:00)

本契约记录 `arkme-dsh-plugin` 在本机 Arko 小程序创作、桌面端体验运行容器、桌面端「通知」对话聚合、公共 SDK 与 DSH 会话 Tools 中的小程序通知实现边界与避坑约定，与 iOS 端（`jotmo-frontend-ios/docs/feature-parity/miniapp-notifications.md`）及后端 5 仓保持一致。

## 1. 产品拍板与禁止项（DO NOTs）

1. **禁止本机 Arko 再回答“即我小程序没有独立的通知权限”或用「安排」替代通知**：
   - `src/miniapps/arko-skill.ts` 与 `src/miniapps/template.ts` 已明确开放 `notification:send` 与 `window.mp.notification.*` 完整能力及防骚扰配额。
2. **`notification:send` 永久强制可选（`required: false`、`default_range: "all"`）**：
   - `validator.ts` 与脚手架 `verify-bundle.mjs` 拒绝 `required: true` 或非 `all` 范围；`self-heal.ts` 自动修复为 `{ required: false, default_range: "all" }`；`desktop-runtime.ts` 在 `openLocal`/`openCloud` 再次强制归一化，安装授权页默认关闭且绝不阻断启动。
3. **原生按需授权防骚扰冷却**：
   - `mp.notification.requestPermission({ reason })` 在桌面端通过单次不可伪造 `confirmationToken` 弹出原生确认框（`暂不开启` / `允许通知`）；用户点击「暂不开启」后进入同会话冷却（后续调用返回 `{ granted: false, status: "denied", cooldown: true }`），不二次打扰；持久化授权失败抛 `upstream_unavailable` 不误触发冷却。
4. **「通知」对话历史保留与统一矢量图标**：
   - 左侧头像使用单色线性 SVG `assets/notification-icons/miniapp-linear.svg`（禁止直接裁切小程序包占位 `icon.png`）；卡片顶部展示小程序名称与正文，点「打开小程序 →」透传 `launchParams`（`notification_uid` / `notification_route`）拉起 `ArkmeMiniAppPlayerModal`。
   - 小程序关闭通知或下架后保留历史记录；点击不可用小程序卡片时展示温和提示不删历史。

## 2. 统一 Host Owner 与三消费面覆盖

- **单一 Host Owner**：`src/services/miniapp-notification-service.ts`（挂于 `ArkmeService`，经 `authenticatedIntelligentPost` 调用 `jotmo-intelligent` `/api/v1/miniapps/notifications/{list,summary,mark-read}` 与 `/rules/{list,toggle,delete}`）。
- **SSE 实时失效**：`src/services/chat-realtime-service.ts` 监听 `projection == "miniapp_notifications"`，失效读缓存并向浏览器广播 `projection-invalidated` → `src/client/miniapp-notification-store.ts` 自动刷新（辅以 30s 后台轮询与焦点恢复）。
- **Tools**：`src/tools/miniapps/index.ts` 注册 `arkme_miniapp_notifications_list`、`arkme_miniapp_notifications_read`、`arkme_miniapp_notification_rules_list`、`arkme_miniapp_notification_rule_manage`（写操作均强制两轮人工确认）。
- **SDK**：`src/sdk/index.ts` 暴露能力门控（`features.miniAppNotificationsV1`）的 `listMiniAppNotifications`、`miniAppNotificationSummary`、`markMiniAppNotificationsRead`、`listMiniAppNotificationRules`、`toggleMiniAppNotificationRule`、`deleteMiniAppNotificationRule`。
- **UI**：`ArkmeMiniAppPlayerModal.tsx`（可选授权、按需弹窗、权限与云端规则设置抽屉）+ `ArkmeNotificationCenter.tsx` / `ArkmeNotificationMessage.tsx`（「小程序」筛选、未读聚合、可见已读回执、点卡直达小程序）。

## 3. 核心源码锚点

- 创作与校验：`src/miniapps/types.ts`、`src/miniapps/validator.ts`、`src/miniapps/self-heal.ts`、`src/miniapps/arko-skill.ts`、`src/miniapps/template.ts`、`src/miniapps/sdk-runtime.ts`、`src/miniapps/mock-bridge.ts`
- 桌面容器与规则设置：`src/miniapps/desktop-runtime.ts`、`src/client/ArkmeMiniAppPlayerModal.tsx`
- 通知聚合、Host/Tools/SDK：`src/miniapp-notification-contract.ts`、`src/services/miniapp-notification-service.ts`、`src/host-api.ts`、`src/sdk/index.ts`、`src/tools/miniapps/index.ts`、`src/client/miniapp-notification-store.ts`、`src/client/ArkmeNotificationCenter.tsx`

## 4. 实测与交叉评审已踩坑清单（Gotchas）

1. **权限设置单权更新 + 同安装多会话同步与冲突拦截**：权限设置抽屉与 `requestPermission` 统一走单权限原子 `toggle: { scope, enabled }`，由 Host 按 `installationId` 权威持久化授权状态串行合并并同步所有同安装活动会话，防止旧会话全量覆盖复活已撤销通知或扩大非目标权限范围；全量授权页显式展示既有 `topics` 范围、支持用户显式缩权为 `created_by_app`，并携带 `expectedGrantRevision` 防并发覆盖。
2. **禁止小程序小版本更新重弹授权或重置通知与数据范围设置**：`ArkmeDesktopMiniAppRuntime` 复用稳定的 `dsh-preview-${userId}-${extensionId}` 作为 `installationId`，在 `grants-v1.json` 中同步持久化 `grants` 与上一版 `manifestPermissions` 快照。更新到新版本/新包哈希时，按「新版 manifest vs 上一版 manifest」精确比对：
   - **权限与默认范围无扩张**（含界面微调、权限缩减/删除、用户主动调窄数据范围后新版清单未再扩张、或新版仅首次新增可选 `notification:send` 保持关闭）：在安装级锁内静默调用 `/api/v1/miniapps/grants/upsert` 续期新 `(version, web_sha256)`，100% 保留上次所有已开设置（含 `notification:send` 与调窄范围）直接 `grantsConfirmed=true` 打开，避免云端定时提醒中断；续期请求失败则 fail-closed 回退确认页并保留全部旧设置。
   - **权限新增 / 可选升必需 / 清单默认范围扩张**：才弹出「权限变更确认」页，保留全部未变设置并在变更项展示 `新增 / 升级为必需 / 范围扩大` 徽标；`arkme_miniapp_publish` 调用 `openLocal` 时透传 `result.artifact_sha256`，消除本地预览与云端打开哈希不一致导致的重复弹窗。
3. **规则列表并发加载乱序防覆盖**：`ArkmeMiniAppPlayerModal` 拉取云端提醒规则必须携带递增 `requestSeq` 与 `AbortController` 信号并校验当前 `sessionId`，防止并发暂停/删除规则时较早返回的旧响应覆盖最新规则列表。
4. **`sdk-types.generated.d.ts` 必须通过 `openapi-sync.ts` 同步生成**：修改 SDK 类型时须同步更新 `src/miniapps/openapi-sync.ts#generateMiniAppSDKTypesDTS()`，否则 `T-P1-13` 漂移检测单测失败；新增 `ArkmeService` 域服务与方法须同步登记到 `tests/service-architecture.test.ts`。

## 5. 验收检查项

- [ ] 本机 Arko 创作声明 `notification:send` 的小程序通过 `verify-bundle` 校验，强制 `required: false`、`default_range: "all"`。
- [ ] 桌面端体验授权页默认关闭「发送通知」，不开启也可启动；点击小程序内申请按钮弹出「允许通知 / 暂不开启」，拒绝后同会话冷却。
- [ ] 授权后 `mp.notification.send` 与 `schedule.upsert` 生效，权限设置抽屉可展示今日配额与规则并启停/删除；「通知」对话可筛选「小程序」并点卡带参拉起小程序。
- [ ] 公共 SDK 与 DSH 会话 Tools 复用同一 Host Owner，写操作均具备账号作用域校核与确认门禁。

## 6. 无感更新跨端验收边界

- [ ] 同权限 UI 更新自动续期 `(version, web_sha256)`，通知开关、主题与数据范围不变；首次新增可选通知仍保持关闭。
- [ ] 新增权限、可选升必需、声明范围或后台能力扩张才重确认；取消不替换旧授权，未变设置保持预填。
- [ ] 多窗口撤权与更新确认交错不能复活旧授权；续期失败不得宣称已授权。
- 2026-11-28 整合最新 dev 时，`openLocal` 与 `openCloud` 必须同时保留 `manifestCapabilities` 和 `display`：前者决定重授权，后者决定全屏/方向等原生体感，两者不可互相覆盖。
- 本地新代码验证与生产 Runtime 激活分别验收；此阶段未经生产发布不得把 Phase 3 标为已上线。

本次源码、真实账号与 TEST 三阶段验证及未发布边界见 [验证记录](../validation/miniapp-seamless-update-20261128.md)。
