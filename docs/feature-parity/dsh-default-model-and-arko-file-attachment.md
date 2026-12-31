# 电脑端默认托管模型自愈与 Arko 云端文件附件契约 v2

> 最新编辑时间：2026-12-31 23:54 (UTC+08:00)

本契约记录桌面端插件（`arkme-senx/arkme-dsh-plugin`）在默认模型无 Key 自愈（#TWUW-1）与电脑端 Arko 云端模式文件附件 Phase 1（#TWUW-3）上的产品红线、接口契约与避坑要点。

## 1. 产品拍板与明确禁止项（DO NOTs）

1. **禁止覆盖用户已配置的模型提供方**：`registerAccountModelDefault` 仅在当前选中为内置 `deepseek-official` 或 `deepseek-account` 且 `ctx.llm.listModels(provider)` 返回空列表或抛出 `UNKNOWN_PROVIDER`（即未配置 API Key）时，且用户未配置 Model Hub / BYOK 时，自动切换至 `arkme-managed`（优先 `deepseek-v4-flash`）。凡用户已配置有效 Key、选择第三方/BYOK/Model Hub 提供方，严禁强行改写。
2. **禁止在电脑执行态（`isDesktopDestination`）放开 `+` 文件入口**：Phase 1 仅开放云端 Arko（`!isDesktopDestination`）的 `添加文件` 与拖放/粘贴入口；本机/远程电脑直连模式暂继续隐藏 `+` 按钮，待 Phase 2 统一工作区文件映射后开放。
3. **禁止图片与文件混发**：单条云端 Arko 消息严格保持「最多 9 张图片」或「1 个文件（≤100 MiB）」互斥；拖放/粘贴同时含图片与文件时优先图片并提示文件另发一条；切换类型时必须调用 `arkmeComposerDraftStore.removeAttachment` 释放旧 `blob:` URL 与取消在途准备任务。
4. **禁止对非图片文件执行视觉模型校验**：发送非图片文件（PDF/TXT/Word/Excel/PPT/CSV/JSON/ZIP/音视频）时，不触发 `arkoImageInputError`（不要求当前模型支持 `imageInput`）。
5. **禁止改写 `/api/v1/qa/message-list` 的 `client_capabilities` 契约**：历史拉取维持 `['dsh.arko.images.v1']`，后端已直接返回 `input_attachment`；仅在发送含文件的 `/api/v1/qa/new-msg-v3` 时按既有协议附带 `dsh.arko.input-attachment.v1`。

## 2. 关键交互与错误翻译口径

- **DSH 远程缺 Key 错误翻译**（`src/dsh-remote/presentation.ts`）：`turn_error` 命中 `no api key for provider`（或同时含 `no api key` 与 `deepseek`）时，输出中文引导摘要（`当前模型缺少 API Key，请在模型选择器切换为「Arkme 托管」或在即我设置中配置 API Key`），同时在 `details` 保留原始错误原文供排障。
- **云端 Arko `+` 菜单与拖放/粘贴**：云端模式下 `+` 菜单提供 `添加图片` 与 `添加文件` 两项；支持空扩展 MIME（如部分系统 `File.type === ''`）按扩展名回推并重新封装 `File.type` 后暂存；历史消息中的 `raw.input_attachment`（`type === 'file'`）映射为 `kind: 'file'` 的 `contentBlocks`，由 `ArkoMessageFileCard` 渲染为可点击预览的文件卡片（不可用时显示「文件暂不可用」）。

## 3. 契约复用与核心源码锚点

- **复用既有 Host / SDK / Tools 契约（零新增 Host 路由）**：
  - `src/arko-turn-contract.ts`（`ARKO_INPUT_FILE_MAX_BYTES = 100 MiB`、`ARKO_INPUT_FILE_ALLOWED_MIME_TYPES`、`ArkmeArkoPendingTurn.inputFile`）
  - `src/host-routes/records-calendar-arrangements.ts`（`arko.ask` `inputFileRef`）
  - `src/services/arko-service/turn-execution.ts`（`input_attachment: { type: 'file', file_asset_uid }`）
  - `src/sdk/domains/arko-ai.ts`（`arko.ask` `inputFile`）
- **本次核心实现文件**：
  - `src/account-model-adapter.ts`
  - `src/dsh-remote/presentation.ts`
  - `src/client/attachment-preparation.ts`
  - `src/client/ArkoImageAttachments.tsx`
  - `src/client/arko/arko-surface-helpers.ts`
  - `src/client/ArkmeArkoSurface.tsx`
  - `src/services/arko-service/conversations-and-history.ts`

## 4. 实测与评审避坑清单（Gotchas）

1. **插件启动注册顺序**：`src/index.ts` 中 `registerAccountModelDefault` 早于 `registerManagedAiProvider` 注册，必须订阅 `llm/adapters-updated` 事件，确保 `arkme-managed` 就绪后立即触发自愈切换。
2. **DSH `turn/end` 载荷形态**：终端错误位于 `turn/end.data.reason` 内（`reason.error.message`、字符串 `reason.error` 或 `reason.message`），不存在独立 `turn/error` 事件。
3. **草稿互斥替换防泄漏**：切图/切文件时切勿直接用 `updateAttachments(() => [])` 覆盖，必须经 `removeAttachment` 触发 `releaseArkmeComposerAttachment` 释放预览与取消上传准备。
4. **待发送回滚与放弃对称**：含 `inputFile` 的待发轮次与 `images` 一致，发送受理成功时由 `submitTurn` 按 `isImageTurnDraft` 清空草稿，放弃时不误恢复无附件纯文本。

## 5. 跨端验收检查项

- [ ] 未配置 DeepSeek API Key 的电脑端登录即我账号后，默认模型自动落至 `arkme-managed/deepseek-v4-flash`，不再报 `no API key for provider`。
- [ ] 已手动配置外部 Key / Model Hub 的电脑端保持原有选中模型不被覆盖。
- [ ] 电脑端云端 Arko 点击 `+ → 添加文件` 选择 PDF/TXT/Word/Excel 等文件后显示附件条，可无文案直发且刷新历史后仍渲染文件卡片。
- [ ] 切换至本机/远程电脑直连模式时 `+` 按钮保持隐藏，拖放/粘贴不触发云端文件暂存。
