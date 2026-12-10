# Arko 伴随思考统一、侧边栏详情直达与私密多轮追问（Desktop Phase 1）v3

> 最新编辑时间：2026-12-10 08:00 (UTC-08:00)

本契约沉淀桌面端（`arkme-dsh-plugin`）在「Arko 随身耳边智囊 / 伴随思考」的产品红线、已下线项、隐私边界与实时交互口径，对齐移动端 `jotmo-frontend-ios/docs/feature-parity/arko-companion-thought.md` v8。

## 1. 产品拍板与明确禁止/已下线项（DO NOTs）

1. **彻底下线旧版私聊回复建议卡片与弹窗**：
   - 已彻底删除 `src/client/ArkoChatSuggestion.tsx`（含 `ArkoChatSuggestionEntry`、`ArkoChatSuggestionDialog`、`chatSuggestionQueue`、`ThoughtAnalysis`、`换一句`、`填入输入框`）。
   - 已删除 `ArkmeThoughtDisplay` 与 `displayView` 投影；`readChatThoughts` 强制忽略任何带非空 `display` 字段的历史 `scene=4/5` 建议行。
   - 严禁在对方发来的消息气泡下方展示自动生成的 Arko 伴随想法（`scene=4` 群聊 / `scene=5` 私聊严格仅限 `item.isMe === true` 且 `visibility === 'user'`）。
   - 严禁在 `ArkoInteractionRow` / `ArkoTimelineService` 中对 `scene=5` 弹出旧建议弹窗；统一跳转至原消息侧边栏详情页。
2. **自动伴随思考严格零噪音与代际防复活**：
   - `readChatThoughts` 在过滤 `generating`/`failed`/空正文前先按 `${recordUid}:${scene}` 推进最高 `generation`，防止旧代 `ready` 行在乱序响应中复活；非 `ready` 或空正文静默丢弃（0px 占位）。
   - 仅主动 `@Arko`（`scene=1/2/3`, `biz=2`）与详情页续聊回复保留生成中/失败重试态。
3. **严禁为私聊/群聊详情页另起一套独立弹窗或第二输入框**：
   - 聊天（`scene=4/5`）与快记共用同一个右侧侧边栏详情抽屉（`ArkmeTimelineDetailDrawer`）、同一套统一延展列表（`DetailExtensionContext` + `RecordThoughtContent`）与唯一底部输入框（`DetailExtensionComposer`）。

## 2. 关键交互与隐私边界

- **气泡底部统一入口 → 单击直达侧边栏详情**：用户发出的私聊（`scene=5`）与群聊（`scene=4`）消息在 `status === 'ready'` 时于自己气泡底部静默展示 `✨ Arko有想法 · 仅你可见 ›`（`ArkoThoughtEntryButton`）；点击直接打开右侧侧边栏详情页并滚动定位到 Arko 回复正文，严禁二次点击或弹窗呈现。
- **详情页内联展示与显式续聊入口**：`RecordThoughtContent` 在详情延展列表顶部直接渲染 Arko 正文（`Arko` + `仅你可见` + 显式 `回复` / `回复中` 按钮，且整卡可点击），点击初始想法或任意 `ready` 的 Arko 续聊行均可通过 `thoughtReplyRef` 发起多轮私密追问（`POST /api/v1/chats/extensions/children/create`，`visibility === 'user'`）。
- **人类私密追问行防静默空转**：详情中已发出的 `extension.privateThoughtReply === true` 人类追问行设为只读（不通过点击触发 `privateThoughtReplyRef`），避免发送后不触发 `jotmo-chat` 续聊；续聊统一以 Arko 初始想法或 Arko 续聊卡片为目标。
- **P0 群聊可见性物理隔离**：`DetailExtensionContext` 将 `/api/v1/thought/replies/list` 返回的续聊按 `recordUid === rootItem.itemUid` 与 `visibility` 严格拆分（`privateThoughtReply` 仅挂 `visibility === 'user'`，公开延展仅挂 `visibility === 'members'`），并按 `(createdAtMillis, generation, id)` 升序展示。
- **P1 公开/私密草稿与附件隔离**：`DetailExtensionComposer` 在聊天私密追问模式（`isChatPrivateThoughtReplyTarget`）下启用独立内存草稿槽，切换/取消回复时互不串联；私密模式下展示 `回复 Arko · 仅你可见` 与 `回复 Arko（仅你可见）…`，并禁用附件按钮、拖放、粘贴文件、`@` 提及和角色选择；上一轮私密续聊生成中禁用重复发送（`Arko 正在回复，请稍候…`）。
- **详情续聊实时唤醒（B3）**：`ThoughtRealtimeService` 解码 `/api/v1/ainotify/sse/ai` 的 `biz_type === 10`（`root_record_uid` + 可选 `chat_session_uid` + `status ∈ {'ready', 'failed'}`），发出 `thoughtReplyRootUid` 事件；`useThoughtContinuations` 秒级唤醒刷新（保留 3s 兜底轮询），`RecordThoughtsProvider` 忽略纯续聊事件避免重查气泡列表。
- **Phase 3 朗读元数据透传**：`ArkmeRecordThought`、`record-thought-service`、`chat-thought-service` 透传可选 `speechMood` / `speechLead`。

## 3. 核心源码锚点

- `src/record-thought-contract.ts`
- `src/services/chat-thought-service.ts`
- `src/services/thought-realtime-service.ts`
- `src/client/ArkoThoughtEntryButton.tsx`
- `src/client/RecordThoughts.tsx`
- `src/client/ArkmeNoteDetails.tsx`
- `src/client/thought-continuations.ts`

## 4. 跨端验收检查项

- [x] 私聊收到对方消息后无旧建议按钮/卡片，对方气泡下无伴随思考入口。
- [x] 私聊/群聊发送自己消息后，自己气泡下静默出现 `✨ Arko有想法 · 仅你可见 ›`，点击直接打开右侧侧边栏详情页并直接呈现 Arko 回复（无二次点击、无弹窗）。
- [x] 在侧边栏详情页点击 Arko 初始想法或续聊的「回复」按钮/卡片，底部输入框切为 `回复 Arko · 仅你可见` / `回复 Arko（仅你可见）…`，发送后出现私密追问行与 `Arko 正在回复…`，`biz_type=10` 到达后秒级展示续聊并可继续多轮沟通。
- [x] 群聊同条消息下公私续聊严格隔离；私密草稿取消后绝不回流至公开延展输入框，且私密模式禁附件与 `@` 提及。
