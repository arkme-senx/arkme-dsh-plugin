# 跨端无阻塞连续重新编辑契约（Non-Blocking Record Re-Edit） v1

> 最新编辑时间：2026-12-22 19:30 (UTC-08:00)

本契约统一桌面端（`arkme-dsh-plugin`）与原生 iOS（`jotmo-frontend-ios`）在消息/快记连续重新编辑、发送中编辑及聊天来源卡片跨入口编辑的核心口径与防回流红线，供 Android / HarmonyOS / Web 对齐。

## 1. 核心产品口径与负向红线（DO NOTs）

1. **编辑态与同步态彻底解耦**：用户对任意自己可编辑的消息/快记发起「重新编辑」（包括刚发完未 ACK、第 1 次编辑仍在保存/上传/核对、或前一次编辑已失败）时，**严禁阻断进入编辑或保存**。
2. **严禁弹出以下阻断文案或错误**：
   - 桌面端 UI 路径禁再抛「这条快记仍在保存或核对，请稍后再编辑」（仅保留 MCP Tool `commitRecordReedit` 的排他写护栏）；
   - iOS 聊天发送中消息禁再抛「消息发送中，请稍后再编辑」/「原消息正在发送中，请稍后再保存」；
   - iOS 首页/详情页编辑聊天来源记录（`source_kind == 3` / `origin_kind in [3,4]`）禁再误入 `UncategorizedMediaReeditSnapshot` 抛 `invalidSnapshot`（「快记发送快照不完整」）。
3. **二次编辑必回填最新意图**：Edit #2 打开编辑框时必须自动回填当前在飞/刚提交的 Edit #1 最新正文、标题、提及与附件，严禁回退显示旧服务端文案。
4. **旧 ACK 严禁回写覆盖新编辑**：无论网络乱序还是慢上传延迟返回，已被更新提交取代（superseded）的旧编辑回调与结果**必须静默丢弃**；向 `/api/v1/records/update` 提交的 `edit_at` 必须**单调递增**（`max(now, prevEditAt + 1)`），配合后端 `TimeOrdered: true` LWW 保证最新意图终态胜出。
5. **严禁破坏真实因果依赖**：对尚未落库（`baseVersion == 0`）的发送中消息，其后续 `record_reedit` 仍须等待原发送 ACK 拿到 `server_record_uid` 后再自动派发；对已确认记录（`baseVersion > 0`），前序已失败/阻塞（`retryable`/`blocked`）的 `record_reedit` 不得死锁后续新编辑。

## 2. 后端既定契约（零后端改动）

- `POST /api/v1/records/update`（`jotmo-record`）已下线乐观 `version` CAS 冲突，改为 `TimeOrdered: true`（按 `edit_at` 排序 + 幂等 `revision_uid`），并支持 `POST /api/v1/records/receipt/get` 查询已提交回执。

## 3. 各端实现与源码锚点

### 桌面端（`arkme-dsh-plugin`）
- **Host 取代与单调提交**：[record-reedit-submissions.ts](file:///Users/tison/arkme/.worktrees/dsh-reedit-nonblocking/src/services/record-reedit-submissions.ts)（`accept()` 支持取代 `pending/committing/uncertain`、单调 `edit_at`、`writingByItem` 仅串行 HTTP 写而不被慢上传阻塞、跳过已被取代的中间提交、旧完成不覆盖新提交）、[record-service.ts](file:///Users/tison/arkme/.worktrees/dsh-reedit-nonblocking/src/services/record-service.ts)（UI `acceptRecordReedit` 去阻塞 + `activeRecordCommits` 引用计数保留 MCP Tool 排他性）、[state-store.ts](file:///Users/tison/arkme/.worktrees/dsh-reedit-nonblocking/src/state-store.ts)（`discardRecordReeditCandidate` 仅拦截丢弃与在飞任务完全一致的草稿）。
- **Client 队列与收口**：[record-reedit-background.ts](file:///Users/tison/arkme/.worktrees/dsh-reedit-nonblocking/src/client/record-reedit-background.ts)（支持新编辑取代旧 preparing/accepted/uncertain；通过 `hostReadEpoch` + `settledItemUids` / 连续 2 次新鲜空读清除孤儿 `accepted` 项）、[record-reedit-submissions.ts](file:///Users/tison/arkme/.worktrees/dsh-reedit-nonblocking/src/client/record-reedit-submissions.ts)（`accepted()` 后 200ms 极速首轮询 + `uncertain` 有界退避 `[2s,5s,10s,20s]` 自动核对）、[record-selected-text-replace.ts](file:///Users/tison/arkme/.worktrees/dsh-reedit-nonblocking/src/client/record-selected-text-replace.ts) & `ArkmeSidebar.tsx`（允许基于在飞投影划词替换与连续重编，遇旧草稿刚退休时自动 rebase `draftRevision=0` 重试一次）。

### 原生 iOS（`jotmo-frontend-ios`）
- **回执身份与聊天二次编辑**：[CanonicalRecordEditSubmission.swift](file:///Users/tison/arkme/.worktrees/ios-reedit-nonblocking/Sources/JotmoCore/CanonicalRecordEditSubmission.swift)（`receipt()` 在与 `native_chat_detail_item.relation.chat_session_uid` 一致时保留顶层 `chat_session_uid`）、[ChatReeditSourceSnapshot.swift](file:///Users/tison/arkme/.worktrees/ios-reedit-nonblocking/Sources/JotmoCore/ChatReeditSourceSnapshot.swift)（`seeding(editable:fromPendingEdited:)` 在保留原语音隐藏与 `record_reedit_base` 的前提下回填最新待提交编辑内容）、[NativeChatInlineReeditSender.swift](file:///Users/tison/arkme/.worktrees/ios-reedit-nonblocking/App/NativeChatInlineReeditSender.swift)（校验本地 `storedChatOwnerServiceVersion` 避免陈旧气泡缓存触发 `staleOperation`；`.inFlight` 降级为持久化链式 `record_reedit`；补齐发送中气泡待发编辑投影）。
- **首页/详情聊天来源统一路由**：`HomeChatCardSourceService.swift` & `NativeHomeChatCardSourceReader.swift`（`resolveReedit` 允许 `allowNewerVersion: true`）、[NativeRecordDetailTypedReeditHost.swift](file:///Users/tison/arkme/.worktrees/ios-reedit-nonblocking/App/NativeRecordDetailTypedReeditHost.swift)（移除 `NativeRecordDetailChatReeditHost` 的 `!sender.pending.isEmpty` 静默中止；新增 `NativeHomeConfirmedChatReeditHost` 承接首页已确认聊天卡重编）、`NativeHomeFeedView.swift` & `NativeRecordDetailView.swift`（统一将 `HomeChatDetailSeed != nil` 路由至聊天重编宿主，杜绝落入普通快记路径）。
- **单调时间与失败前驱解死锁**：`FlutterCanonicalReeditStore.swift`（`accept()` 计算单调 `effectiveAcceptedAt`；`isBypassableFailedReeditPredecessor` 在 `baseVersion > 0` 时允许新编辑绕过已 `retryable`/`blocked` 的旧 `record_reedit`，并在新编辑 ACK 后自动将旧失败记录置为 `cancelled`）。

## 4. 关键踩坑记录

1. **桌面端孤儿 `accepted` 条目**：切会话期间若 Host 已确认并清理了某条 `submissionId`，切回时 `observe()` 若只按 `submissionId` 精确匹配则永远无法驱逐，导致 `recordReeditBackground.pending()` 永久返回 `true`。必须结合 `hostReadEpoch` 与已演进版本（`settledItemUids`）或连续 2 次新鲜 Host 读缺席自动驱逐，同时严防旧读（`hostReadEpoch < acceptedEpoch`）误驱逐。
2. **桌面端 `activeRecordCommits` 二次拦截**：放开 `acceptRecordReedit` 后，若旧提交卡在 `uploadRefs`，`executeRecordReeditCommand` 的 `Set` 仍会以 `record-reedit-in-progress` 误杀新提交；改为引用计数 Map + UI 通道 `{ exclusive: false }`、仅保留 MCP Tool 通道排他性。
3. **iOS `CanonicalRecordEditSubmission.receipt` 丢 `chat_session_uid`**：Edit #1 ACK 返回的 `HomeFeedRecord` 缺顶层 `chat_session_uid`，在详情页立即点 Edit #2 时触发 `ChatReeditSourceSnapshot` 校验失败（`invalidSnapshot`）。
4. **iOS 首页聊天卡 `source_kind=3` 路由缺口**：`homeComposerDock` 此前仅对 `pendingHomeChatContext != nil` 走 `NativeRecordDetailChatReeditHost`，已确认聊天卡掉入 `NativeRecordDetailTypedReeditHost` → `UncategorizedMediaReeditSnapshot` 直接报「快记发送快照不完整」。

## 5. 必过验收项

- [ ] 桌面端：发消息 → 连续 2~3 次无停顿重编（含上传中取代、`uncertain` 自动核对、切会话不残留孤儿）→ 最终内容收敛为最后一次编辑且零阻塞提示。
- [ ] 桌面端：单测（含 `record-reedit-*`、`record-selected-text-replace`、`service-architecture`）与 `tsc --noEmit` 全绿；MCP Tool `commitRecordReedit` 排他保护未回退。
- [ ] iOS：私聊发送消息 → 立即编辑 #1 → 立即连续编辑 #2（编辑框自动回填 #1 内容，不报「快记发送快照不完整」/「请稍后再编辑」）。
- [ ] iOS：首页与详情页对聊天来源卡片点击「重新编辑」正常打开聊天编辑器并保存收敛，0 `invalidSnapshot`、0 `即我 xxx ms` 卡顿。
