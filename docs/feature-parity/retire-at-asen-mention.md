# 退役对话中已失效的 `@阿森` 提及功能与触发链路 v1

> 最新编辑时间：2026-12-29 08:45 (UTC-08:00)

本契约统一 iOS / Desktop（`arkme-dsh-plugin`）/ Android / HarmonyOS 与后端（`jotmo-chat` / `jotmo-intelligent` / `jotmo-data`）在退役旧 `@阿森` 提及能力后的产品红线、兼容边界与验收口径。

## 1. 明确禁止项（DO NOTs）
1. **严禁任何端再展示 `@阿森` 提及候选或重试引导**：
   - 群聊、私聊、消息详情延展、发给自己与主题输入框中均禁止注入 `bot_uid="asen"` / `reserved_chat_asen` 候选，禁止动态 Bot 列表或 `bot_participants` 漏放 `"asen"`；
   - 严禁头像长按菜单将 `"asen"` 标记为可提及；
   - 严禁在失败态 Thought 卡片展示「重新提问（填入 `@阿森 `）」或宣传“历史名称阿森和 @阿森 仍可继续使用”的死文案；
   - Desktop 发给自己 / 默认分类 / 主题无其他合法 `@` 候选时直接关闭 `@` 弹层，禁止展示空候选列表。
2. **严禁后端再为 `@阿森` 生产或执行手动 LLM 任务**：
   - `jotmo-chat` 不再将 `bot_uid="asen"` 升级为 `TriggerKindManual=2`；
   - `jotmo-intelligent` `chatthought` 对 `TriggerManual=2`（`Accepted/Revised/Restored`）直接短路 ack 返回（仅保留 `OperationDeleted` 失效清理与历史 `scene=1/2/3` 读取兼容）；`atasenevent.HandleAtAsenEventMsg` 对 `at_asen_trigger` 直接短路 ack；
   - `jotmo-data`（`recordmaterial` 与 `memo.go`）彻底停止生产 `jm.atAsenEvent`。
3. **严禁误伤仍在运行的同名/共享底座能力**：
   - **自动伴随思考**（`chatasen` 自动链路 `TriggerKindAutomatic=1`、`scene=4/5`、线下交流融合 `/chat/ai/asen/context/batch-get`、关系记忆定向触发）；
   - **私聊 `@Arko`**（`bot_uid="agent"`、`reserved_chat_agent`、`chatagent`、`NativeChatAgentResults`，其复用图标已由 `chat-mention-asen` 重命名为 `chat-mention-arko`）；
   - **联系官方作者**（`/api/v1/private/create-chat-ref-asen`）、**Arko 语音通话**（`asen_call`）、**侧边栏 Arko 置顶键**（`"asen"`）；
   - **历史数据与防误路由护栏**：严禁洗数；永久保留 `ReservedAsenBotUID` 普通 Bot 路由拒绝、`NON_CLICKABLE_RESERVED_BOT_UIDS` 历史气泡防点击与旧草稿 `user_id=-1` 解码映射。

## 2. 兼容降级与群聊 AI 润色口径
- **老版本客户端 / 升级前本地旧草稿**：
  - Desktop 发送前静默剥离 `botRef === "asen"` 元数据、保留纯文本正常发送，绝不因旧草稿硬报错阻塞发消息；
  - 后端收到老端发来的 `bot_uid="asen"` 消息时正常落库并按普通自动消息流转，不报错、不误入普通 Bot、不隐式改路由成 `@Arko`。
- **群聊 AI 润色**：四端与 `jotmo-chat` 同步移除纯文本 `/@阿森.../` 润色跳过正则，并在 structured `bot_mentions` 检测中忽略 `bot_uid="asen"`（仅真实有效 `@Bot` 跳过润色）。

## 3. 核心源码锚点
- `jotmo-intelligent`: `internal/chatthought/mutation.go`, `internal/atasenevent/handler.go`
- `jotmo-chat`: `internal/chatasen/repository.go`, `internal/chat/ai_polish_mention.go`
- `jotmo-data`: `internal/recordmaterial/repository.go`, `gin/api/memo.go`
- `jotmo-frontend-ios`: `App/NativeChatMentionController.swift`, `App/NativeChatAvatarActionOwner.swift`, `App/NativeChatAgentResults.swift`, `Sources/JotmoCore/ChatBotMentionService.swift`, `Sources/JotmoCore/ChatAIPolishService.swift`
- `arkme-dsh-plugin`: `src/client/mention-candidates.ts`, `src/client/ArkmeMentionSuggestionRow.tsx`, `src/client/ArkmeConversationComposer.tsx`, `src/client/RecordThoughts.tsx`, `src/services/chat-service/message-writes.ts`
- `jotmo-frontend-android`: `core/src/main/kotlin/com/jotmo/runtime/conversations/ChatAIPolishInProgressPolicy.kt`
- `jotmo-frontend-harmony-v2`: `entry/src/main/ets/features/home/ChatPolishDelivery.ets`, `entry/src/main/ets/features/home/HomeChatPage.ets`

## 4. 踩坑与运维顺序
- PROD 集群仍有同镜像 `Deployment/jotmo-intelligent-atasenevent`（1 副本）；本轮仅短路 `HandleAtAsenEventMsg` 并保留 `task/atAsenEvent` 编译目标防 `CrashLoopBackOff`，待运维缩 0 并摘除该 Deployment 后再物理删除 `internal/atasenevent`、`task/atAsenEvent`、`group_self_whisper_auto.go` 与根目录误提交的 `atAsenEvent` 二进制。

## 5. 跨端验收检查项
- [ ] iOS / Desktop / Android / HarmonyOS 群聊、私聊、消息详情输入 `@` 均不再出现「阿森」候选；iOS 私聊仍正常展示 `@Arko` 与真实 OpenClaw Bot。
- [ ] Desktop 发给自己/主题输入 `@` 不再弹出空面板或 `@阿森`；升级前含 `@阿森` 的本地旧草稿可正常发出纯文本且不携带 `bot_uid="asen"`。
- [ ] 发送含 `@阿森` 的消息不再触发手动 LLM 任务，且自动伴随思考（`scene 4/5`）与群聊 AI 润色正常工作。
