// PARITY_SPEC: docs/feature-parity/miniapp-custom-topbar.md (跨端对齐必读：外部开发者顶部自由度与 .arkme-topbar 规范)
// PARITY_SPEC: docs/feature-parity/external-agent-miniapp-open-platform.md (跨端对齐必读：外部 Agent 标准 SKILL.md、对话底部协同挂载范式与私有/草稿发布边界)
import { ARKME_MINIAPP_LIMITS } from './types.js'

/**
 * Standard Agent Skill (`SKILL.md`) for external high-capability coding agents
 * (Claude Code, Cursor, Codex, Antigravity, Windsurf, OpenClaw, and MCP hosts).
 * Completely independent of internal Jotmo repositories and DSH desktop runtime.
 */
export const EXTERNAL_AGENT_MINIAPP_SKILL_MD = `---
name: jotmo-miniapp-developer
description: 在外部 AI 编程工具（Claude Code / Cursor / Codex / Antigravity / Windsurf / OpenClaw）中，无需即我内部代码库，开发、静态校验、打包并私有/草稿发布「即我小程序（arkme-miniapp）」。
---

# 即我小程序外部 Agent 开发指南（Contract v4）

你正在使用外部高能力 Agent 为用户开发 **即我（Jotmo / Arkme）离线隐私小程序（\`arkme-miniapp\`）**。
即我小程序采用 **「代码与数据彻底分离」** 范式：代码运行在 100% 离线零外网沙箱中，永远绑定使用者本人的即我个人数据与私有云同步存储。


原生组件：DSH/CLI 默认 display.ui_kit="none"，按需开启 arkme-v1；CLI init --blueprint 可选 habit-tracker / ledger-list / insight-dashboard / ai-utility / arcade-game / party-room。窗口 UI 优先使用随包 window.arkmeUI.confirm({title,message})->{confirmed}、actionSheet/pickOption({options:[{id,label}]})->{cancelled,value?}、pickTime({value:"09:00"})、pickDate({value:"2026-11-28"})，自动兼容旧宿主。二级页统一交由宿主顶栏托管返回与标题：调用 setBackButton({visible:true})+mp.ui.setTitle({title})+onBack(fn)，回根页设 visible:false，严禁在内容区再画重复返回行或双顶栏。底层原生接口是 mp.ui 同名方法。verify --fix 可修复 viewport 建议，不修改业务布局与权限。

## 1. 不可妥协的安全与沙箱红线

1. **100% 离线零外网沙箱**：
   - iOS / 桌面端容器阻断一切 \`http(s)\` / \`ws(s)\` / WebRTC / \`sendBeacon\` / 外部 CDN / 外链图片 / 外部字体 / 外部 CSS \`url()\` / \`@import\`。
   - 严禁调用 \`fetch("https://...")\`、\`XMLHttpRequest\`、\`WebSocket\`、\`eval\`、\`new Function\`、\`Worker\`、\`ServiceWorker\`。
   - 允许 \`fetch("./assets/...")\` 读取同包内相对路径静态资源。
2. **严格 CSP 与静态产物约束**：
   - \`index.html\` 严禁内联 \`<script>\`、内联 \`on*=\` 事件属性、\`<iframe>\`、\`<input type="file">\`、\`dns-prefetch\` / \`preconnect\`。
   - JS 禁止动态创建 \`type="file"\` 或调用 \`showPicker()\`（媒体采集必须走 \`window.mp.media.*\`）；禁止 iOS 15.5 不支持的正则后行断言 \`(?<= / (?<!\`。
   - CSS 禁止 iOS 15.5 不支持的 \`@scope\` / \`:has()\` / \`color-mix()\`。
   - SVG 禁止 \`<script>\`、\`<foreignObject>\`、SMIL 动画、\`@import\`、\`on*=\`、\`javascript:\` 或外部 \`href\`/\`url()\`。
   - 包体上限：ZIP ≤ **${ARKME_MINIAPP_LIMITS.maxArchiveBytes / (1024 * 1024)} MiB**，解包总计 ≤ **${ARKME_MINIAPP_LIMITS.maxExtractedBytes / (1024 * 1024)} MiB**，文件数 ≤ **${ARKME_MINIAPP_LIMITS.maxExtractedFiles}**。
   - 允许后缀（15 种）：\`.html\` \`.js\` \`.mjs\` \`.css\` \`.json\` \`.png\` \`.jpg\` \`.jpeg\` \`.webp\` \`.svg\` \`.mp3\` \`.m4a\` \`.wav\` \`.ogg\` \`.woff2\`（禁止 \`.ttf\`/\`.otf\`/\`.wasm\`）。
3. **禁止自填权威 ID**：
   - \`manifest.json\` **严禁**包含 \`id\` 或 \`extension_id\`（由发布服务分配权威 \`mp-<32位小写十六进制>\`）。
   - \`allowed_external_urls\` 必须为空数组 \`[]\`。
4. **权限声明与字面量调用严格对齐**：
   - 所有宿主能力必须通过字面量路径调用（如 \`window.mp.storage.get\`、\`window.mp.collection.upsert\`、\`window.mp.data.arrangement.query\`），**严禁动态拼接方法名**，否则静态体检会判漏权或线上拒权。
   - 严禁依赖 \`localStorage\` / Cookie 持久化（iOS WebView 与桌面沙箱使用非持久存储）；按数据生命周期严格三桶分离：① **跨设备正式数据**用 \`window.mp.storage.*\` / \`window.mp.collection.*\`；② **仅本机保留的不可重建存档**（单机游戏进度、未发草稿）用无前缀 \`window.mp.local.*\`（双端落盘 2 MiB，清理缓存时受保护不被误删）；③ **可重建首屏/接口快照缓存**（看板、列表、详情类强烈推荐，\`strict_isolated\` 与联机房间除外）声明可选 \`display.boot_cache: "swr"\` 并优先调用 \`window.arkmeUI.swr(key, fetcher, { boot: true, ttlMs, onCached, onFresh })\`（或探测 \`window.mp.cache.*\`，旧宿主 \`<=2.5.0\` 自动降级至 \`mp.local\` 的 \`__cache__:\` 前缀），二次进入首帧秒出快照并后台静默刷新，**严禁重复进入时全屏转圈挡住内容**。
   - 使用 \`--arkme-*\` 主题 CSS 变量（\`--arkme-page\`, \`--arkme-surface\`, \`--arkme-primary-text\`, \`--arkme-secondary-text\`, \`--arkme-tertiary-text\`, \`--arkme-chip\`, \`--arkme-border\`, \`--arkme-accent\`, \`--arkme-corner-radius\`）与 \`--arkme-safe-*\` / \`--arkme-keyboard-height\` / \`env(safe-area-inset-bottom)\` 适配原生暗黑模式、安全区与软键盘。
5. **移动端原生 App 手感默认接管与高阶显式解锁（\`manifest.display\`）**：
   - **默认即原生**：iOS 与桌面预览容器默认注入最低层 \`@layer arkme-baseline\` + 零特异度 \`:where(...)\` 基线（不含 \`!important\`），默认锁死整页横向晃动（内部 \`overflow-x: auto\` 横向滚动条/轮播不受影响）、禁浏览器双击/双指缩放、禁卡片/按钮网页长按选字菜单（\`input\`/\`textarea\`/\`[contenteditable]\`/\`[data-selectable]\` 自动放行）、禁链接预览；作者普通 CSS 与 \`@layer\` 分层 CSS（含 Tailwind）均可零阻碍覆盖。
   - **顶部自由与高阶显式解锁（按需写在 \`manifest.json#display\`）**：
     - **布局层面唯一固定的是右上角 \`[ ··· | ✕ ]\` 胶囊（应用身份由胶囊菜单保底），顶部其余区域（含左上角）完全交由开发者或 AI 按体验决定**：
       - **自定义顶栏（工具/内容/日历/看板等强烈推荐）**：若顶部放分段切换器（如日/月/年）、搜索、筛选或高频操作比显示死板的小程序名称更简洁优雅，直接声明 \`{ "immersive": true, "scroll_policy": "explicit" }\`（按需加 \`"pull_to_refresh": true\`），即可隐藏原生标题栏同时保留原生弹性滚动与下拉刷新；启用 \`arkme-v1\` 可直接用 \`.arkme-page-custom-topbar\` + \`.arkme-topbar\` / \`.arkme-topbar-start\` / \`.arkme-topbar-end\`（或基于 \`--arkme-capsule-top/height/width/right\` 与 \`--arkme-safe-left\` 动态避让胶囊，严禁写死 \`80px\`，桌面端胶囊为 \`0px\` 时自动零留白）。仍建议保留 \`navigation_title\` 用于系统任务切换与无障碍朗读。
       - **全屏游戏/画板**：\`{ "immersive": true, "disable_bounce": true, "disable_selection": true, "orientation": "portrait" | "landscape" | "auto" }\`；
     - 宽画布/思维导图/大表格整页横滚：\`"horizontal_scroll": true\`；
     - 文档/阅读类整页选字：\`"allow_selection": true\`（或局部元素加 \`data-selectable\` / \`user-select: text\`）；
     - 图纸/地图整页捏合缩放：\`"allow_zoom": true\`。
     - **桌面端与大屏自适应（\`"layout": "responsive"\`）**：凡统计看板、账本/表格、个人维度档案、知识整理、AI 工具、思维导图或宽画布类小程序，推荐在 \`manifest.json#display\` 声明 \`"layout": "responsive"\`（轻打卡与竖屏休闲小游戏保持省略或 \`"compact"\`）。桌面端与大屏宿主将自动以宽屏展开（默认约 \`1120px\`，并支持原位切换紧凑/宽屏/全屏不重载页面），同步提供 \`mp.device.getInfo()\`、\`mp.device.getLayout()\`、\`mp.onEvent('layout.changed', ...)\` 以及根节点 \`data-arkme-host="desktop"\` / \`data-arkme-size-class="compact|medium|expanded"\` / \`--arkme-viewport-width\`。启用 \`arkme-v1\` 时可直接组合 \`.arkme-topbar\`、\`.arkme-container\`、\`.arkme-prose\`、\`.arkme-canvas\`、\`.arkme-grid\`、\`.arkme-kpi-grid\`、\`.arkme-split\`、\`.arkme-split-equal\` 与 \`.arkme-toolbar\`（基于标准 Flexbox/Grid 与 \`@media (min-width: 768px)\`，100% 兼容 iOS 15.5+，禁止 \`@container\`/\`:has()\`/\`color-mix()\`）。
     - **宿主导航所有权与二级页简约红线（适用于默认非沉浸顶栏模式）**：当省略 \`immersive\` 或设 \`immersive: false\` 时，宿主壳顶部已完整提供 \`[ ‹ 返回 ]\`（左上角，iOS 同步支持左边缘右滑返回）+ 动态标题（\`mp.ui.setTitle\`）+ 右上角 \`[ ··· | ✕ ]\` 胶囊（若不需要宿主标题栏、想在顶部放业务操作，请直接切 \`immersive: true, scroll_policy: "explicit"\` 而不是叠两层顶栏）。进入/退出二级页必须严格配对调用且每次入栈/退栈同步标题（二选一，勿重复订阅）：① 启用 \`display.ui_kit="arkme-v1"\`（存在 \`window.arkmeUI\`）时使用 \`window.arkmeUI.setBackButton({ visible: true })\` + \`window.arkmeUI.onBack(fn)\`（同时覆盖原生 \`nav.back\` 与旧宿主降级按钮，勿再监听 \`mp.onEvent('nav.back')\`）；② 未启用 \`arkme-v1\` 时使用 \`mp.ui.setBackButton({ visible: true })\` + \`mp.onEvent('nav.back', fn)\`；回根页一律设 \`visible: false\` 并恢复主标题。**严禁在二级页内容区顶部再画一行「← 返回 / ‹ 返回列表 / Back」固定/粘性或普通流返回条与重复标题栏**，也不要为了“兜底旧宿主”手写页内返回条（启用 \`arkme-v1\` 时由 \`window.arkmeUI.setBackButton\` 自动降级）；二级页首屏应直接展示核心内容，若顶部确需业务操作条，只放筛选/搜索/保存等业务动作，不放返回键。仅 4 类场景豁免：① 用户明确要求页内放返回/上一步按钮（在对应容器或按钮加 \`data-arkme-allow-inline-back\` 即可豁免体检告警）；② \`display.immersive: true\` 自定义顶栏应用与全屏游戏/画板；③ 局部弹窗/底部抽屉自身的关闭取消；④ 桌面宽屏（\`layout: "responsive"\` 且 \`>= 768px\`）多栏视图中仅宽屏显示的面包屑。
     - **推荐消费级体验习惯（非硬阻断，按产品形态选用）**：竖屏 \`375–430px\` 无横向溢出（声明 \`responsive\` 时 \`1080px\` 宽屏亦无横溢且缩放保留输入）；触控热区 ≥ \`44px\`；输入框 \`font-size >= 16px\`；底部弹层打开时锁背景滚动；打卡/开关/操作成功可用 \`window.mp?.device?.haptic?.({ style: 'light' | 'success' })\`（免权限，桌面端安全降级）提升原生手感；避免在首页堆砌“测试/手动同步”等工程调试按钮。

## 2. \`window.mp\` 核心能力域与权限 Scope 速查

| 能力域 | 权限 Scope | 常用方法 | 关键边界 |
| :--- | :--- | :--- | :--- |
| **原生 UI（免声明权限）** | 无需声明 | \`mp.ui.toast / setTitle / setBackButton / getTheme / shareMiniApp / saveImage / openTaskForm / close\` + 事件 \`nav.back\` | 二级页 \`setBackButton({ visible: true })\` + \`onEvent('nav.back')\`（禁自绘返回行）；\`shareMiniApp()\` 零参数；\`saveImage\` data_url ≤ 200 KiB；\`openTaskForm({ code })\` 仅接受 \`^[A-Za-z0-9_-]{4,64}$\` |
| **私有 KV 存储** | \`storage:private\` | \`mp.storage.get / set / remove / listKeys / getMeta / commitMigration\` | 单值 ≤ 64 KiB，总计 ≤ 1 MiB / 500 keys |
| **结构化多端同步集合** | \`storage:private\` | \`mp.collection.upsert / delete / query / sync / resync\` | 适合账本/打卡/清单/存档；写操作带 \`expected_version\` 与 \`idempotency_key\` |
| **团队共享结构化集合** | \`storage:team\` | \`mp.teamCollection.upsert / delete / query / sync / resync / listMounts\` | \`default_range\` 支持 \`selected_teams\`（推荐最小授权）或 \`all\`；可在 \`manifest.json#team_storage.collections\`（≤16 集合）声明 \`write_policy\` 与 \`delete_policy\`，也可在 \`manifest.json#team_data_mounts\`（≤8 槽位、\`min_bridge_version >= "2.15.0"\`）声明只读跨应用数据空间挂载（\`mount\`、\`acl_version\`、\`scanned_seq\`）；可与 \`team_agent:*\` 共存，严禁与 \`room:*\` / \`conversation:state\` 共存 |
| **团队 AI 作战看板** | \`team_agent:read\` / \`write\` / \`manage\` | \`mp.data.teamAgent.query / mutate / manage\` | \`default_range\` 支持 \`selected_teams\`（按团队勾选）或 \`all\`；\`selected_teams\` 模式下非 \`teams/list\` 请求须携带已授权 \`team_id\` |
| **团队需求中枢与知识库** | \`team_intake:read\` / \`write\` / \`manage\` | \`mp.data.teamIntake.query / mutate / manage\` | \`default_range\` 支持 \`selected_teams\`（按团队勾选）或 \`all\`；\`write\`/\`manage\` 须同时声明 \`read\`；可与 \`storage:team\` 共存，禁止与 \`room:*\`/\`conversation:*\` 共存 |
| **安排（日程/待办）** | \`arrangement:read\` / \`write\` / \`delete\` | \`mp.data.arrangement.query / batchGet / create / update / transition / delete\` | 批量 1..10 条；每项须带 \`item_id\` + 幂等键/CAS 版本；删改 >5 条会弹原生确认 |
| **记录、统计与日历** | \`topic:read\` / \`record:read\` / \`record:write\` | \`mp.data.topic.*\` / \`mp.data.record.*\` / \`mp.data.stats.*\` / \`mp.data.calendar.buckets\` | 私密主题与上锁记录服务端强制过滤 |
| **快记与只读人物** | \`quick_note:read\` / \`write\` / \`person:read\` | \`mp.data.quickNote.*\` / \`mp.data.person.resolve\` | \`person:read\` 须声明 \`default_range: "all"\` 且零 PII |
| **录音/通话/聊天只读** | \`recording:read\` / \`call:read\` / \`chat:read\` | \`mp.data.recording.*\` / \`mp.data.call.*\` / \`mp.data.chat.*\` | \`recording:read\`/\`call:read\` 须 \`default_range: "all"\`；\`chat:read\` 支持 \`selected_chats\` / \`direct_only\` / \`group_only\` / \`all\` |
| **单次媒体采集** | \`media:pick\` / \`media:camera\` / \`media:microphone\` | \`mp.media.pickImage / pickVideo / takePhoto / scanCode / recordAudio\` | 替代 \`<input type="file">\` |
| **受控托管 AI** | \`ai:complete\` / \`ai:embed\` / \`ai:multimodal\` / \`ai:media_gen\` | \`mp.ai.complete({ slot, prompt, attachments })\` / \`mp.ai.embed\` / \`mp.ai.media.*\` | \`slot: "multimodal.understand"\` 或带非空 \`attachments\` 需声明 \`ai:multimodal\`；\`ai:embed\`/\`multimodal\`/\`media_gen\` 须 \`default_range: "all"\` |
| **后台分析管线** | \`pipeline:run\` | \`mp.pipeline.list / trigger / cancel / getStatus\` | 须 \`format_version: 2\`，且与 \`storage:private\` 一同声明（\`default_range: "all"\`） |
| **可选通知与定时提醒** | \`notification:send\` | \`mp.notification.getPermissionStatus / requestPermission / send / schedule.*\` | **必须声明 \`required: false\` 且 \`default_range: "all"\`**；启动先查状态，拒绝不得阻塞核心功能 |
| **多人房间与实时信道（一期 + 二期）** | \`room:session\` / \`room:state\` | \`mp.room.getContext / createOpenRoom / shareCurrentRoom / claimSeat / state.* / realtime.*\` | \`default_range: "room"\`；\`room.realtime: true\` 启用 WS+SSE 双模实时帧中继；仅允许与 \`storage:private\` / \`ai:complete\` / \`activity:write\` 共存 |
| **对话内挂载与持久协同空间（私聊/群聊底部）** | \`conversation:mount\` / \`conversation:state\` | \`mp.conversation.getContext / listMembers / openMountPicker / collection.{query,upsert,delete,sync}\` | \`default_range: "conversation"\`；须配置 \`manifest.json#conversation\`（\`supported_kinds: ["direct","group"]\`）；声明任一 \`conversation:*\` 权限时仅可与 \`storage:private\` / \`ai:complete\` / \`activity:write\` 共存（声明 \`conversation:state\` 须同时声明 \`conversation:mount\`；严禁混用 \`chat:read\` / \`record:*\` / \`room:*\` / \`storage:team\` / \`notification:send\`） |
| **应用内活动足迹（默认推荐）** | \`activity:write\` | \`mp.activity.capabilities / begin / emit / end\` | **必须声明 \`required: false\` 且 \`default_range: "all"\`**；配合 \`manifest.json#activity_spec\` 使用；仅写本人命名空间、零读取权、未授权静默降级不阻断主流程 |

### 对话底部协同小程序开发范式（\`conversation:mount\` + \`conversation:state\`）

当用户希望把小程序挂载在 **私聊 / 群聊输入框上方胶囊栏**，让对话成员点开即可共同协作（如活动接龙、AA 分账、投票表决、共享清单、轮值排班、记分板）时：
1. **声明权限与 \`conversation\` 清单块**：
   \`\`\`json
   {
     "permissions": [
       { "scope": "conversation:mount", "required": true, "default_range": "conversation", "reason": "挂载到所选私聊或群聊底部快捷栏" },
       { "scope": "conversation:state", "required": true, "default_range": "conversation", "reason": "在当前对话成员间同步共享协同数据" },
       { "scope": "activity:write", "required": false, "default_range": "all", "reason": "记录个人在本小程序内的操作足迹" }
     ],
     "conversation": {
       "supported_kinds": ["direct", "group"],
       "default_mount_mode": "selected",
       "badge_collection": "items",
       "badge_filter_tag": "status:open",
       "collections": {
         "items": {
           "write_policy": "any_member",
           "delete_policy": "creator_or_group_owner",
           "creator_owned_fields": ["title"],
           "searchable": true,
           "search_kind": "todo",
           "emit_chat_cards": true
         }
       }
     }
   }
   \`\`\`
2. **未挂载预览防白屏与协同读写**：
   - 首屏防护式调用 \`const ctx = await window.mp?.conversation?.getContext?.().catch(() => null)\`（返回 \`{ mounted_in_conversation, conversation_kind, space_id, title_hint, self?: { member_token, display_name, avatar_url, role, is_group_owner, is_self } }\`）。**若 \`!ctx?.mounted_in_conversation || !ctx?.space_id\`（作者尚未挂载到具体对话的独立/桌面预览态），必须正常渲染完整 UI 并用内存或 \`window.mp?.local\` 承载试用交互，顶部温和提示「预览中：添加到对话底部后即可与成员实时共享」，严禁报错或白屏！**
   - 已绑定 \`space_id\` 时：用 \`await window.mp.conversation.listMembers()\` 读取脱敏成员列表（\`member_token\` + 已代理头像 URL，零原始 \`user_id\`）；用 \`await window.mp.conversation.collection.query({ collection: "items" })\` 查询；单文档写入用 \`await window.mp.conversation.collection.upsert({ collection: "items", doc_id, payload, tags: ["status:open"], search: { title, status_label: "待完成" }, chat_card: { event_kind: "created", display_style: "inline_notice", title } })\`（可选 \`chat_card\` 会在聊天流发出全员可点击直达的居中轻量协同条）；删除用 \`await window.mp.conversation.collection.delete({ collection: "items", doc_id })\`；并监听 \`window.mp?.onEvent?.("conversation.changed", () => reload())\`。

### 默认接入应用内活动足迹（\`activity:write\` + \`activity_spec\`）

为了让你开发的小程序能自动把真实业务结果与关键操作步骤沉淀到用户私密「个人行为账本」（仅本人与私密 Arko 可见），建议所有互动类小程序默认完成 3 步接入：
1. **声明可选权限**：在 \`manifest.json#permissions\` 添加 \`{ "scope": "activity:write", "required": false, "default_range": "all", "reason": "..." }\`（首次授权页默认勾选、用户随时可关；多人房间仅记录本人动作，严禁采集对手昵称或私有数据）。
2. **声明 \`activity_spec\`**：在 \`manifest.json\` 中增加 \`activity_spec: { "spec_version": 1, "mode": "semantic", "activities": [{ "kind": "...", "label": "..." }], "actions": [{ "kind": "...", "label": "...", "activity_kind": "..." }] }\`（严禁出现 \`password\` / \`token\` / \`secret\` / \`api_key\` 等敏感指标键）。
3. **在真实业务节点调用 \`mp?.activity\`**：先 \`begin({ kind, summary })\` → 关键步骤 \`emit({ activity_id, action_key?, kind, summary, metrics })\` → 结束 \`end({ activity_id, status, duration_ms?, metrics })\`；始终做好 \`if (mp && mp.activity)\` 特性检测与 \`try/catch\`，兼容旧宿主及用户关闭权限场景。\`verify\` 会静态核验非注释代码确实调用了 \`mp.activity.*\` 并引用了已声明的语义类型。

## 3. 特定页面与具体对话上下文深链直达范式（\`window.mp.launchParams\`）

> **核心防坑**：公开分享链接 \`https://jiwo.cc/app/share/extension/extshare_<32hex>#miniapp\`（以及端内 \`mp.ui.shareMiniApp()\`）在 iOS 与桌面端均被定义为**零参数公共根卡片**，URL 上拼接的任何 query 参数都会被丢弃，点击只会打开小程序公共首页！

1. **三端（iOS / 桌面端 / Web）统一拦截的特定页面 / 对话深链格式**：
   \`\`\`text
   https://app.jiwo.cc/app/miniapp/<extension_id>?page=<route>&conversation_id=<id>
   # TEST 环境域名：https://jotmo-app.senguo.me/app/miniapp/<extension_id>?page=<route>&conversation_id=<id>
   \`\`\`
   - 在即我 Bot 会话、私聊、群聊、Arko 对话中直接发送该链接，用户普通点击即由宿主原生拉起小程序并把参数安全注入 \`window.mp.launchParams\`。
2. **小程序内冷启动 + 热导航双监听标准模板**（必须同时处理首次打开与小程序已打开时点击另一条深链）：
   \`\`\`js
   function applyLaunchContext(lp) {
     if (!lp || typeof lp !== 'object') return;
     const page = (lp.page || '').trim();
     const convId = (lp.conversation_id || lp.conv_id || lp.task_id || '').trim();
     if (page === 'conversation' && convId) {
       openConversationView(convId); // 切换前立即清空上一对话残留内容
     }
   }
   // 1) 冷启动读取初始 launchParams
   applyLaunchContext(window.mp?.launchParams ?? {});
   // 2) 热导航监听（小程序窗口已开启时从聊天再次点开新对话深链）
   window.mp?.onEvent?.('launch.params', (nextLp) => applyLaunchContext(nextLp));
   \`\`\`
3. **宿主安全保留字黑名单（严禁用于业务传参，否则会被客户端静默剥离）**：
   - 禁止使用：\`session\`、\`session_id\`、\`sessionid\`、\`token\`、\`access_token\`、\`refresh_token\`、\`auth\`、\`authorization\`、\`cookie\`、\`secret\`、\`api_key\`、\`bot_token\`、\`extension_id\`、\`system_slug\`、\`share_ref\`、\`team_id\`、\`team_ref\`、\`launch_source\`、\`notification_uid\`、\`notification_route\`、\`space_id\`、\`target_doc_id\`、\`v\`、\`version\`、\`type\`、\`next\`、\`sign\`、\`nav_seq\`、\`nav_id\`。
   - **推荐会话/任务参数名**：\`conversation_id\`、\`conv_id\`、\`task_id\`、\`turn_id\`、\`ticket_uid\`、\`device_name\`（上限 16 个参数，单值 ≤ 256 字符）。
4. **远程开工本地 Antigravity / Codex 对话免开发直达**：
   - 若需求是“在即我发消息让本机 Antigravity/Codex 新建对话开工，并返回点击直接进入该具体对话查看实时轮次上下文的链接”，无需重复造轮子开发新小程序——直接在即我 MCP（\`https://openapi.jotmo.cc/mcp\`）调用 **\`bind_agent_conversation_deeplink\`**（支持无团队个人用户自动初始化默认 \`owner_only\` 仅本人可见私有空间，也支持传入 \`custom_extension_id\` 为你的自制小程序校验保留字并铸造深链）。

## 4. 标准开发与发布工作流

### 路径 A：有本地终端（推荐，支持 React / Vite / Tailwind / Canvas 复杂工程）

1. **初始化工程**：
   \`\`\`bash
   npx @senguoyun/jotmo-miniapp init ./my-miniapp --template react-vite --name "应用名" --desc "一句话介绍"
   # 或零构建纯静态工程：--template zero-build
   \`\`\`
2. **编写与构建**：完善源码后执行构建产出静态目录（含 \`manifest.json\`、\`index.html\`、\`icon.png\`、\`assets/*\`）。
3. **本地全维度自动体检与自愈（必跑直至 \`ok: true\` 且零竖屏横溢）**：
   \`\`\`bash
   npx @senguoyun/jotmo-miniapp audit ./my-miniapp/dist --fix --json
   # 纯离线/无浏览器环境可加 --static-only，或先跑快速静态核验：
   npx @senguoyun/jotmo-miniapp verify ./my-miniapp/dist --fix --json
   \`\`\`
   - 覆盖 8 大体检域（原生手感/横溢/深浅色对比度、Phase 2 原生 UI 老宿主兼容、行为账本、对话挂载协同权限与搜索索引、多人实时房间权威席/旁观护栏、可选通知手势触发、禁 \`localStorage\` 持久化、AI 预算降级与 2.5s 白屏探针）；体验建议可通过 \`display\` 逃生舱或 \`/* arkme-audit-ignore: code */\` 显式豁免，绝不卡死高级自定义作品。
4. **打包与私有发布（二选一）**：
   - **方式 1（已接即我 MCP \`https://openapi.jotmo.cc/mcp\`）**：
     1. 跑 \`npx @senguoyun/jotmo-miniapp pack ./my-miniapp/dist --json\` 取得 \`zip_path\`、\`artifact_size\`、\`artifact_sha256\`、\`manifest_sha256\`；
     2. 调 MCP 工具 \`create_miniapp_publish_session\`（新建或私有更新用 \`channel: "stable"\`；更新本人已公开小程序**必须**用 \`channel: "draft"\`）；
     3. 在本地向返回的 \`artifact_upload.url\` 执行 \`PUT\` 直传 ZIP（带上 \`artifact_upload.headers\`，**严禁携带 Authorization / API Key / OAuth Token**）；
     4. 调 MCP 工具 \`complete_miniapp_publish_session\`；若返回 \`validation_error_code\`，按 \`validation_error_message\` 修复重传。
   - **方式 2（纯 CLI 一键登录发布，无需配置 MCP）**：
     \`\`\`bash
     npx @senguoyun/jotmo-miniapp login   # 浏览器 OAuth 2.1 仅授 miniapps:author 最小权限
     npx @senguoyun/jotmo-miniapp publish ./my-miniapp/dist --fix --json
     \`\`\`

### 路径 B：无本地终端（纯对话 MCP 客户端，如 Claude.ai / 豆包）

1. 先调 \`get_miniapp_development_contract\` 确认最新限制与权限白名单；
2. 迭代已有作品前先调 \`query_miniapps({ scope: "mine" })\` 查准确的 \`extension_id\`；
3. 直接调用 \`publish_miniapp_inline\` 提交 \`app_js\`、\`style_css\`、\`permissions\`（对话底部小程序需同步传入 \`conversation\` 对象；更新已公开小程序传 \`draft_preview: true\`）；
4. 若返回 \`validation_error_code\`，根据 \`validation_error_message\` 自动修复代码并重调；若返回 \`execution_state: "running"\` 与 \`publish_session_id\`，按 \`retry_after_millis\` 轮询 \`get_miniapp_publish_status\` 直至 \`published\`（切勿重复发起新发布）。

## 5. 交付与上架边界

- 外部 Agent 仅可推送 **私有版（\`private\`）** 或 **公开小程序的作者隔离预览草稿（\`draft\`）**，**无法直接公开上架到市集**。
- 发布成功后，请直接告知用户：
  > **「已私有/草稿发布到你的即我账号（\`extension_id\` / \`vX.Y.Z\`）！若为私聊/群聊底部协同小程序，可直接打开目标对话底部『自制小程序 → 挂载我创建的小程序』一键添加到对话底部与成员共享；也可在即我 App『探索 → 小程序 → 我的』（或桌面端『市集 → 我的』）体验并点击『公开上架』提交审核发布到市集。」**
`
