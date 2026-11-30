# 桌面端本机 Agent（DSH）统一「创作上下文」写入与详情 UI 契约 v1

> 最新编辑时间：2026-11-27 12:12 (UTC-08:00)

主跨端产品与交互规范见 `jotmo-frontend-ios/docs/feature-parity/creation-context.md`。

## 1. 产品拍板与明确禁止项（DO NOTs）
- **保留人类原话不可改写**：从 DSH 本地事件流提取人类消息时仅采纳 `event.type === 'user/message' && event.data?.source?.kind === 'user'`（排除压缩检查点/系统消息），保留原始换行与时间戳，绝不用 LLM 编造的 `prompt_summary` 覆盖人类原话。
- **禁止上架页编辑提示词文本框**：`ArkmeStickerDetailModal` 上架面板严禁出现任何可编辑 AI 提示词的 `<textarea>`；结构化 `creation_context` 一律采用「消息预览逐条勾选 + 总开关」交互（关闭总开关时消息列表降透明 `opacity: 0.45` 禁用，全取消勾选时显式传 `selected_context_message_ids: []`）。
- **严格隐私脱敏**：`sanitizeStickerPackDetailResponse` / `sanitizeCreationContextForViewer` 在非作者视角下必须剥离 `source_surface`、`conversation_id`、`message_id`、`extraction_status`、`extracted_at_ms` 与未勾选/已隐藏条目。
- **异步音乐轮询零污染**：`arkme_media_job_status` 在异步音乐完成触发 `persist-job` 时严禁传入当前轮询对话文本，由服务端读取 `MediaJob` 上冻结的 `creation_context`。

## 2. 三大创作链路与后端接口契约
- **智能提取**：`src/creation-context.ts` 提取最新 ≤ 40 轮人类发言与助手简述，调用 `POST /api/v1/creation-context/extract`（4.5s 超时自动降级为跳过纯确认词的 `fallback_single_turn`）。
- **小程序（`arkme_miniapp_publish` / `arkme_miniapp_publish_public`）**：经 `/api/v1/extensions/publish-session/create` 透传 `creation_context`（多版本发布由后端增量合并），公开上架支持 `show_creation_context` 与 `selected_context_message_ids`。
- **AI 音乐（`arkme_generate_music` / `arkme_media_job_status`）**：生成前在 `executeMedia` 冻结 `title` + `origin_context` + `creation_context`；同步或异步完成后调用 `jotmo-world` `POST /api/v1/music-works/persist-job` 落盘为真实 `MusicWork` 并返回 `[🎵 ...](arkme://music-work/...)` 卡片。
- **委托云端 Arko（`arkme_arko_ask`）**：自动打包 `delegated_creation_source`（UTF-8 JSON ≤ 48 KiB，超限裁剪最旧轮次）随 `/api/v1/qa/new-msg-v2`（及 `/v3`）透传至云端，覆盖表情包工坊等全部云端委托创作。

## 3. 核心源码锚点
- `src/creation-context.ts`
- `src/tools/miniapps/index.ts`, `src/miniapps/publisher.ts`
- `src/model-hub-tools.ts`, `src/model-hub.ts`, `src/services/model-hub-service.ts`
- `src/tools/business/arko/index.ts`, `src/services/arko-service.ts`
- `src/sticker-pack-contract.ts`, `src/services/sticker-pack-service.ts`, `src/client/ArkmeCreationProvenanceCard.tsx`, `src/client/ArkmeStickerDetailModal.tsx`
