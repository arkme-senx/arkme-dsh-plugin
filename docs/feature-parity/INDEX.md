# 跨端功能契约与避坑索引 v30

> 最新编辑时间：2026-12-01 18:58 (UTC-08:00)

本目录沉淀桌面端（`arkme-dsh-plugin`）在产品口径拍板、已下线项、接口契约与实测踩坑方面的高信号约定，供 Android / HarmonyOS / iOS / Web 跨端对齐时先读后改。

| 功能名称 | 状态 | 最新版本 | 契约文档 | 核心源码入口 | 最近更新 |
| --- | --- | --- | --- | --- | --- |
| 快记主题内单条快记归档（主题右键归档、已归档双栏分组与单主题只读抽屉恢复） | 本地实现，待合入 dev | v1 | [quicknote-single-record-archive.md](./quicknote-single-record-archive.md) | `src/archive-contract.ts`, `src/services/archive-service.ts`, `src/client/record-archive-store.ts`, `src/client/ArkmeArchivedRecords.tsx`, `src/client/ArkmeArchive.tsx`, `src/client/ArkmeSidebar.tsx` | 2026-12-01 18:30 |
| 外部高能力 Agent 制作即我小程序 CLI/SDK、原生体感基线与标准 Skill（`@senguoyun/jotmo-miniapp`） | 🟢 已合入 `dev` · 配套后端发版中 | v3 | [external-agent-miniapp-open-platform.md](./external-agent-miniapp-open-platform.md) | `src/miniapps/cli.ts`, `src/miniapps/openapi-client.ts`, `src/miniapps/external-skill.ts`, `src/miniapps/arko-skill.ts`, `src/miniapps/desktop-runtime.ts`, `src/miniapps/validator.ts`, `src/miniapps/publisher.ts`, `.github/workflows/publish-miniapp-cli.yml` | 2026-11-27 22:15 |
| 桌面端表情包 P1 体验闭环（简化发现市场 + 异步制作实时进度卡） | 已完成 | v4 | [sticker-p1-ux-closure.md](./sticker-p1-ux-closure.md) | `src/sticker-pack-contract.ts`, `src/services/sticker-pack-service.ts`, `src/client/ArkmeStickerMarketModal.tsx`, `src/client/ArkmeStickerWorkshopJobCard.tsx`, `src/client/sticker-pack-store.ts` | 2026-11-26 22:47 |
| 桌面端本机 Agent（DSH）统一「创作上下文」写入与详情 UI | 🧪 待发版验收 | v1 | [creation-context.md](./creation-context.md) | `src/creation-context.ts`, `src/tools/miniapps/index.ts`, `src/model-hub-tools.ts`, `src/tools/business/arko/index.ts`, `src/sticker-pack-contract.ts`, `src/client/ArkmeCreationProvenanceCard.tsx`, `src/client/ArkmeStickerDetailModal.tsx` | 2026-11-27 12:12 |
| 桌面端小程序开放通知能力与「通知」对话聚合 | 已完成 | v3 | [miniapp-notifications.md](./miniapp-notifications.md) | `src/miniapps/arko-skill.ts`, `src/miniapps/desktop-runtime.ts`, `src/client/ArkmeMiniAppPlayerModal.tsx`, `src/services/miniapp-notification-service.ts`, `src/client/ArkmeNotificationCenter.tsx` | 2026-11-27 12:20 |
| Arko 个人行为账本自动采集与小程序语义足迹（Phase 1 + Wave A） | 🔵 自动收尾剥离陈旧 0 指标对齐修复待发 v3.0.94 | v14 | [arko-activity-ledger.md](./arko-activity-ledger.md) | `src/services/activity-ledger-client.ts`, `src/miniapps/desktop-runtime.ts`, `src/miniapps/sdk-runtime.ts`, `src/miniapps/blueprints.ts`, `src/miniapps/validator.ts`, `src/client/ArkmeMiniAppPlayerModal.tsx` | 2026-12-01 18:58 |
| 平台能力演进与存量小程序兼容治理（Milestone C） | 🧪 已修复 string[] 契约与缓存覆盖待复审 | v2 | [miniapp-capability-compat.md](./miniapp-capability-compat.md) | `src/extensions/types.ts`, `src/extensions/owned-inventory.ts`, `src/miniapps/desktop-runtime.ts`, `src/miniapp-notification-contract.ts`, `src/client/ArkmeMiniAppPlayerModal.tsx`, `src/client/ArkmeMarketplace.tsx`, `src/client/ArkmeNotificationCenter.tsx` | 2026-12-01 04:52 |
| 桌面端 DSH 工具链 PATH、小程序体验与发布审核状态直出 | 待整合验收与发布 | v2 | [desktop-dsh-login-path-and-miniapp-ux.md](./desktop-dsh-login-path-and-miniapp-ux.md) | `src/login-shell-path.ts`, `src/standalone-core.ts`, `src/miniapps/desktop-runtime.ts`, `src/miniapps/publisher.ts`, `src/client/my-extension-model.ts`, `src/client/ArkmeMarketplace.tsx` | 2026-11-28 00:39 |
| 群聊 AI 润色 V2（发送优先移除阻塞、群主模型/计费、权限边界与试润色沙盒） | 🚧 开发验收中（`feat/group-ai-polish-v2`） | v1 | [group-ai-polish-v2.md](./group-ai-polish-v2.md) | `src/types.ts`, `src/services/group-ai-polish-service.ts`, `src/client/ArkmeGroupChatControls.tsx`, `src/client/ArkmeSidebar.tsx` | 2026-12-01 12:00 |
| 手机端主对话智能调度桌面端 Arko（`arkme_miniapp_pull` 拉取与桌面汇报卡） | 🟢 配套后端与 iOS 已合入 `master` 发版 | v3 | [arko-desktop-delegation.md](./arko-desktop-delegation.md) | `src/miniapps/desktop-runtime.ts`, `src/tools/miniapps/index.ts`, `src/client/ArkmeArkoWorkroomUI.tsx` | 2026-12-01 17:35 |
| 小程序全维度自动体检引擎、CLI `audit` 与桌面播放器实时体检面板（Phase 3） | ✅ 已合入 `dev` | v2 | [miniapp-auto-audit.md](./miniapp-auto-audit.md) | `src/miniapps/audit.ts`, `src/miniapps/audit-probe.ts`, `src/miniapps/cdp-browser.ts`, `src/miniapps/validator.ts`, `src/miniapps/cli.ts`, `src/tools/miniapps/index.ts`, `src/miniapps/desktop-runtime.ts`, `src/client/ArkmeMiniAppPlayerModal.tsx` | 2026-12-01 16:56 |
| 桌面端按需下载启动 DeepSeek Harness 与入口门控 | 待实机验收 | v1 | [on-demand-harness-install.md](./on-demand-harness-install.md) | `src/client/ArkmeDshEnginePanel.tsx`, `src/client/desktop-engine-store.ts`, `src/client/screenshot-ask-dsh.ts`, `src/client/ArkmePersistentShell.tsx`, `src/client/ArkmeNotificationCenter.tsx`, `src/standalone-core.ts`, `src/services/sharp-loader.ts` | 2026-12-01 18:20 |

- 小程序原生体验 Phase 2 v3（已合并，npm/Runtime 发版进行中）：[miniapp-native-ui.md](miniapp-native-ui.md)；七项 UI 桥、可选组件、旧宿主降级、六场景、Linux 隔离凭据与独立 CLI 发布边界。

- Web 与桌面共用浮层主题 v1（本地实现，未发布）：[shared-overlay-theme.md](shared-overlay-theme.md)；菜单、Tooltip、HoverCard 与 Modal，共用入口及浅深色独立文档验证。
