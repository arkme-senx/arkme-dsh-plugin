# 跨端功能契约与避坑索引 v4

> 最新编辑时间：2026-11-26 22:47 (UTC-08:00)

本目录沉淀桌面端（`arkme-dsh-plugin`）在产品口径拍板、已下线项、接口契约与实测踩坑方面的高信号约定，供 Android / HarmonyOS / iOS / Web 跨端对齐时先读后改。

| 功能名称 | 状态 | 最新版本 | 契约文档 | 核心源码入口 | 最近更新 |
| --- | --- | --- | --- | --- | --- |
| 桌面端表情包 P1 体验闭环（简化发现市场 + 异步制作实时进度卡） | 已完成 | v4 | [sticker-p1-ux-closure.md](./sticker-p1-ux-closure.md) | `src/sticker-pack-contract.ts`, `src/services/sticker-pack-service.ts`, `src/client/ArkmeStickerMarketModal.tsx`, `src/client/ArkmeStickerWorkshopJobCard.tsx`, `src/client/sticker-pack-store.ts` | 2026-11-26 22:47 |
