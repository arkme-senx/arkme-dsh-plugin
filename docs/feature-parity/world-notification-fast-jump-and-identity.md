# 桌面端世界评论通知极速直达与真实头像昵称对齐 v1

> 最新编辑时间：2026-12-15 18:10 (UTC+08:00)

本契约沉淀桌面端（`arkme-dsh-plugin`）在「通知中心点击世界评论通知直达对应发布内容」及「评论人头像/昵称展示」上的核心拍板、红线与避坑点，供移动端 / Web 对齐时复用。

## 1. 产品拍板与明确禁止项（DO NOTs）

1. **严禁出现 `"Arkme用户"` 兜底文案**：
   - 后端公开身份统一按「自定义 > 微信 > 唯一有效手机号尾号（`即我用户<后4位>`）」回退；
   - 客户端在服务端返回空昵称或历史 `"Arkme用户"` 时统一兜底为 `"即我用户"`（`WORLD_DEFAULT_PERSON_NAME`），严禁硬编码 `"Arkme用户"`。
2. **禁止点击世界通知后等待全量评论树探测才渲染**：
   - 点击通知时先立即展示 `world.notification-target` 返回的 `root` 与 `path`（高亮并定位目标评论），随后在后台仅拉取根帖评论第 1 页并合入；
   - 严禁在通知跳转时对评论列表并发探测已知无子回复的叶子评论（当后端返回 `extendCount === 0` 时跳过子回复探测）。
3. **禁止因时间戳导致通知行 `id` 每次刷新漂移**：
   - 通知定位令牌 `arkme-world-notice-v1.<sealed>` 必须使用 `TimelineTokenCodec` 对纯 `recordUid` 做确定性密封（绑定 `uniqueCode + environment + viewerUserId`，不混入 `Date.now()`），既避免内存中 `worldRecordRefs` 15 分钟/4096 条淘汰导致通知点不开，又保持 `item.id = "world:" + interactionRef` 稳定不触发 React 整行卸载重挂；点击时仍走服务端 `/api/public/v1/world/thread` 实时鉴权。
4. **禁止将世界只读请求误塞入 `write` 串行车道**：
   - `/api/public/v1/world/read`、`/world/query`、`/world/thread`、`/api/v1/world-interaction/summary`、`/api/v1/auth/get-avatar-urls`、互动路径下的 `/api/public/v1/extensions/detail` 均必须显式声明 `{ lane: 'interactive-read' }`。
5. **禁止通知跳转期间重复拉取同一目标或污染 Feed 视图**：
   - `ArkmeSidebar` 保持稳定 `key="world:${env}:${userId}"` 并通过 `navigationRevision` 驱动通知跳转，不因点击通知整棵卸载重挂载 `ArkmeWorldSurface`；
   - `notificationView` 与 `views.all`/`views.mine` 隔离存储；`notificationFocus` 存在时禁止 `WorldInteractionPreview` 重复触发 `world.replies`。

## 2. 通知中心头像与角标口径

- **可跳转世界评论通知**（`kind === 'world'` 且存在 `worldInteractionRef` 与作者展示信息）：
  - 主头像展示评论人真实头像（自定义/微信图片或 12 色 `phone_avatar` 尾号圆标，复用 `ArkmeAvatar.tsx` 的 `phoneDefaultAvatarBackground` 调色板）；
  - 原世界地球图标缩为右下角 14px 圆形来源角标（`.arkme-notification-avatar-badge`）。
- **已不可访问/无跳转目标的世界通知**：保持纯世界静态图标，不渲染人物头像角标。

## 3. 核心源码锚点

- `src/services/world-service.ts`：交互读车道、确定性 `arkme-world-notice-v1` 定位符、并行化头像与索引策略预取、`extendCount` 透出、`extensionPublicationShare` 共享在途请求与调用方 `AbortSignal` 隔离竞速、`即我用户` 统一兜底。
- `src/client/world-comment-page.ts`：`extendCount === 0` 跳过叶子回复探测。
- `src/client/ArkmeWorldSurface.tsx` + `src/client/ArkmeSidebar.tsx`：`WorldNotificationSeedPath` 首屏即渲、`notificationView` 状态隔离、`navigationRevision` 免卸载跳转、12 色手机尾号头像。
- `src/client/ArkmeNotificationCenter.tsx` + `src/client/ArkmeNotificationMessage.tsx` + `src/client/notification-conversation.css`：评论人真实头像 + 世界来源角标。

## 4. 实测避坑清单（Gotchas）

1. `/api/public/v1/world/thread` 返回顺序为 `[root, ..., target]`（根帖在下标 `0`、`parent_record_uid === ""`，目标评论在 `raw.at(-1)`），不可反写校验方向。
2. `WorldInteractionPreview` 会在 `interactionsOpen` 尚未切为 `true` 时抢先挂载发起一次 `world.replies`，因此 `notificationFocus` 存在时必须抑制预览拉取，且在设置 `notificationView` 之前先置位 `interactionsOpen`。
3. `extensionPublicationShare` 多个并发调用复用同一 `inFlight` 时，不得把单个调用方的 `AbortSignal` 传给共享底层请求，否则一个组件卸载会误取消另一个调用方；应在共享 Promise 外层用 `raceWithAbortSignal` 独立响应取消。

## 5. 跨端验收检查项

- [ ] 通知中心世界评论项展示评论人真实头像/手机尾号彩标 + 右下角世界角标，无 `Arkme用户` 文案。
- [ ] 点击通知瞬间展示对应帖子与高亮目标评论，随后后台补全首屏其他评论，无重复 `world.notification-target` 与无意义的叶子探测请求。
- [ ] 刷新通知中心列表不导致行 `id` 变化，15 分钟后或清空内存引用后仍可正常点开（已删/无权评论仍被服务端 404 拦截）。
