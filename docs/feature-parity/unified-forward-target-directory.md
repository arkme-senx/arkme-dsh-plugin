# 跨端功能契约：统一转发目标目录与个人 Bot 可达性 v4

> 最新编辑时间：2026-12-31 00:13 (UTC+08:00)
> 状态：`桌面端 4→1 统一改造已完成 R1+R2+R3 全部评审修复与构建回归，准备提交 PR 与合入发版（codex/c20261230-unified-forward-directory）` ｜ 配套后端：零后端改动

## 1. 产品拍板与明确禁止项（DO NOTs）
- **[MUST]** 每端只允许维护 **唯一一套转发目标目录服务 + 唯一一套统一选择器内核 + 唯一一套目标延迟解析器**；各业务入口（私聊/群聊、团队消息通道、快记/主题、Bot 对话、Arko、长文、划词、世界动态、录音转写、文件/图片预览、系统分享）仅通过声明式能力配置（`ForwardTargetCapabilities`）与提交适配器接入，严禁入口自行拉取 `/chats/list`、`sources.list` 或 `/bot/list` 拼装目标数组。
- **[MUST]** 统一转发目录必须合并完整个人 Bot 名录（桌面 `directory.directory.bots`；移动端 `POST /api/v1/bot/list`），纳入全部 **Chat-owned 且未失权** 的个人 Bot（`conversationProjection === 'chat'` / `chat_session_uid` 非空，含 `openclaw` 如「开工 · Antigravity」与 `persona` Bot）。
- **[MUST]** 去重与展示口径全端统一：
  - 以账号域内 `chat_session_uid`（桌面 `chatSourceKey`）为唯一去重键，同一 Bot 同时存在于 `/chats/list` 与 `/bot/list` 时合并为单条，展示名与头像优先取 Bot 实时名录/缓存；
  - 默认「最近/聊天」列表严格对齐主会话列表（置顶 + 活跃时间混排非隐藏的真人私聊、群聊与 Chat-owned 个人 Bot；**明确首页隐藏不打扰默认推荐，但分页缺席 ≠ 隐藏**）；
  - 移动端「联系人」Tab 补齐「我的 Bot」分组（对齐通讯录）；
  - 桌面端与移动端搜索**全量覆盖全部可投递 Chat-owned Bot（穿透分页截断与首页隐藏）**；离线 Bot 仅展示状态，不阻止转发。
- **[DO NOT]** 严禁把无 `chat_session_uid` 的历史 Subject-owned 通知型 Bot（`webhook` / 旧 `subject_uid`）纳入聊天转发目标，也不得伪造 `sourceRef` 或用 `subject_uid` 冒充 `chat_session_uid`。
- **[DO NOT]** 严禁对用户本人的个人 Bot 触发社交绑定手机号门禁或人际好友拒收校验（仅对明确识别的真人私聊执行）；严禁用 `peerID > 0` 或 `private_chat` 简单推断能力并误滤个人 Bot。
- **[DO NOT]** `/bot/list` 瞬时失败时必须保留可信缓存与已在会话列表中确认的 Bot 私聊，严禁把请求失败解释为全部 Bot 已被删除。
- **[RETIRED]** 桌面端下线 3 套旧独立转发弹窗/目录路径：`ArkmeSidebar` 原生/划词/世界分支的 `ArkmeForwardTargetDialog` + `useForwardTargetDirectory`、`ArkmeMessageActions` 自建 `<section role="dialog">` + `sources.list(80)`、`RecordingTranscriptForward` 自建目标列表弹窗 + `sources.list(50)`。

## 2. 关键交互与能力边界
- **声明式能力矩阵（`ForwardTargetCapabilities`）**：
  - `allowSelfAndTopics`（默认 `true`；录音转写受 `recordings.forward.capabilities` 控）
  - `allowTeamConversations`（默认 `true`；`message-actions.forward`、DSH 原生/划词/世界快照与录音转写设为 `false`）
  - `allowBots` / `allowGroupChats`（通用消息转发默认全为 `true`）
- **延迟安全引用解析（桌面端）**：选中态仅存稳定 `forwardTargetKey`；提交时若 `bot` 目标尚未在原始 `arkmeChatDirectory.getSnapshot().sources` 中命中 `private_chat` `sourceRef`，按需调 `directory.bot.open-chat` 换取 sealed `sourceRef` 并校验账号一致与 `sourceKey` 稳定，再交由 `UnifiedForwardAttempt` 走既有投递接口。
- **合理保留独立的非通用消息转发选人器**：iOS 声纹共享（仅真人）、小程序纯权限授权/上下文选人器（非消息转发，仅对齐 `bot_participants` 标题显示）。

## 3. 核心源码锚点（桌面端）
- `src/client/unified-forward-targets.ts`：`ForwardTarget`（含 `bot`）、`ForwardTargetCapabilities`、`arkmeBotAllowsForward`、`projectUnifiedForwardTargets`、`searchForwardRows`（含隐藏 Bot 搜索穿透）
- `src/client/unified-forward-directory.ts`：`useUnifiedForwardDirectory` 唯一目录 Hook（合并 `directory.directory.sources`、`directory.directory.bots`、`searchableHiddenRows`、`botPinnedKeys`、团队通道与发给自己）
- `src/client/UnifiedForwardDialog.tsx`：统一转发弹窗内核、Bot 头像渲染、社交门禁按类型分流与提交前 `resolveForwardBotSource`
- `src/client/TeamForwardDialog.tsx`、`src/client/ArkmeSidebar.tsx`、`src/client/ArkmeMessageActions.tsx`、`src/client/recordings/RecordingTranscriptForward.tsx`：全量统一接入 `UnifiedForwardDialog`

## 4. 实测与评审踩坑清单（Gotchas）
1. **`projectBotChatDirectory` 抽离陷阱**：`arkmeChatDirectory.getConversationSnapshot()` 会把 `chat`-projected Bot 从 `directory.directory.sources` 抽离到 `directory.directory.bots`；只消费 `directory.directory.sources` 必然导致团队通道和普通聊天转发全部丢失个人 Bot。
2. **搜索选中隐藏 Bot 被误清**：`UnifiedForwardDialog` 的 `availableKeys` 清理副作用必须把 `searchableHiddenRows` 纳入 `liveTargets`，否则搜索并勾选首页隐藏 Bot 后会在下一帧被清掉。
3. **`openBotChat` 返回体无明文 `sourceKey`**：`BotService.openBotChat` 为防泄露原始 `chat_session_uid` 不在返回体中写入 `sourceKey`；客户端解析后须用已有的不透明 `bot.chatSourceKey` 回填 `sourceKey`，保证 `forwardTargetKey` 与 `RecordingForwardAttempt` 重试幂等键完全稳定。
4. **`persona` Bot Provider 必须纳入白名单**：`user_id=11` 线上存在 6 个 `provider: "persona"` 的 Chat-owned 个人 Bot（如「地道英文翻译」「阿怀」），桌面 Host `arkmeNormalizeBotProvider` 必须保留 `'persona'`（仅创建器限制为 `openclaw | webhook`）并赋予 `privateChatOutboundEnabled`，否则 6 个 Bot 会在 `BotService.listBots()` 阶段被静默丢弃。
5. **`restoreVisibility: false` 避免转发前篡改首页隐藏**：`UnifiedForwardDialog` 提交时通过 `directory.bot.open-chat` 解析首页隐藏 Bot 的 `sourceRef` 必须传 `restoreVisibility: false`，确保仅换取发送引用而不会在提交前或失败时意外恢复侧边栏可见性。
6. **隐私锁摘要剥离与隐私变更即时回收**：`projectBotChatDirectory` 合并 `source.privacyLocked === true` 时必须无条件清空 Bot 缓存的 `latestMessagePreview`；`selfPrivacyRevision` 外部变更时立即从 `selected` 移除未发送的个人目标并在 `send()` 循环中二次校验，防止隐私锁切换竞态。
7. **失权或 `allowBots: false` 的 Bot 禁止回流为普通私聊**：`allBotChatKeys` 必须覆盖 `directory.directory.bots` 中全部 Chat-owned Bot（含 `conversationAccessDenied`），避免被 `sources` 或 `privateInteraction` 误当作真人私聊重新注入列表。
8. **部分失败重试仅保留未成功目标选中态**：批量转发部分成功、部分失败时，自动将已成功目标移出 `selected`（保留 `disabled` + `aria-pressed="false"` + `已转发` 提示），仅让失败目标保持 `aria-pressed="true"` 并输出「已转发 X 个目标，Y 个失败，可重试」；跨重试/重开弹窗通过 `attempt.hasSent(key)` 禁止重复投递已成功目标。
9. **转发完成横幅按目标类型跳转**：导出统一 `openResolvedForwardTarget`——Bot 目标走 `arkmeUi.openBotConversation(bot)`、团队会话走 `openTeamMessages(...)`、普通会话走 `selectSource`/`activateSource`，避免把 `bot` 目标当作普通会话静默跳转失败。
10. **冷启动持久化 Bot 路由与失权撤销**：`BotService.openBotChat` 必须兼容冷启动恢复的 `arkme-bot-directory-entry-v1` token（按已校验 `botId` 匹配实时 `listBots()`）；当已选 Bot 在弹窗打开期间被撤销或 `conversationAccessDenied` 时，立即从 `selected` 与 `resolvedBotSourcesRef` 清除并在提交前/后二次核验，绝不因 `attempt.hasAttempt` 保留失权 Bot 允许重试。
11. **录音转写转发无稳定键保护**：`RecordingTranscriptForward` 对 `recordingForwardTargetKey(source) === ''` 的目标立即拒发并避免写入 `hasAttempt`/`hasSent`。
12. **延迟解析会话键绑定 + 实时失权拦截 + 删除后不退化为普通私聊**：`directory.bot.open-chat` 透传 `expectedChatSourceKey` 由 Host 双向校验 `bot.chatSourceKey` 与打开后 `chatDirectorySourceKey`，并在调用 `private-chat/open` 前先拒绝实时 `conversationAccessDenied === true`；客户端 `UnifiedForwardDialog` 在 `availableKeys` 与 `send()` 中绑定目标 `kind` 与 `botTargetIdentity`，防止 Bot 删除后残留同键 `private_chat` 冒名顶替参与重试；重进「本人主题」目录不清空既有 `topics` 避免误清已选主题；创建接口收窄至 `ArkmeBotCreateProvider`。

## 5. 跨端验收检查项
- [ ] `user_id=11` 真实数据下，7 个 Chat-owned Bot（含「开工 · Antigravity」及 6 个分页外 Persona Bot）均可被发现/搜索且无重复，12 个旧 Subject-owned Bot 不混入。
- [ ] 桌面端团队消息通道多选转发、私聊/群聊转发、Bot/Arko/长文转发、DSH 原生/划词转发、录音转写转发全部命中同一 `UnifiedForwardDialog` 且均能选中并转发给「开工 · Antigravity」。
- [ ] 首页隐藏的个人 Bot 默认不出现在推荐列表，输入关键词可搜到并成功转发（缺失 `sourceRef` 自动经 `directory.bot.open-chat` 换取），且未绑手机号账号不被误拦。
- [ ] 静态护栏单测确保转发业务模块不再绕过统一目录直调 `sources.list` / `/chats/list` / `/bot/list`。
