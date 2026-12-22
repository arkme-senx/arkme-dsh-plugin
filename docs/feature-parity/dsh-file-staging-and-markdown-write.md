# DSH 大文件安全暂存（突破 64 KiB）与即我快记/消息 Markdown 写入契约 v1

> 更新时间：2026-12-22

## 1. 背景与定位

1. **DSH 传图 64 KiB 限制**：`arkme_file_prepare` 基于内联 Base64 参数，硬上限为 `64 KiB`（`ARKME_TOOL_FILE_MAX_BYTES`），而底层 `FileTransfers` 实际支持单图 50 MiB、单文件 100 MiB、单批 9 个。通过新增 Host 侧安全暂存工具 `arkme_file_stage` + `arkme_files_list(include_session_attachments=true)`，让 DSH 在不暴露宿主路径与不绕过人工确认的前提下复用 `FileTransfers.stage()` 全量能力。
2. **即我 Markdown 写入打通**：`arkme_record_create`、`arkme_text_send`、`arkme_files_send` 以及对应 Host API（`records.create`、`source.send-text`、`files.send`）与公开 SDK（`sdk.createText`、`sdk.sendText`、`sdk.sendFiles`）补齐可选 `text_format?: "plain" | "markdown"`（默认仍为 `"plain"`，严禁猜测历史纯文本格式），统一共用 `config.markdownQuickNotesEnabled` 门禁与 `arkmeMarkdownHashTagRanges` / `arkmeRichContentPayload` 编码语义。

## 2. 安全边界与产品红线

- **两种受控暂存来源（互斥）**：
  1. `dsh_attachments`：精确绑定当前会话直接用户消息（`event.type === 'user/message' && event.data.source.kind === 'user'`）的 `(message_id, attachment_id)`，通过 `@deepseek-ai/dsh-attachment` `AttachmentStore.readImage()` 读取并复核字节与文件头魔数；严禁退化为“取最新一条消息”或信任模型伪造的附件元数据。
  2. `workspace_paths`：仅允许当前 Agent 会话工作区（`agent.session.header.cwd`）内的相对文件路径，逐级 `lstat` 拒绝任何 symlink、使用 `O_NOFOLLOW` 防打开竞争、拒绝 `..`/绝对路径/`~`/敏感凭据路径（`.git`/`.ssh`/`.env*`/`*.pem`/`*.key` 等）、校验真实文件头魔数与安全 SVG。
- **Host 两段式确认与防 TOCTOU**：
  - `arkme_file_stage` 强制纳入 `CORE_CONFIRMATION_TOOLS` 并挂载 `withArkmeConfirmationContext`。
  - `prepare` 阶段锁定当前账号 `expectedUserId`，将来源流式写入 `FileTransfers` 私有目录 `.tool-staging/<userId>/<batchId>/<snapshotId>.snap`（`0o700`/`0o600`）并计算 SHA-256；`preparedContext` 与模型输出均不包含宿主绝对路径。
  - 仅在收到后续真实直接用户消息（`source.kind === 'user'`）确认后，`execute` 一次性消费隔离快照（复核账号、TTL、size、SHA-256），原子 `moveSource` 移入 `FileTransfers` 正式本地附件库；`finally` 立即清理临时快照目录，异常自动回滚已入库项，切号/超时/析构自动清理。
- **Markdown 与图片边界**：
  - 全端 `arkme-text-v1` 快记与聊天消息**不渲染外链 `![](https://...)`**；通过 DSH 导入图片时必须走 `arkme_file_stage` -> `arkme_files_send`（附件模式），外链 Markdown 图片语法保持可见源码。
  - 离线 `ArkmePendingWrite` 持久化保存并恢复 `textFormat`，同 `recordUid` 不允许在 `plain` 与 `markdown` 之间改写（返回 `record-intent-conflict`）。

## 3. Tools / SDK / UI / Host / Client 能力矩阵

| 能力面 | 覆盖实现 |
| --- | --- |
| **Tools** | `arkme_files_list`（新增 `include_session_attachments` 与 `toolStageSources` 能力字段）、`arkme_file_stage`（新增 Host 确认大图/文件暂存）、`arkme_file_prepare`（保留 64 KiB Base64 兼容）、`arkme_record_create` / `arkme_text_send` / `arkme_files_send`（新增可选 `text_format`）。 |
| **SDK** | `sdk.stageFile(Blob)`（已有流式任意大小暂存）、`sdk.createText` / `sdk.sendText` / `sdk.sendFiles`（支持可选 `textFormat`）、`sdk.capabilities().features.markdownQuickNotes`（能力发现）。 |
| **UI** | `N/A`（内置 Arkme UI 已支持 `/files/stage` 任意大小选图与 Markdown 编辑器；本次仅补齐 Tools/SDK 与 UI 共用同一 Host owner 的缺口）。 |
| **Host owner** | 文件暂存与隔离快照归属 `FileTransfers` + `src/dsh-file-staging.ts`；Markdown 门禁与编码归属 `RecordService` / `ChatService` / `ArkmeService`。 |
| **Client/Harness** | 无需改动 `arkme-dsh-client`（无新增原生桥/端口/Release Set 契约变化）。 |

## 4. 核心源码锚点

- `src/dsh-file-staging.ts`
- `src/services/file-transfers.ts`
- `src/tools/business/media/files.ts`
- `src/tools/business/records/create.ts`
- `src/tools/business/conversation/send-text.ts`
- `src/services/record-service.ts` / `src/services/chat-service.ts`
