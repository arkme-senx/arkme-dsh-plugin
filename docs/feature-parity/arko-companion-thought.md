# Arko 伴随思考统一与旧私聊回复建议下线（Desktop Phase 1）v1

> 最新编辑时间：2026-12-01 19:43 (UTC-08:00)

本契约沉淀桌面端（`arkme-dsh-plugin`）在「Arko 随身耳边智囊 / 伴随思考」Phase 1 的产品红线、下线项与实时交互口径，供 iOS / Android / HarmonyOS / Web 跨端对齐。

## 1. 产品拍板与明确禁止/已下线项（DO NOTs）

1. **彻底下线旧版私聊回复建议卡片与弹窗**：
   - 已删除 `src/client/ArkoChatSuggestion.tsx`（含 `ArkoChatSuggestionEntry`、`ArkoChatSuggestionDialog`、`chatSuggestionQueue`、`ThoughtAnalysis`、`换一句`、`填入输入框`）。
   - 已删除 `ArkmeThoughtDisplay` 与 `displayView` 投影；`readChatThoughts` 强制忽略任何带非空 `display` 字段的历史 `scene=5` 建议行。
   - 严禁在对方发来的消息气泡下方展示自动生成的 Arko 伴随想法（`scene=4` 群聊 / `scene=5` 私聊严格仅限 `item.isMe === true`）。
   - 严禁在 `ArkoInteractionRow` / `ArkoTimelineService` 中对 `scene=5` 弹出旧建议弹窗；统一跳转至原消息详情页。
2. **自动伴随思考严格零噪音**：
   - 对 `scene === 4 || scene === 5`（自动触发），非 `ready`（`generating` / `failed`）或空正文行必须完全隐藏，**严禁**展示 `"Arko 正在思考…"`、`"生成失败"` 提示或占位高度。
   - 仅主动 `@Arko`（`scene=1/2/3`, `biz=2`）与详情页续聊回复保留生成中/失败重试态。

## 2. 关键交互口径

- **气泡底部统一入口**：用户发出的私聊（`scene=5`）与群聊（`scene=4`）消息，在 `status === 'ready'` 时于自己气泡底部静默展示 `✨ Arko有想法 · 仅你可见 ›`（`ArkoThoughtEntryButton`）。
- **无退化详情续聊**：点击 `scene=4` / `scene=5` 入口统一进入标准消息详情抽屉（`RecordThoughtContent`），点击 Arko 气泡即可通过 `replyTargetRef` + `privateThoughtReply: true` 发起私密多轮追问（仅自己可见）。
- **详情续聊实时唤醒（B3）**：`ThoughtRealtimeService` 解码 `/api/v1/ainotify/sse/ai` 的 `biz_type === 10`（`root_record_uid` + 可选 `chat_session_uid` + 终态 `ready/failed`），发出 `thoughtReplyRootUid` 失效事件；`useThoughtContinuations` 订阅后立即刷新（仍保留 3s 兜底轮询），同时 `RecordThoughtStore` 忽略纯续聊事件避免无效列表重查。
- **Phase 3 朗读元数据透传**：`ArkmeRecordThought` 与 `record-thought-service` / `chat-thought-service` 透传可选 `speechMood`（`speech_mood`）与 `speechLead`（`speech_lead`），为耳机自动朗读模式预留。
- **文案统一**：自动设置与积分消费统一由 `阿森有想法` / `聊天中的建议` 更新为 `Arko 有想法` / `聊天里的想法`。

## 3. 核心源码入口

- `src/record-thought-contract.ts`
- `src/services/chat-thought-service.ts`
- `src/services/record-thought-service.ts`
- `src/services/thought-realtime-service.ts`
- `src/client/RecordThoughts.tsx`
- `src/client/ArkoThoughtEntryButton.tsx`
- `src/client/thought-continuations.ts`

## 4. 跨端验收检查项

- [ ] 私聊收到对方消息后，对方气泡下无任何回复建议卡片/按钮（0 高度）。
- [ ] 私聊/群聊发送自己的消息并满足触发条件后，自己气泡下静默出现 `✨ Arko有想法 · 仅你可见 ›`。
- [ ] 点击入口进入详情页可看到完整 Arko 想法，点击 Arko 回复可继续私密多轮追问，且 `biz_type=10` 到达时秒级刷新。
- [ ] 旧历史带 `display` 的建议行与非 `ready` 自动行不泄露到 UI。
