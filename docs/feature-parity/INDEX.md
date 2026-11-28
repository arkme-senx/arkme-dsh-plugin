# 跨端功能契约与避坑索引 v10

> 最新编辑时间：2026-11-27 21:22 (UTC-08:00)

本目录沉淀桌面端（`arkme-dsh-plugin`）在产品口径拍板、已下线项、接口契约与实测踩坑方面的高信号约定，供 Android / HarmonyOS / iOS / Web 跨端对齐时先读后改。

| 功能名称 | 状态 | 最新版本 | 契约文档 | 核心源码入口 | 最近更新 |
| --- | --- | --- | --- | --- | --- |
| 外部高能力 Agent 制作即我小程序 CLI/SDK 与标准 Skill（`@senguoyun/jotmo-miniapp`） | 🧪 待发版验收 | v1 | [external-agent-miniapp-open-platform.md](./external-agent-miniapp-open-platform.md) | `src/miniapps/cli.ts`, `src/miniapps/openapi-client.ts`, `src/miniapps/external-skill.ts`, `src/miniapps/validator.ts`, `src/miniapps/publisher.ts` | 2026-11-27 20:19 |
| 桌面端表情包 P1 体验闭环（简化发现市场 + 异步制作实时进度卡） | 已完成 | v4 | [sticker-p1-ux-closure.md](./sticker-p1-ux-closure.md) | `src/sticker-pack-contract.ts`, `src/services/sticker-pack-service.ts`, `src/client/ArkmeStickerMarketModal.tsx`, `src/client/ArkmeStickerWorkshopJobCard.tsx`, `src/client/sticker-pack-store.ts` | 2026-11-26 22:47 |
| 桌面端本机 Agent（DSH）统一「创作上下文」写入与详情 UI | 🧪 待发版验收 | v1 | [creation-context.md](./creation-context.md) | `src/creation-context.ts`, `src/tools/miniapps/index.ts`, `src/model-hub-tools.ts`, `src/tools/business/arko/index.ts`, `src/sticker-pack-contract.ts`, `src/client/ArkmeCreationProvenanceCard.tsx`, `src/client/ArkmeStickerDetailModal.tsx` | 2026-11-27 12:12 |
| 桌面端小程序开放通知能力、无感更新设置继承与「通知」对话聚合 | 已完成 | v4 | [miniapp-notifications.md](./miniapp-notifications.md) | `src/miniapps/arko-skill.ts`, `src/miniapps/desktop-runtime.ts`, `src/client/ArkmeMiniAppPlayerModal.tsx`, `src/tools/miniapps/index.ts`, `src/services/miniapp-notification-service.ts`, `src/client/ArkmeNotificationCenter.tsx` | 2026-11-27 21:22 |
