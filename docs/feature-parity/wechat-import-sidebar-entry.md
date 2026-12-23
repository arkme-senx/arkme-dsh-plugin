> 最新编辑时间：2026-12-22 19:42 (UTC-08:00)

# 侧边栏「微信导入」历史对话入口与只读时间线契约 v2

本契约统一对齐桌面端（`arkme-dsh-plugin`）与原生 iOS（`jotmo-frontend-ios`）从早期 Flutter 客户端恢复的「侧边栏微信导入卡片 → 二级会话目录 → 只读历史对话与辅助查询」能力，供后续 Android / HarmonyOS / Web 跨端对齐直接复用。

## 1. 产品口径与交互边界

1. **条件显隐探测（单次拉取）**
   - 仅调用一次 `POST /api/v1/entity/wechat-import-conversations/list`（`{ limit: 200, offset: 0, include_bound: true }`，不额外发起 `limit=1` 预探测）。
   - `total == 0` 时完全隐藏侧边栏「微信导入」卡片；`total > 0` 时展示。
   - **副标题口径**：
     - `!hasMore`（全量已拉齐）：精确统计并显示 `已导入X个私聊，Y个群聊`。
     - `hasMore == true`（总数超 200）：降级显示 `已导入 N 个会话`（避免基于前 200 条误算总数）。
   - **瞬时网络失败（Fail-Open）**：若当前账号已有缓存 `total > 0`，刷新失败时保留卡片与旧列表不误隐藏；切换账号或退出登录必须立刻清空状态。
   - **侧边栏排序（对齐早期 Flutter `_isTimelineLeadingShellEntry` 优先级 0）**：有数据时，已置顶项归入置顶区；未置顶时「微信导入」卡片固定位于置顶区之后、普通按时间倒序对话之前（首屏即见，不被百条历史对话沉底）。
2. **`include_bound=true` 统一口径**
   - 桌面端与 iOS 均固定传 `include_bound=true`，确保**所有会话均已绑定即我联系人**的账号仍可见「微信导入」入口并浏览历史记录。
   - 已绑定会话展示 `已绑定` 标签，并在只读对话页头支持安全跳转到对应即我私聊（未命中本地/远端私聊时提示不可跳转，不伪造会话）。
3. **侧边栏二级目录模式（互斥钻取）**
   - 点击「微信导入」卡片切入侧边栏二级视图（顶栏：返回 + `微信导入` + 刷新），与主列表/搜索/归档等侧栏模式互斥。
   - 顶栏下方提供：本地即时筛选框（按名称/备注/昵称匹配，支持分页「继续查找」）、分段筛选（`全部` / `私聊` / `群聊`）、辅助快捷入口（`手机号`、`共同群好友`）。
   - **首屏折叠与分页**：默认预览前 6 条并提供「查看全部（N）」展开；后端分页未完结时显示「加载更多」；若当前筛选 tab 在已加载子集中暂无匹配但 `hasMore == true`，**严禁**误报空态，必须展示「继续查找」加载更多会话引导。
   - 支持侧边栏右键/长按「置顶 / 取消置顶」（跨端独立持久化，不影响原有 `agent`/`sendToSelf` 特殊入口集合）。
   - **桌面端主从保活**：在桌面端点击二级目录中的任一微信导入会话后，左侧微信导入二级列表保持不变并高亮当前会话，右侧独立对话区（`ArkmeWechatImportSurface`）实时切换呈现所选会话，不退出或重置左侧二级目录。
4. **只读历史对话详情与右上角 `···` 更多菜单（v2 补齐早期 Flutter 能力）**
   - 后端 `POST /api/v1/entity/wechat-import-conversation-records/list` 按 `orig_sa DESC` 返回；端侧必须反转单页为正序，加载更早历史时**顶部前插并按 `record_id` 去重**。
   - **彻底只读**：无消息输入框、无发送/回复/转发/编辑写操作（不恢复写操作私聊绑定，保留已绑定会话「前往即我会话」安全跳转）。
   - 顶部消息类型筛选芯片：`全部` / `图片` / `表情` / `语音` / `视频` / `通话`（合并语音通话与视频通话）/ `聊天记录` / `引用` / `位置`。
   - **右上角 `···` 更多菜单**：统一提供 ① `对话详情`（展示消息数/分类计数/起止时间/导入时间，私聊展示可点入的 `共同群聊` 数，群聊展示群主、可点入的 `群成员数` 与 `群内共同好友数`）；② `对话内手机号`（按 `evidence.window_id` 过滤归属本对话的手机号，跨页按全量证据指纹聚合计数与归属地/置信度，截断空态诚实提示不误判无数据）；③ 私聊专属 `共同群聊`（`common_group_count == 0` 立即短路零扫描，30s 账号级共享在飞缓存，已导入群支持一键跳转进入对应群历史记录，未导入群标注「未导入」）；④ 群聊专属 `群成员列表`（拆分为「群成员」与「已退群但发过言」两段）。
   - 历史微信 XML（`appmsg` / `refermsg` / 转账 / 合并聊天记录 / 链接 / 位置）必须做纯文本/结构化摘要提取并剥离危险 HTML 标签，**严禁**以原生 HTML 注入渲染。

## 2. 安全红线与 DO NOTs

- **DO NOT 泄露 OSS 签名链接或原始 `oss_key` 到渲染进程 / AI Tools**
  - 桌面端必须经由 Host/Provider `MediaService` 签发不透明 `arkme-media-v1.*` 引用并按需惰性 STS 签名；`wechat-service.ts` 现有 8 个 AI Tool 输出严格隔离，不得混入 `avatarRef` / `mediaRef` / 原始 `chat_uid` / 签名 URL。
  - 所有不透明会话/媒体引用必须校验当前登录 `userId` 一致性，跨账号重放必须直接拒绝。
- **DO NOT 开放任意外链头像抓取（SSRF 防护）**
  - 微信头像外链仅允许白名单域名（`wx.qlogo.cn`、`thirdwx.qlogo.cn`、`mmsns.qpic.cn`、`mmbiz.qpic.cn`），自动升级 `http://` → `https://`，发起代理抓取时强制禁用重定向（`redirect: 'error'`）。
- **DO NOT 放松 OSS 对象路径校验**
  - `oss_key` 必须严格校验以 `<userId>/` 开头、无路径穿越（拒绝 `..`、`%2e`、`\`、控制字符），且环境桶严格对应（PROD=`jotmo-import`、TEST=`jotmo-import-test`）。
- **DO NOT 破坏既有契约与系统版本基线**
  - 零后端改动：全部复用既有 `jotmo-relation` 只读接口与 `/api/v1/synch/get/sts-credentials`（参数 `md_5_user_id=<md5(userId)>`）。
  - iOS 保持 iOS 15.5 部署基线（禁用 iOS 16+ 专属 SwiftUI API），且不改变 `SideDrawerSpecialEntry.allCases == [.agent, .sendToSelf]` 既有不变量。
- **DO NOT 误判时间戳单位**
  - 兼容秒级（10 位）与毫秒级（13 位）时间戳归一化，昵称展示优先取非 `wxid_` 的备注/昵称，再回退 `chat_uid`。

## 3. 后端只读接口与核心源码锚点

- **后端只读接口（PROD & TEST 均已上线）**
  - `POST /api/v1/entity/wechat-import-conversations/list`（`{ limit, offset, include_bound: true }`）
  - `POST /api/v1/entity/wechat-import-conversation-records/list`（`{ import_session_key, limit, offset, msg_type?, call_type? }`）
  - `POST /api/v1/entity/wechat-import-conversation-detail`（`{ import_session_key }`）
  - `POST /api/v1/entity/wechat-import-group-members/list`（`{ import_session_key }`）
  - `POST /api/v1/entity/wechat-import-phones/list`（`{ limit, offset }`）
  - `POST /api/v1/entity/wechat-import-common-groups/list`（`{ limit, offset }`）
  - `POST /api/v1/entity/wechat-private-chat-bind-status`（`{ import_session_key }`）
  - `GET /api/v1/synch/get/sts-credentials?md_5_user_id=<md5(userId)>`
- **桌面端核心源码（`arkme-dsh-plugin`）**
  - `src/wechat-import-contract.ts`
  - `src/services/wechat-service.ts`、`src/services/media-service.ts`
  - `src/client/wechat-import-store.ts`、`src/client/wechat-import-text.ts`
  - `src/client/ArkmeWechatImportDirectory.tsx`、`src/client/ArkmeWechatImportSurface.tsx`
- **原生 iOS 核心源码（`jotmo-frontend-ios`）**
  - `Sources/JotmoCore/WechatImportService.swift`、`Sources/JotmoCore/SideDrawerActivityProjection.swift`
  - `App/NativeWechatImportDirectoryStore.swift`、`App/NativeWechatImportSidebarView.swift`、`App/NativeWechatImportPages.swift`
  - `App/NativeQuickNoteSideDrawer.swift`、`App/NativeSideDrawerBoundary.swift`

## 4. 验收清单

1. 无微信导入数据的账号：侧边栏不展示「微信导入」卡片。
2. 有导入数据的账号（含仅存已绑定会话）：侧边栏展示卡片、官方浅/深色图标与准确副标题，支持置顶与取消置顶。
3. 点击卡片进入二级目录：搜索、`全部`/`私聊`/`群聊` 筛选、6 条预览展开、分页加载更多、`手机号` 与 `共同群好友` 辅助查询正常。
4. 点开任一导入会话：消息按时间正序排列，向上加载更早历史无重复，筛选芯片（图片/表情/语音/视频/通话/聊天记录/引用/位置）、XML 安全展示、音视频按需播放、会话详情抽屉/成员列表、已绑定会话安全跳转均正常，且全程只读无输入栏。
5. 安全回归：渲染端/AI Tool 不泄露签名 URL 或原始 `oss_key`；非法头像域名与越权 `oss_key` 被拦截；跨账号引用重放被拒绝。
