# 泛群体团队 Phase 1：三段式左栏、统一团队空间与 0 团队样板橱窗契约 v1

> 最新编辑时间：2026-12-23 00:38 (UTC-08:00)

本契约记录 `arkme-dsh-plugin` 与 `arkme-dsh-client` 的桌面端 Phase 1 交互与隔离红线。

## 1. 核心口径与负向红线（DO NOTs）

- **全员可见一级「团队」入口**：左栏 60px 三段式重构（Zone 1: `对话/录音/日历/文档/⋯更多`；Zone 2: 全员可见 `团队` + ≥1 团队时显露 1–2 个高频团队头像；Zone 3: 个人自主钉选坞，768px 高度可滚动零溢出）。
- **0 团队只读样板橱窗**：复用真实渲染框架并标 `system=true` / `is_system_showcase=true` / `read_only=true`，不可写入/举报/计入上限；提供「一家人 / 工作团队」模板 10 秒建队。
- **团队硬隔离防串味**：`TeamSpacePanel` 按 `accountKey:teamRef` 硬隔离状态并应用局部 Scoped 主题色变量（`family` 暖色 `#D97706` vs `company` 蓝色 `#2563EB`）；独立 36px 小程序窗按 `buildMiniAppWindowKey` 隔离跨团队实例，顶栏显示 `teamLabel` + 色点标识条。
- **软推荐 vs 个人钉选**：管理员 `recommended-entries` 仅做团队空间推荐网格，成员自主决定是否钉入个人左栏 `user/shortcut-pins`。
- **Cmd+K 全能启动器 & 对话筛选**：`Cmd+K`/`Ctrl+K` 呼起快速启动器（钉选/最近含 `last_team_id`+`last_page`/团队/系统模块）；对话列表顶部 `[全部/未读/团队/个人]` 筛选胶囊仅在 ≥1 团队时展示。
- **本阶段排除**：不含 Phase 2 团队共享记忆与 Phase 3 云端存储池/AI 额度账本。

## 2. 核心源码锚点

- `src/team-phase1-contract.ts`
- `src/client/team-phase1/{team-shortcut-pins-store,TeamShowcaseView,TeamSpacePanel,TeamHubWorkspace,QuickLauncherSection}.tsx`
- `src/client/{ArkmeProductNavigation,ArkmeVirtualWorkspace,ArkmeSearchSurface,ArkmePersistentShell,TeamWorkspaceDirectory,ArkmeMiniAppWindowHeader,miniapp-window}.tsx`
