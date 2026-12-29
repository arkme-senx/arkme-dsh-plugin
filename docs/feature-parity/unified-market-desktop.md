# 桌面端 Arko 统一市集与老 DSH 插件强隔离契约 v6

> 最新编辑时间：2026-12-29 05:00 (UTC-08:00)

本契约记录桌面端（`arkme-dsh-plugin`）与 iOS 端对齐的「统一市集（已上架 | 我的作品）」产品口径、负向红线、老版 DSH 插件隔离边界与实测踩坑清单，供 Web / Android / HarmonyOS / 后续桌面端迭代先读后改。

## 1. 产品拍板与负向红线（DO NOTs）

1. **老版 DSH 桌面插件强隔离（暂不砍掉，但严禁混流）**：
   - `ArkmeUnifiedMarketPage` 主界面仅承接 Arko 4 类作品（主题 / 表情包 / 小程序 / 音乐）；老版 DSH 插件（`dsh-bundle-tgz` / `dsh-native-package-tgz`）必须隔离在右上角独立次要按钮 **`桌面插件`** 后的独立子视图（`<ArkmeMarketplace legacyDshIsolated />`），顶部带 `← 返回市集` 返回栏，且内部列表过滤掉 `arkme-miniapp`。
   - **禁止**把老版 DSH 插件混入统一市集 `已上架 / 我的作品` 5 分类流，以便后续若决定砍掉老版 DSH 插件时可一键移除入口。
2. **禁止在已上架小程序卡片上堆大号「打开」按钮或保留 AI 分类下拉**：
   - 公开小程序卡片整卡点击即直接打开桌面体验（`miniapps.desktop.open` → `ArkmeMiniAppPlayerModal`），右侧仅保留轻量 `···`（查看详情与改一改 / 复制分享链接）与 `>` 引导箭头。
   - `已上架 → 小程序` 仅保留搜索框与排序切换（默认 `最近上架` / `published_at`），**禁止**显示 AI 分类下拉框与 `桌面端 / 移动端小程序` 范围切换。
3. **禁止类型标签独占标题上方一整行**：
   - `已上架 → 全部` 与 `我的作品 → 全部` 中，类型徽标与 `刚刚上架` 徽标必须紧贴标题行最右上角对齐；所有已上架卡片作者名前统一显示 `16px` 圆形作者头像（团队发布复用 `ArkmeTeamAvatar` + `WorldTeamBadge`）。
4. **禁止把纯数字 `user_id` 暴露为音乐作者名**：
   - `resolveMusicWorkDisplayAuthor` 必须拦截匹配 `author.user_id` 或纯数字/遗留 `用户\d{5,}` 占位名，降级为 `即我创作者`。
5. **禁止外观设置继续内嵌老 `theme-market-panel` 标签页**：
   - `ArkmeAppearanceSettings` 已移除内嵌老主题市场标签页，改为顶部 **`前往统一市集 · 主题 →`** 按钮直达 `市集 → 已上架 → 主题`。
6. **禁止在市集入口用 Harness 引擎下载页整页堵死**：
   - `ArkmeSidebar` 进入 `ui.mode === 'extensions'` 时必须直达 `<ArkmeUnifiedMarketPage>`，`ArkmePersistentShell` 不因进入市集唤起本地 DSH 引擎。
   - `standalone-core` 通过 `ArkmeCloudMarketClient` + 懒加载 `ArkmeDesktopMiniAppRuntime` 独立承载 4 类作品浏览/试听/云端管理/桌面云端小程序直开；仅在点击右上角隔离后的 **`桌面插件`**（旧版 DSH）时才于子视图内按需展示 `<ArkmeDshEnginePanel>`（顶部带 `← 返回市集`），在 `我的作品 → 小程序` 仅给非阻塞提示条引导本地未发布草稿扫描。

## 2. 关键交互口径与四类上架自动回流

- **顶层结构**：`已上架 | 我的作品` 双板块 × `[ 全部 | 主题 | 表情包 | 小程序 | 音乐 ]` 5 分类；右上角提供 `✨ 创作` 四类菜单与独立 `桌面插件`（带可更新角标）。
- **四类首次私有 → 公开上架自动跳转**：
  - 主题（`ArkmeThemeShareDialog` `res.created && res.state === 'published'`）、表情包（`ArkmeStickerDetailModal` 首次非公开 → `visibility === 'public'` 且过审，**审核中 `pending_review` 绝不跳转**）、小程序（`ArkmeExtensionPublishDialog` 首次公开上架）、音乐（`music-works.publish` 过审）均自动关闭弹窗并跳转至 `市集 → 已上架 → 全部`（按最近上架排序），置顶展示并带 `刚刚上架` 高亮横幅与绿框。
- **分散入口收敛**：
  - 聊天表情选择器 `[+]`（`ArkmeSidebar` → `ArkmeEmojiPicker.onOpenStickerMarket`）直达 `市集 → 已上架 → 表情包`；已添加表情包排序管理收口在该页顶部紧凑横条。
  - 通知中心小程序能力升级深链直达 `市集 → 我的作品 → 小程序`（`upgradeOnly`）；老版 DSH 插件隔离故障恢复条（`ArkmeExtensionRecoveryNotice`）直达 `桌面插件 → 已安装`。
- **音乐轻播放栏**：`ArkmeUnifiedMarketMusicBar` 固定在市集底部，仅在 `work_id` 变化时重载音频，暂停/继续不重头播放，无 `audio_url` 时按需调用 `music-works.detail` 补齐。
- **小游戏区分与聊天「一起玩」入口（v4 新增）**：
  - `已上架 → 全部` 首屏展示「小游戏专区」横滑卡片（按 `miniAppKind='game'` + `sort='opens'` 独立拉取，`全部小游戏 ›` 一键切至 `小程序 → 小游戏`）；
  - `小程序`（`已上架` 与 `我的作品`）增加二级品类胶囊 `全部 | 实用工具 | 小游戏`，卡片区分紫色 `小游戏` 徽标与玩法人数标签（`单人小游戏` / `2人对战 · 可观战` / `3-6人同局`）；`+ 创作` 菜单拆分出独立 `创作小游戏`；
  - `ArkmeConversationMiniAppStrip` 在私聊（`direct`）与群聊（`group`）增加 `一起玩` 弹窗入口（`team_channel` 不展示），懒加载 `chat_kind` + `sort='chat_fit'` 联机游戏列表，私聊严禁展示「可观战」文案。
- **全量小程序在用人数与「正在使用的人」名单弹窗（v5 新增）**：
  - 统一市集公开小程序卡片、我的作品卡片与扩展详情指标均优先读取 `active_installer_count`（回退旧字段 `install_user_count`），并渲染 `top_installers` 叠放小头像 + 可点击 `N 人在用 ›` 胶囊（不触发整卡打开小程序）；
  - 点击胶囊弹出 `ArkmeMiniAppPeopleModal`，通过 `miniapps.installers.list`（`POST /api/v1/miniapps/installers/list`）分页展示真实在用成员头像、昵称、`@即我号` 与开始使用日期（全量 `community`/`official`/`system` 小程序统一标准）。
- **市集外部 AI Agent 快捷开发引导与团队内部发布闭环（v6 新增）**：
  - 顶栏 `✨ 创作` 菜单新增 `用外部 Agent 开发小程序`，`我的作品 → 小程序` 顶部与空态新增外部 Agent 引导条（`已上架` 消费流纯净无开发广告），统一受 `isExternalAgentMiniAppGuideEnabled` 与 `MiniAppCompliancePolicy` 门控；点击打开 `ArkmeExternalAgentMiniAppModal`（双 Tab：本机外部 Agent 一键复制 Skill 安装命令、零 PII 提示词与内嵌 `<ArkmeExternalAi>` MCP 配置 | 找 Arko 制作）；
  - `ArkmeExtensionPublishDialog` 对云端私有小程序区分 `仅本团队内部可见`（`miniapps.team.publish` → `/api/v1/miniapps/visibility/publish-team`，确认钮显式展示所选团队名，附带 `iconFile` 上传，团队列表加载失败支持重试且零降级）与 `公开上架到市集`，并对 `visibility === 'team'` 强制团队锁定（不受 `publish.allowed` 影响）；
  - `MyMiniAppCard` 支持 `团队内部` 徽标且与 `health.canExperience` 解耦保留 `下架` 入口；小程序下架统一走 `miniapps.visibility.unpublish`（`/api/v1/miniapps/visibility/unpublish`，修正旧 `extensions.metadata.update` 漂移）；Host 路由 `miniapps.team.publish` / `miniapps.visibility.unpublish` 均入 `EXPLICIT_ORIGIN_REQUIRED_OPERATIONS` 并剥离响应中原始数字 `team_id`（仅返不透明 `team_ref`）。

## 3. 接口契约与源码锚点（零后端改动，复用线上 PROD 接口）

| 模块 | 复用的后端/RPC 接口 | 核心源码入口 |
| --- | --- | --- |
| AI 音乐服务 | `music-works.{public.list, mine.list, detail, publish, unpublish}` → `jotmo-world` `/api/public/v1/music-works/list` 等 | `src/music-work-contract.ts`, `src/services/music-work-service.ts`, `src/host-api.ts` |
| 统一模型与安全归并 | 本地主题库 v2（账号隔离 + 墓碑 + 规范签名去重）、四路时间水位安全归并 | `src/client/unified-market-model.ts` |
| 统一市集主页面与卡片 | `appearance.theme.market.*`、`sticker-packs.*`、`extensions.{catalog.list(sort=published_at), mine.list, mine.publish, metadata.update}` | `src/client/ArkmeUnifiedMarketPage.tsx`, `src/client/ArkmeUnifiedMarketCards.tsx`, `src/client/ArkmeUnifiedMarketMusicBar.tsx` |
| 老 DSH 强隔离与入口收敛 | `legacyDshIsolated` / `detailOnly` | `src/client/ArkmeMarketplace.tsx`, `src/client/ArkmeAppearanceSettings.tsx`, `src/client/ArkmeThemePreviewCard.tsx`, `src/client/ArkmeStickerDetailModal.tsx`, `src/client/ArkmeSidebar.tsx`, `src/client/ArkmeExtensionRecoveryNotice.tsx` |

## 4. 实测与交叉评审踩坑清单（Gotchas）

1. **`已上架 → 全部` 必须独立维护未筛选快照**：切到 `已上架 → 小程序` 输入搜索词或改排序（如 `评分最高`）时，绝不能污染 `全部` 流的新上架快照。
2. **多高卡片混排防拉伸留白**：`mixedGrid` 必须设置 `alignItems: 'start'`，否则与主题卡同排的小程序/音乐卡会被 CSS Grid 拉伸出大块空白；表情包四宫格缩略图容器需显式 `overflow: 'hidden'` + `boxSizing: 'border-box'` + `objectFit: 'contain'`，防止 SVG/高分图溢出裁切。
3. **写接口 Origin 门禁**：`music-works.publish` / `music-works.unpublish` 必须纳入 `src/host-api.ts` 的 `origin-required` 白名单，防止跨站触发上架/下架。
4. **下架主题先留本地副本**：调用 `appearance.theme.market.unpublish` 前须先 `upsertLocalThemeSnapshot(..., source: 'unlisted')`，避免用户下架后在 `我的作品 → 主题` 中丢失该主题。
5. **不碰既有老 DSH 测试不变量**：`DEFAULT_MARKETPLACE_SORT` 保持 `'rating'` 供老 DSH 视图使用，统一市集小程序页独立默认 `'published_at'`；`ArkmeMarketplace` 默认行为保持兼容，仅在 `legacyDshIsolated` 下过滤 MiniApp 并隐藏多余范围切换。
6. **「刚刚上架」高亮目标必须随普通导航与切 Tab 清除**：外部 `initialMarketplaceIntent` 新 revision 生效时须无条件 `setHighlightTarget(resolved.highlight)`（不能只在 `resolved.highlight` 存在时赋值），切去 `我的作品` 或不匹配分类时也应清空，避免残留置顶绿框。
7. **音乐试听条 `detail` 补链失败须支持同曲重播重试**：`loadedWorkIdRef` 仅在成功设置 `audio.src` 后置位，与进行中的 `loadingWorkIdRef` 区分；失败后用户再次点播放需递增重试序号触发重新拉取 `music-works.detail`，防止同一曲目播放键卡死。
8. **外层 `<section>` 保留 `aria-label="Arkme 市集"` 与 `standalone-core` 签名公钥对齐**：`ArkmeUnifiedMarketPage` 外层 `<section>` 需保持 `aria-label={tr('Arkme 市集')}` 兼容导航测试；`standalone-core` 内置 `ArkmeDesktopMiniAppRuntime` 必须复用共享的 `ARKME_PRODUCTION_TRUSTED_SIGNING_KEYS` 并在 DSH 后续启动时按 `hasLocalMiniAppSession(sessionId)` 锁定已开会话防裂脑。

## 5. 跨端验收检查项

- [ ] 打开侧边栏 `市集` 默认进入 `已上架 → 全部`，4 类作品混排无老 DSH 插件，卡片无多余拉伸留白。
- [ ] 四类卡片标题行最右上角显示分类/刚刚上架徽标，作者名前带 `16px` 圆形头像。
- [ ] `已上架 → 小程序` 无 AI 分类下拉与范围切换，点击小程序卡片直接打开体验，点 `···` 可进详情/复制链接。
- [ ] `已上架 → 音乐` 可播放并在底部常驻轻播放栏，暂停续播不重头。
- [ ] 主题 / 表情包 / 小程序 / 音乐首次公开上架后均自动跳回 `已上架 → 全部` 并置顶高亮 `刚刚上架`。
- [ ] 点击右上角 `桌面插件`（带更新数角标）进入独立老 DSH 视图且仅显示老插件，点击 `← 返回市集` 顺畅切回。
- [ ] `✨ 创作` 含 `用外部 Agent 开发小程序`、`我的作品 → 小程序` 含外部 Agent 引导条，弹窗提供 Skill 安装命令、零 PII 提示词与内嵌 `<ArkmeExternalAi>` MCP 入口；私有小程序发布弹窗支持选择「仅本团队内部可见」或「公开上架到市集」，发布/下架闭环不泄漏原始数字 `team_id`。
