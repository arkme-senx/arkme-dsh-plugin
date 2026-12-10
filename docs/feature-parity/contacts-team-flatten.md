# 跨端功能契约：联系人列表团队层级扁平化（默认展开 + 0/1/N 自适应 + 一键创建/加入/直达详情） v1

> 最新编辑时间：2026-12-10 08:22 (UTC-08:00)
> 状态：`🟠 183/183 单测 + 3 轮跨模型评审 CLEAN APPROVE + 真实浏览器 0/1/7 团队浅色实测验收通过，待合入发布` ｜ 分支：`feat/c20261210-contacts-team-flatten` ｜ 配套后端：零后端改动

## 1. 核心产品拍板 & 明确禁止项（DO NOTs）

- **[MUST] 「团队」分区默认展开，进入联系人即见即操作**：
  - `contact-directory-state.ts`（`isSectionExpandedByDefault`）与 `contacts-tab-store.ts`（`defaultExpandedSections`）默认将 `teams` 与 `contacts` 置为 `true`（纯内存态，不写本地持久化），用户进入联系人 Tab 无需先点开折叠栏即可直接查看团队与操作按钮。
  - **1 次点击直达团队详情**：点击列表内任意团队项直接加载右侧 `TeamDetailPane`；**禁止**自动默认选中首个团队（保持联系人 Tab 打开时右侧欢迎空态，避免无故发起团队成员与链接快照请求）。
- **[MUST] 0 / 1–5 / >5 团队自适应展示**：
  - **0 团队**：在已展开的「团队」分区内直接渲染轻引导卡（`暂无团队，可立即创建或加入`），内含高对比度主按钮「创建团队」与次按钮「加入团队」，1 次点击直达弹窗。
  - **1–5 团队**：直接平铺全部团队行，紧跟行内轻量双操作按钮「+ 创建团队」「加入团队」（1 次点击直达对应弹窗）。
  - **>5 团队**（`TEAM_INLINE_PREVIEW_LIMIT = 5`）：默认仅显示前 5 个团队 + 底部「展开全部 N 个团队」切换按钮（展开后切为「收起部分团队」），避免过多团队挤出下方好友通讯录；若收起态存在被隐藏的 `selectedTeamRef` 或展开时仍有分页 `hasMore`，须正确同步展开/续拉状态并在 `visibleSelectedTeamRef` 切换时清理收起记忆。
- **[MUST] 保留分组头 `+`（`团队操作`）菜单**：
  - 既有分组头 `+` 按钮（`aria-label="团队操作"`）及其中「创建团队 / 加入团队 / 通过链接发消息」三项菜单完整保留，确保既有 E2E 选择器与「通过链接发消息」入口零回归。
  - 行内快捷按钮与分组头 `+` 菜单共享同一受控 `TeamDirectoryActionMode` 状态（`TeamDirectoryActions` 既支持受控 `mode/onModeChange`，亦保持独立非受控模式兼容现有组件单测）。
- **[DO NOT]** 禁止在搜索态（`query !== ''`）由创建/加入成功回调意外覆写 `search.expanded` 或丢弃当前筛选条件；隐藏态触发的团队变更刷新（`pendingTeamsRefreshRef`）与 `contactsAddedRevision` 重叠时必须合并刷新 `['contacts', 'teams']`，严禁丢弃任一分区刷新。

## 2. 关键交互口径与边界条件

- **缓存失效与自动展开**：创建或加入团队成功后，触发 `onTeamsChanged` 调用 `arkmeContactsTab.invalidateDirectoryCache()` 并执行 `ensureTeamsExpanded()`（仅在非搜索态保证 `teams` 分区展开），随后重新加载 `teams` 分区，新团队即时出现在列表顶部且支持一键进入详情。
- **分页懒加载与截断协同**：当团队超过 5 个且处于前 5 条截断态时，通过 `CollapsibleDirectorySection` 的 `suppressLoadMoreSentinel` 屏蔽折叠态尾部无限滚动哨兵，避免后台无意义预拉分页；点击「展开全部 N 个团队」后，如存在 `hasMore` 立即触发 `append` 续拉。
- **双语文案对齐**：新增 4 条文案已在 `team-messaging-i18n.ts` 补齐英文翻译：
  - `暂无团队，可立即创建或加入` → `No teams yet. Create or join one to get started.`
  - `展开全部 {v0} 个团队` → `Show all {v0} teams`
  - `收起部分团队` → `Show fewer teams`
  - `通过链接发消息`（沿用既有翻译）

## 3. 核心源码锚点（均含首行 `PARITY_SPEC:`）

- `src/client/redesign/contacts/contact-directory-state.ts`（`teams` 默认展开状态）
- `src/client/redesign/contacts/contacts-tab-store.ts`（Tab 内存态 `defaultExpandedSections.teams = true`）
- `src/client/redesign/contacts/ContactDirectorySurface.tsx`（0/1–5/>5 团队自适应渲染、`TEAM_INLINE_PREVIEW_LIMIT = 5`、展开/收起状态重置、缓存失效与跨隐藏态 `contacts+teams` 合并刷新）
- `src/client/redesign/contacts/TeamDirectoryActions.tsx`（`TeamDirectoryQuickActions` `empty`/`inline` 变体 + `TeamDirectoryActions` 受控/非受控双模式兼容）
- `src/client/redesign/contacts/CollapsibleDirectorySection.tsx`（`emptyContent` 空态插槽 + `suppressLoadMoreSentinel`）
- `src/client/ArkmePersistentShell.tsx`（注入 `onTeamsChanged` 失效联系人目录缓存）
- `src/client/team-messaging-i18n.ts` & `src/client/team-messaging.css`（英文翻译与行内空态卡/快捷按钮/展开按钮样式）

## 4. 实测与交叉评审已踩坑清单（Gotchas）

1. **受控/非受控弹窗冲突**：若 `TeamDirectoryActions` 强转全受控会破坏独立渲染单测；采用 `isControlled = controlledMode !== undefined` 双模支持并在点击行内按钮时同步关闭 header `+` 下拉菜单。
2. **收起态切换选中团队卡死**：用户在 >5 团队时手动点「收起部分团队」记录了 `collapsedForTeamRef`，若随后切换选中其他团队，必须经 `useEffect` 在 `visibleSelectedTeamRef` 变更时清空 `collapsedForTeamRef`，避免新选中深层团队被旧标记错误隐藏。
3. **搜索态与隐藏态并发刷新丢失**：切离联系人 Tab 期间若既有团队事件（`pendingTeamsRefreshRef`）又有新加联系人（`contactsAddedRevision`），回归可见态时须合并为 `['contacts', 'teams']` 单次批量刷新，不得互相覆盖。

## 5. 跨端最小验收清单

- [x] **0 团队**：进入联系人默认展开 `团队 0`，展示引导卡与「+ 创建团队」「加入团队」按钮，单击直接拉起弹窗并可正常取消（真实浏览器实测通过，0 控制台错误）；
- [x] **1 团队**：进入联系人默认展开 `团队 1`，直接展示团队行 + 行内「+ 创建团队」「加入团队」按钮，1 次点击直达右侧团队详情与成员列表，不自动抢占初始右栏（真实浏览器实测通过）；
- [x] **>5 团队（7 团队）**：默认截断展示前 5 个团队 + 「展开全部 7 个团队」，点击展开 7 个并切换为「收起部分团队」，点击收起恢复 5 个，选择第 6 个团队正常打开详情且好友通讯录不被挤出首屏（真实浏览器实测通过）；
- [x] **兼容回归**：分组头 `+`（`团队操作`）菜单（含「通过链接发消息」）及全量 13 套 183 项单测（含 `service-architecture.test.ts`）与 `tsc` / `tsdown` 构建全绿。
