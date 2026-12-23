# DSH 大文件安全暂存（突破 64 KiB）与即我快记/消息 Markdown 写入契约 v2

> 更新时间：2026-12-22

## 1. 背景与定位

1. **DSH 传图/传文件 64 KiB 限制**：`arkme_file_prepare` 基于内联 Base64 参数，硬上限为 `64 KiB`（`ARKME_TOOL_FILE_MAX_BYTES`），而底层 `FileTransfers` 默认支持单图 50 MiB、单文件/视频 500 MiB、单批 9 个。通过新增 Host 侧安全暂存工具 `arkme_file_stage` + `arkme_files_list(include_session_attachments=true)`，让 DSH 在不暴露宿主路径与不泄露缩略图字节的前提下复用 `FileTransfers` 全量能力。
2. **即我 Markdown 写入打通**：`arkme_record_create`、`arkme_text_send`、`arkme_files_send` 以及对应 Host API（`records.create`、`source.send-text`、`files.send`）与公开 SDK（`sdk.createText`、`sdk.sendText`、`sdk.sendFiles`）补齐可选 `text_format?: "plain" | "markdown"`（默认仍为 `"plain"`，严禁猜测历史纯文本格式），统一共用 `config.markdownQuickNotesEnabled` 门禁、`markdownTextSendV1` SDK 能力位协商与 `arkmeMarkdownHashTagRanges` / `arkmeRichContentPayload` 编码语义。

## 2. 安全边界与产品红线

- **两种受控暂存来源（互斥）**：
  1. `dsh_attachments`：精确绑定当前会话直接用户消息（`event.type === 'user/message' && event.data.source.kind === 'user'`）的 `(message_id, attachment_id)`，同时支持 `type: 'image'`（`ImageAttachmentRef` -> `AttachmentStore.readImage()`）与 `type: 'file'`（`FileAttachmentRef` -> `AttachmentStore.readFileStream()`），复核字节大小与文件头魔数（图片文件二次收紧至 `maxImageBytes`，SVG 全量校验安全白名单）；严禁退化为“取最新一条消息”或信任模型伪造的附件元数据。
  2. `workspace_paths`：仅允许当前 Agent 会话工作区（`agent.session.header.cwd`）内的相对文件路径，禁止 `..`/绝对路径/`~`/敏感凭据路径（`.git`/`.ssh`/`.env*`/`*.pem`/`*.key` 等）。采用内核句柄绑定边界校验：Linux 通过 `/proc/self/fd/<dirfd>/<segment>` 逐级 `O_NOFOLLOW | O_DIRECTORY` 遍历并核验 `readlink('/proc/self/fd/<fd>')`；macOS 逐级以 `O_NOFOLLOW | O_DIRECTORY` 持有全部祖先目录句柄、以 `O_NOFOLLOW | O_NONBLOCK` 打开末级文件并通过 `/usr/sbin/lsof -Fftn0` 核验 XNU 内核 vnode 路径（阻断祖先目录替换/ABA 竞态），读取完成后再次核验句柄边界；无法提供同等内核保证的平台显式拒绝 `workspace_paths`（`file-stage-workspace-unsupported`）。
- **Host 两段式确认、防 TOCTOU、并发配额与生命周期回收**：
  - `arkme_file_stage` 强制纳入 `CORE_CONFIRMATION_TOOLS` 并挂载 `withArkmeConfirmationContext`（含 `onDiscard` 回调）。
  - `prepare` 阶段在 `FileTransfers` 内按账号加锁原子预留批次数（≤16）与字节配额（≤1 GiB），将来源流式写入私有目录 `.tool-staging/<userId>/<batchId>/<snapshotId>.snap`（`0o700`/`0o600`）并计算 SHA-256；每批次挂 `unref()` TTL 定时清理，`resume()` 时执行有界启动清扫；确认框架在丢弃/覆盖/过期/析构时立即回调 `onDiscard` 释放。
  - 仅在收到后续真实直接用户消息（`source.kind === 'user'`）确认后，`execute` 对每个快照以单次打开的 `FileHandle`（`O_NOFOLLOW | O_NONBLOCK`）完成流式拷贝到隔离目标路径与 SHA-256 核验，全部就绪后在单次 `exclusive` 事务内复核账号并一次性持久化 `state.files`；任一步骤失败均按 `expectedUserId` 回滚全部新写文件并清理批次。
  - **模型侧输出零路径零缩略图**：所有媒体工具输出统一经过白名单投影 `safeToolLocalFile` / `safeFileSendTask`，剥离 `inlinePhotoPreview`（保留给内置 UI 与上传链路），全部原生 `fs` 异常统一映射为不含宿主绝对路径的 `ArkmePluginError`。
- **Markdown、群聊 Bot 提及与离线 SQLite 一致性**：
  - 全端 `arkme-text-v1` 快记与聊天消息**不渲染外链 `![](https://...)`**；通过 DSH 导入图片时必须走 `arkme_file_stage` -> `arkme_files_send`（附件模式）。
  - 群聊同时传 `bot_refs` 与 `text_format="markdown"` 时，用 `arkmeEscapeMarkdownText` 转义 Bot 展示名并将 `@Bot` 置于独立首段（以 `\n\n` 与正文分隔），保持原正文首行标题/围栏代码块/列表结构完整。
  - `ArkmeProviderCapabilities.features.markdownTextSendV1` 独立标识纯文本端点的 Markdown 支持；新版 SDK 调用 `createText`/`sendText` 传 `textFormat="markdown"` 前先校验该能力位，避免连接仅声明 `markdownQuickNotes` 的旧 Host 时静默降级为纯文本。
  - SQLite `cachedSnapshot` / `queryCached` 全量投影 `content_payload_json`，`discardPending` 复用 `contentPayloadJson(excerpt, textFormat)`，同 `recordUid` 的待发或已同步记录均禁止在 `plain`/`markdown` 间覆写并在所有入口透传 `record-intent-conflict` (409)。

## 3. Tools / SDK / UI / Host / Client 能力矩阵

| 能力面 | 覆盖实现 |
| --- | --- |
| **Tools** | `arkme_files_list`（新增 `include_session_attachments` 覆盖图片与普通文件、`toolStageSources` 能力字段、剥离 `inlinePhotoPreview`）、`arkme_file_stage`（Host 确认大图/文件暂存 + `onDiscard` 回收）、`arkme_file_prepare`（保留 64 KiB Base64 兼容）、`arkme_record_create` / `arkme_text_send` / `arkme_files_send`（新增可选 `text_format`）。 |
| **SDK** | `sdk.stageFile(Blob)`、`sdk.createText` / `sdk.sendText` / `sdk.sendFiles`（支持可选 `textFormat` 与 `markdownTextSendV1` 能力校验）、`sdk.capabilities().features.{markdownQuickNotes,markdownTextSendV1}`。 |
| **UI** | `N/A`（内置 Arkme UI 已支持 `/files/stage` 任意大小选图与 Markdown 编辑器；本次补齐 Tools/SDK 与 UI 共用同一 Host owner 的缺口，UI 缩略图保持不变）。 |
| **Host owner** | 文件暂存与隔离快照归属 `FileTransfers` + `src/dsh-file-staging.ts`；确认销毁钩子归属 `ArkmeConversationalConfirmation`；Markdown 门禁、Bot 段落编码与 SQLite 投影归属 `RecordService` / `ChatService` / `ArkmeLocalDatabase` / `ArkmeService`。 |
| **Client/Harness** | 无需改动 `arkme-dsh-client`（无新增原生桥/端口/Release Set 契约变化）。 |

## 4. 核心源码锚点

- `src/dsh-file-staging.ts`
- `src/services/file-transfers.ts`
- `src/tools/shared/conversational-confirmation.ts`
- `src/tools/business/media/files.ts`
- `src/tools/business/records/create.ts`
- `src/tools/business/conversation/send-text.ts`
- `src/services/record-service.ts` / `src/services/chat-service.ts` / `src/local-database.ts` / `src/sdk/index.ts`
