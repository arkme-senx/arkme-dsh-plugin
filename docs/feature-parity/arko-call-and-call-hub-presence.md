# Arko 语音/视频拨打电话与通话板块在线可达态契约 v1

> 最新编辑时间：2026-12-25 09:10 (UTC-08:00)

## 1. 业务口径与范围
1. **Arko 帮我拨打电话（Cloud Arko 延迟客户端动作 `call_start.v1` / `client.call.start.v1`）**：
   - 用户对 Arko 说「给 XX 打电话 / 打语音 / 打视频」时，云端 Arko 通过 `resolve_people` + `query_chat_targets` 唯一解析私聊目标后，调用延迟工具 `start_call`（策略 schema `arkme.call_start.v1`），由客户端在本机校验后直呼。
   - 仅当客户端在 `client_capabilities` 显式上报 `"call_start.v1"` 时注册 `start_call` 工具；未上报的老端/不支持端由模型诚实说明当前版本不支持。
   - **默认语音通话（`audio`）**；仅当用户明确要求「视频通话 / 打视频」时传 `video`。
   - **端侧硬护栏（按顺序）**：① 校验 schema 与 `chat_session_uid`；② 校验本地通话占用（`hasActiveCall` → `busy_in_call`）与 AI 通话占用（`activeOwner != nil` → `ai_call_active`）；③ 重验单聊归属与隐私锁（`privacy_state == 2` / `privacy_locked == true` → `privacy_locked`）；④ 调用 `/api/v1/trtc/create-room/precheck`（不可呼 → `precheck_unavailable`）；⑤ 仅通过后才关闭 Arko 浮窗并拉起原通话入口；⑥ 回传结构化 `client_result`（`started`/`calling`/`permission_denied`/`busy_in_call`/`ai_call_active`/`privacy_locked`/`precheck_unavailable`/`already_consumed`/`cancelled`/`failed`）。
2. **通话功能板块联系人在线 / 可收通知状态（复用 `online-presence` 三档语义）**：
   - 三档一致：`online` 绿点（`#22C55E` / `#34C759`，在线）；`push_reachable` 蓝点（`#38BDF8`，可收通知 / 今日活跃）；`uncertain` 不画头像绿/蓝点（必要处仅中性提示「可能无法及时收到提醒」）。
   - 覆盖区域：iOS 通话页最近联系人、最近通话列表与通话方式确认 Sheet；桌面端通话页最近联系人（含轻量 `在线 · 可收通知` 图例）、最近通话列表、右侧详情头、发起通话联系人弹窗与通话方式弹层。

## 2. 负向红线（DO NOTs）
- **严禁在 `jotmo-camellia` 直接绕过 `runtime.visibleSendTargets()` 盲猜呼叫**：`start_call` 必须要求目标在本轮已观测且 `Kind == Direct`，严禁群聊、未知对象、Bot/Arko、多候选歧义直接拨出。
- **严禁未跑 `/api/v1/trtc/create-room/precheck` 就创建 TRTC 房间或关闭 Arko 弹窗**：避免黑名单/禁用/隐私锁目标闪退弹窗或误拉起空呼。
- **严禁崩溃恢复时重拨**：与位置共享不同，外呼无服务端幂等键；iOS 端 `AgentClientActionJournal` 恢复 `executing` 态必须直接上报 `already_consumed`，绝不静默二次拨打。
- **严禁污染历史/通话协议与持久化在线态**：不得往 `jotmo-data` / `jotmo-webrtc` 通话记录接口夹带在线字段；在线态纯内存持有（60s TTL、约 45s 前台刷新、切后台/切号/登出/`display_mode=off`/互惠隐私 `visibility=2` 即刻清零），严禁写入 SQLite 或 `FlutterCallHistoryCache`。
- **严禁泄露负向隐私与对示例数据画点**：不暴露系统通知关闭、免打扰、单聊静音状态；不对自己、Bot/Arko、桌面端 `SAMPLE_CONTACTS`/`SAMPLE_CALLS` 绘制在线圆点；不因在线态变动自动重排列表顺序。
- **严禁桌面端浏览器层直传裸 `user_id`**：桌面端必须由 Host 主进程签发账号绑定加密令牌 `presenceRef` / `peerPresenceRef`（`arkme-call-presence-v1.*`），`calls.presence.batch` 仅接受合法不透明令牌并单批 ≤100。

## 3. 跨仓契约与核心源码锚点
- **`jotmo-camellia`**（`v190` Prompt Bundle）：
  - `gin/compound/agent_capability_call.go`：`CapabilityCallStart`、`start_call` 延迟工具注册、目标屏障、策略编码、终态投影与过期处理。
  - `gin/compound/agent_prompts_agent_direct.go`：`AgentDirectPromptBundleVersion = "v190"`（严守 `TurnSystemTemplate == 10209` 与 `combinedTokens <= 41500` 静态前缀预算）。
- **`jotmo-intelligent`**：
  - `gin/compound/agent_run_event.go`：`agentRunWaitingToolContent` 处理 `client.call.start.v1` 展示「正在当前设备为你发起通话…」。
- **`jotmo-frontend-ios`**：
  - `Sources/JotmoCore/AgentCallStartAction.swift`、`App/NativeAgentCallActions.swift`：策略解析、4 态账本防重拨、本地占位/隐私锁/`precheckDetailed` 护栏与通话拉起。
  - `Sources/JotmoCore/PresenceService.swift`（`.directContacts` 作用域 + `seed`）、`Sources/JotmoCore/QuickNoteCallContactService.swift`、`App/NativeQuickNoteCallHistoryView.swift`、`App/NativeChatCallTypeSheet.swift`。
- **`arkme-dsh-plugin`**（Desktop）：
  - `src/services/outgoing-call-service.ts`（`prepareOutgoingCall` 前置 `/precheck` + `executeArkoCallStartPolicy`）、`src/client/arko-call-start-action.ts`、`src/client/{ArkmeArkoSurface,ArkmeFloatingArkoCompanion,ArkmeArkoThreadPane}.tsx`。
  - `src/services/call-history-service.ts`（`sealPresenceRef` + `callsPresenceBatch`）、`src/client/call-presence-store.ts`、`src/client/{call-detail-presentation,ArkmeCallSurface}.tsx`。
- **Android / HarmonyOS 后续对齐**：需上报 `client_capabilities: ["call_start.v1"]`，实现同等 6 步护栏与崩溃防重拨，并在通话页复用 `POST /api/v1/chats/presence/batch-get` 纯内存叶节点渲染。

## 4. 关键踩坑记录
1. `jotmo-camellia` 新增工具描述会推高静态前缀 Token，必须保持 `TurnSystemTemplate` 原值并通过压缩已有超长工具描述维持总预算 `<= 41500` 及更新 v190 SHA。
2. `jotmo-webrtc` `/api/v1/trtc/create-room` 不校验好友关系且可能自动建单聊，因此 `start_call` 必须双端强校验 `chat_session_uid` 归属已知单聊。
3. 桌面端 `useCallPresence` 存在 `source.counterpartPresence` 初值回退时，一旦 `calls.presence.batch` 返回 `displayMode=off` 或明确观测缺失（`absentAt`），必须覆盖并隐藏回退态，不能残留旧绿点。

## 5. 验收清单
- [ ] 对 Arko 说「给 XX 打电话 / 打视频」：唯一匹配直呼，重名追问确认，群聊/Bot/隐私锁/通话中/precheck 不可呼诚实拦截；崩溃恢复不重拨。
- [ ] 通话板块最近联系人、通话记录、发起通话弹窗与通话方式确认层准确呈现绿/蓝点与图例；切号、退后台、关展示开关或隐私 `visibility=2` 立即清零；示例数据与本地缓存零残留。
