# 跨端契约：全局唯一实体中枢与消息详情页行内虚线（Canonical Entity Hub Phase 3.1） v1

> 最新编辑时间：2026-12-01 21:17 (UTC-08:00)

## 1. 产品拍板与明确禁止项（DO NOTs）
- **行内虚线严格校验红线**：消息详情页实体虚线下划线**必须**基于 `explore.record-entities`（`POST /api/v1/entity/record-entities`）返回的 `mentions[]`（UTF-8 `rune_start` / `rune_end` + `surface_text`）与 `text_sha256` 严格校验后渲染；**严禁**客户端按名称模糊字符串高亮。`SHA-256` 或切片不一致（如编辑文案或切换 AI 润色/原文未对齐）时静默不画虚线。
- **零变蓝文字 & 链接/提及优先**：行内实体高亮仅设置 `color: 'inherit'` 与 `1px dotted` 下划线（`textUnderlineOffset: '3px'`），严禁覆盖 URL、`@提及`、`#标签` 或内置表情；鼠标拖选复制文字时（`!selection.isCollapsed`）禁止弹出实体浮层。
- **默认仅展示 `active` 实体**：常规模式仅展示 `lifecycleState === 'active'` 的实体虚线与底部胶囊条；开发者/实验开关 `显示候选实体（浅灰点线）`（`arkme.dev.showCandidateEntityUnderlines`，入口位于「探索 / 关系」右上角更多菜单）开启后以更浅灰点线显示 `candidate` 候选实体。
- **严格 6 大主类编辑选项**：编辑/改类面板只提供规范枚举（`1 人物 / 2 组织 / 3 地点 / 6 项目 / 8 产品/品牌 / 4 宠物 / 7 作品`），禁止暴露旧 `type=9 ("未分类对象")`。
- **主机密封引用安全红线**：桌面端客户端严禁直接接触原始 `entity_id`；`ExploreService.recordEntities` 在宿主侧统一密封生成 `key` 与 `ref`，所有浮层详情读取（`explore.detail`）、改类/热词置顶（`explore.mutate { action: 'update_entity' }`）与拉黑（`explore.mutate { action: 'block' }`）均通过密封 `ref` 执行。

## 2. 关键交互口径与视觉边界
- **消息详情页实体体验**：
  1. 个人快记详情正文在校验通过的实体区间绘制精致点状虚线；
  2. 正文下方展示轻量实体胶囊条（`data-arkme-detail-entity-strip`）；
  3. 点击虚线或胶囊弹出 `RecordEntityPopover` 轻量治理卡片：规范名、分类标签、命中原文、一句话说明/概述、别名与语音易错词、一键切换语音转写热词优先，以及 **查看实体档案 ↗**（深链直达 `ExploreSurface` 关系详情）、**改类 / 编辑**、**不是实体（拉黑）**。
- **关系详情治理**：`ExploreSurface` 关系详情通过轻量 `/api/v1/entity/detail`（Phase 1 已完整返回 `gloss` / `aliases` / `asr_wrong_aliases` / `speech_boost_pinned` / `lifecycle_state` 并支持 `merged_into` 4 跳 301 重定向，且避免重复拉取 `detail-full` 重载荷）渲染治理字段，提供行内热词置顶按钮、编辑/改类表单、拉黑与删除操作。

## 3. 后端接口契约与本仓源码锚点
- Host RPC：`explore.record-entities` → `POST /api/v1/entity/record-entities`；`explore.detail` → `POST /api/v1/entity/detail`；`explore.mutate` (`update_entity` → `POST /api/v1/entity/update`，`block` → `POST /api/v1/entity/delete { block_future: true }`)。
- 核心源码锚点：`src/explore-contract.ts`、`src/services/explore-service.ts`、`src/client/entity-highlight-matcher.ts`、`src/client/ArkmeRichText.tsx`、`src/client/RecordEntityPopover.tsx`、`src/client/ArkmeNoteDetails.tsx`、`src/client/explore/ExploreSurface.tsx`。

## 4. 实测与避坑清单（Gotchas）
- **同步 SHA-256 与代理对换算**：浏览器 `crypto.subtle.digest` 为异步，首帧易闪动，故在 `entity-highlight-matcher.ts` 内置零依赖同步 UTF-8 SHA-256，并用 `Array.from(text)` 将 Go rune 索引线性换算为 JS UTF-16 偏移（确保 4 字节 Emoji 如 `🚀` 后坐标零偏差）。
- **`detail-full` 合并重定向校验**：`ExploreService.detail` 不可强校验 `raw.entity_id === ref.id`，否则已合并实体走服务端 4 跳 `merged_into` 301 重定向时会误抛 `409`。
- **录音转写实体下划线**：`createRecordingEntityUnderliner` 优先采用后端已校验的 `occurrences` codepoint 区间（`ArkmeRecordingSurface` 在聚焦 occurrence 时传入当前版本校验区间）；若对某条已传入非空 verified spans 但校验失败，绝不 fail-open 回落模糊名称匹配。
- **范围边界（Phase 3.1 vs 3.2）**：Phase 3.1 行内虚线覆盖纯文本个人快记与语音转写正文；Markdown 长文/富文本通过底部 `RecordEntityStrip` 胶囊条暴露实体交互，Markdown AST 源码偏移对齐延后至 Phase 3.2。
