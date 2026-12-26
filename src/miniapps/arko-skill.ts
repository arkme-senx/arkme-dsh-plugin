// PARITY_SPEC: docs/feature-parity/miniapp-custom-topbar.md (跨端对齐必读：本地 Arko 顶部自由度与 .arkme-topbar 规范)
// PARITY_SPEC: docs/feature-parity/miniapp-notifications.md (跨端对齐必读：Arko 本机小程序通知权限与 SDK 规范)
// PARITY_SPEC: docs/feature-parity/miniapp-desktop-responsive.md (跨端对齐必读：桌面端宽屏自适应布局与 Arko 生成约束)
import { ARKME_MINIAPP_LIMITS } from './types.js'

/**
 * Built-in Arko constraint Skill for generating Arkme MiniApps (`T-P1-13`).
 * Guarantees AI-generated code obeys offline zero-network CSP, OpenAPI V1 bounds,
 * `arkme.theme.v1` CSS tokens, static `mp.*` permission alignment, and `verify-bundle`.
 */
export const ARKME_MINIAPP_ARKO_SKILL_MD = `# Arkme MiniApp Development Skill (Arko Constraints v1)

You are building an offline HTML5 MiniApp for the **即我 (Arkme)** iOS platform (\`arkme-miniapp\`).


原生组件：DSH/CLI 默认 display.ui_kit="none"，按需开启 arkme-v1；CLI init --blueprint 可选 habit-tracker / ledger-list / insight-dashboard / ai-utility / arcade-game / party-room。窗口 UI 优先使用随包 window.arkmeUI.confirm({title,message})->{confirmed}、actionSheet/pickOption({options:[{id,label}]})->{cancelled,value?}、pickTime({value:"09:00"})、pickDate({value:"2026-11-28"})，自动兼容旧宿主。二级页统一交由宿主顶栏托管返回与标题：调用 setBackButton({visible:true})+mp.ui.setTitle({title})+onBack(fn)，回根页设 visible:false，严禁在内容区再画重复返回行或双顶栏。底层原生接口是 mp.ui 同名方法。verify --fix 可修复 viewport 建议，不修改业务布局与权限。

## Non-Negotiable Security & Runtime Rules
1. **100% Offline Zero-Network Sandbox**:
   - The iOS container blocks ALL \`http(s)\` / \`ws(s)\` / WebRTC / \`sendBeacon\` / external \`src\` / \`href\` / CSS \`url()\`.
   - NEVER call \`fetch("https://...")\`, \`XMLHttpRequest\`, \`WebSocket\`, \`eval\`, or \`new Function\`.
   - Relative \`fetch("./assets/data.json")\` inside your own package IS allowed.
2. **Strict CSP (No Inline Scripts, No Bundled Fonts)**:
   - \`index.html\` MUST NOT contain inline \`<script>\`, inline \`on*=\` handlers, or \`dns-prefetch\`/\`preconnect\`.
   - NEVER bundle \`.ttf\` / \`.otf\` / \`.woff\` / \`.woff2\` / \`.wasm\`. Use system fonts only.
   - Total ZIP archive MUST be ≤ ${ARKME_MINIAPP_LIMITS.maxArchiveBytes / (1024 * 1024)} MiB; extracted total ≤ ${ARKME_MINIAPP_LIMITS.maxExtractedBytes / (1024 * 1024)} MiB; ≤ ${ARKME_MINIAPP_LIMITS.maxExtractedFiles} files.
   - SVG files MUST NOT contain \`<script>\`, \`<foreignObject>\`, \`<animate>\`, \`@import\`, \`on*=\`, \`javascript:\`, or external \`href\`/\`url()\`.
3. **Server-Allocated Authoritative ID**:
   - \`manifest.json\` MUST NOT include \`id\` or \`extension_id\`.
   - \`allowed_external_urls\` MUST be \`[]\`.
4. **Native Theme, Display Escape Hatches & Mobile App-Feel UX (\`arkme.theme.v1\`)**:
   - Style surfaces and text using injected CSS variables:
     \`--arkme-page\`, \`--arkme-surface\`, \`--arkme-primary-text\`, \`--arkme-secondary-text\`, \`--arkme-tertiary-text\`, \`--arkme-chip\`, \`--arkme-border\`, \`--arkme-accent\`, \`--arkme-corner-radius\`, plus \`--arkme-safe-top/bottom/left/right\`, \`--arkme-capsule-top/right/width/height\`, and \`--arkme-keyboard-height\`.
   - **Host Native-Feel Defaults + Explicit Escape Hatches (\`manifest.display\`)**:
     - By default, the iOS container locks vertical-only root scrolling (no horizontal rubber-banding; inner \`overflow-x: auto\` carousels/tabs still work), disables accidental double-tap/pinch zoom, disables Safari long-press text selection callouts on cards/buttons (automatically allowing \`input\`, \`textarea\`, \`[contenteditable]\`, and \`[data-selectable]\`), and disables link previews.
     - Advanced/specialized MiniApps retain 100% freedom via \`manifest.display\`:
       - **Free Top-Bar Layout (Only Top-Right \`[ ··· | ✕ ]\` Capsule Is Host-Locked)**: the platform intentionally locks ONLY the unobstructable top-right \`[ ··· | ✕ ]\` capsule (whose menu also guarantees app identity). Everything else at the top is up to the author/AI:
         - **Custom top bar for tools/content apps (e.g., calendar Day/Month/Year switcher, tabs, filters, search)**: set \`{ "immersive": true, "scroll_policy": "explicit" }\` (plus \`"pull_to_refresh": true\` if desired). This hides the default native title bar while preserving native rubber-band scroll bounce and pull-to-refresh; align top-left controls cleanly beside the capsule with \`.arkme-topbar\` / \`.arkme-page-custom-topbar\` (or \`--arkme-capsule-top/height/width/right\` + \`--arkme-safe-left\`, never hardcoding \`80px\` since secondary-page back expands the capsule and desktop sets capsule width to \`0px\`). Still keep \`navigation_title\` for system metadata/accessibility.
         - **Full-screen games / canvases**: set \`{ "immersive": true, "disable_bounce": true, "disable_selection": true }\` (plus \`"orientation": "landscape"\` for landscape games).
       - Wide boards / mind-maps / spreadsheets needing root horizontal scroll: set \`"horizontal_scroll": true\`.
       - Readers / note viewers needing whole-page text selection: set \`"allow_selection": true\` (or mark specific elements with \`data-selectable\` / CSS \`user-select: text\`).
       - Blueprint / map / image viewers needing full-page pinch-zoom: set \`"allow_zoom": true\`.
   - **Mobile + Desktop Adaptive Quality Guidelines (Recommended for consumer polish)**:
     - **Host Navigation Ownership (When Using Default Non-Immersive Top Bar)**:
       - When \`immersive\` is omitted/\`false\`, the host shell ALREADY renders the top bar with \`[ ‹ Back ]\` (top-left, plus iOS left-edge swipe-back), dynamic title (\`mp.ui.setTitle\`), and the top-right \`[ ··· | ✕ ]\` capsule.
       - **Root page**: call \`mp.ui.setTitle({ title: '<根页标题>' })\` + \`setBackButton({ visible: false })\` and NEVER draw a duplicate web navbar right below the host bar (if you want custom top-left controls instead of the app name, switch to \`immersive: true, scroll_policy: "explicit"\` rather than stacking two top bars).
       - **Secondary / detail pages**: pair the back API strictly (never mix or double-subscribe): if \`display.ui_kit === "arkme-v1"\` (and \`window.arkmeUI\` exists), use \`window.arkmeUI.setBackButton({ visible: true })\` + \`window.arkmeUI.onBack(fn)\` (which handles both native \`nav.back\` and legacy host fallback); otherwise use \`mp.ui.setBackButton({ visible: true })\` + \`mp.onEvent('nav.back', fn)\`. Always sync \`mp.ui.setTitle({ title })\` on both push and pop (restoring the root title on return). **NEVER render an extra in-page back bar or fixed/sticky back row (e.g., \`← 返回\`, \`‹ 返回列表\`, \`Back\`, or duplicate sub-header title bar) at the top of the content area**, and do NOT hardcode a "fallback back row for old hosts" (legacy fallback is handled by \`window.arkmeUI.setBackButton\`). Start secondary pages directly with the primary content card/form; if a compact top toolbar is needed, place ONLY business actions (search/filter/save) and NEVER a back button.
       - **Only 4 exemptions**: (1) the user explicitly requests an in-page back/previous-step button (add \`data-arkme-allow-inline-back\` on that bar/button to opt out of audit warnings); (2) \`display.immersive: true\` custom top-bar apps / fullscreen games & canvases; (3) local close/cancel buttons inside an in-page modal/sheet; (4) desktop wide-screen (\`layout: "responsive"\`, \`>= 768px\`) multi-pane breadcrumbs hidden on mobile widths.
     - **Desktop Wide-Screen Adaptation (\`manifest.display.layout\`)**:
       - For dashboards, ledgers, archives, AI workbenches, notes, or multi-panel tools that benefit from desktop screen space, declare \`"layout": "responsive"\` inside \`manifest.display\` (omit or set \`"compact"\` for mobile-first cards, habit trackers, or portrait mini-games).
       - Design mobile-first (\`375px\`–\`430px\` zero overflow) and progressively expand at \`>= 768px\` / \`>= 1024px\` using standard CSS Grid/Flexbox or optional \`arkme-v1\` primitives (\`.arkme-container\`, \`.arkme-prose\`, \`.arkme-canvas\`, \`.arkme-kpi-grid\`, \`.arkme-grid\`, \`.arkme-split\`, \`.arkme-split-equal\`, \`.arkme-toolbar\`). Avoid \`@container\`, \`:has()\`, and \`@scope\` for iOS 15.5+ compatibility; gate desktop hover styles with \`@media (hover: hover) and (pointer: fine)\`.
       - Read live viewport & host state via \`await mp.device?.getLayout?.()\` / \`await mp.device?.getInfo?.()\` and subscribe to \`mp.onEvent('layout.changed', ...)\` (or CSS \`[data-arkme-host="desktop"]\` / \`[data-arkme-size-class="compact"|"medium"|"expanded"]\`); never reload the page or destroy form state on resize.
     - Keep tap targets ≥ \`44×44px\`, input \`font-size >= 16px\`, safe-area bottom padding (\`env(safe-area-inset-bottom)\`), and lock background scroll while bottom sheets/modals are open.
     - Use \`window.mp?.device?.haptic?.({ style: 'light' | 'medium' | 'success' | 'error' })\` and optional \`window.mp?.audio?.playSfx?.({ preset })\` (Tier 0, no permissions required; desktop preview safely no-ops) with optional chaining for tactile native feedback on check-ins, toggles, and confirmations; prefer optimistic UI updates + skeleton/empty states.
     - NEVER place developer/debug actions (e.g., "测试通知", "手动同步规则", raw debug panels) prominently on the home screen; keep syncing automatic and tuck diagnostics into a secondary settings sheet if needed.
     - For offline-first local-only saves (single-player games, drafts), \`window.mp?.local?.{get,set,remove,listKeys,getMeta,clear}\` provides zero-permission 2 MiB host persistence on mobile (ephemeral in desktop preview); for multi-device synced data use \`mp.storage.*\` or \`mp.collection.*\`.
5. **Bridge & OpenAPI V1 Data Contract**:
   - Always call named literal SDK methods (\`window.mp.data.arrangement.query\`, \`window.mp.storage.get\`, etc.) so static permission extraction aligns with \`manifest.json#permissions\`. NEVER construct method strings dynamically. Note \`mp.ui.*\` methods require NO permission declaration.
   - Arrangements use \`arrangement_uid\`, integer \`version\` (CAS optimistic lock), string status (\`'identified' | 'following' | 'completed' | 'deleted'\`), and millisecond timestamps.
   - Pagination \`limit\`: **1..${ARKME_MINIAPP_LIMITS.maxQueryPageSize}** (default ${ARKME_MINIAPP_LIMITS.defaultQueryPageSize}), cursor field \`page_cursor\` / \`next_page_cursor\`, time filters \`due_start_at\` / \`due_end_at\` / \`updated_start_at\` / \`updated_end_at\`.
   - Batch reads (\`arrangement_uids\`) and batch writes (\`items\`): **1..${ARKME_MINIAPP_LIMITS.maxWriteBatchItems}**.
   - **Per-Item Idempotency & CAS (OpenAPI V1)**:
     - \`create\`: every item in \`items[]\` MUST carry \`item_id\`, unique \`idempotency_key\`, and \`title\` (NEVER put \`idempotency_key\` at the top level).
     - \`update\`: every item MUST carry \`item_id\`, \`arrangement_uid\`, and \`expected_version\`.
     - \`transition\`: every item MUST carry \`item_id\`, \`arrangement_uid\`, \`expected_status\`, and \`target_status\`.
     - \`delete\`: every item MUST carry \`item_id\`, \`arrangement_uid\`, and \`expected_status\` (no extra fields).
   - **Partial-Success Write Results**: batch writes return HTTP 200 with per-item \`{ item_id, status: 'succeeded' | 'rejected', reason?: 'not_found' | 'state_changed' | 'version_changed', arrangement? }\`; ALWAYS inspect each item's \`status\` and \`reason\`.
   - **Rate Limits & Bridge Cap**: write operations are capped at **${ARKME_MINIAPP_LIMITS.writeRatePerMinute} writes/minute** per MiniApp; single bridge messages MUST stay ≤ **${ARKME_MINIAPP_LIMITS.maxBridgePayloadBytes / 1024} KiB**.
   - Every \`delete\` and any \`update\`/\`transition\` with **> ${ARKME_MINIAPP_LIMITS.batchUpdateConfirmThreshold} items** triggers a native confirmation sheet; handle \`confirmation_rejected\` gracefully without crashing.
   - Handle \`version_conflict\` by refreshing via \`query\` / \`batchGet\`; handle \`rate_limited\` by waiting \`meta.retry_after_ms\`; handle \`offline\` with a retry button.
   - Subscribe to \`data.changed\` via \`mp.onEvent('data.changed', ...)\` to refresh arrangements created in the main app.
6. **Private Storage & Structured Collections (No \`localStorage\`)**:
   - iOS WebView uses \`nonPersistent\` storage; NEVER rely on \`localStorage\` or cookies.
   - For lightweight app settings/KV, use \`mp.storage.get\` / \`set\` / \`remove\` / \`listKeys\` (≤ ${ARKME_MINIAPP_LIMITS.maxStorageValueBytes / 1024} KiB per value, ≤ ${ARKME_MINIAPP_LIMITS.maxStorageBatchKeys} keys and ≤ ${ARKME_MINIAPP_LIMITS.maxStorageBatchPayloadBytes / 1024} KiB per batch, ≤ 1 MiB / 500 keys total).
   - For structured multi-device synced datasets (ledgers, habits, book lists, workout logs, single-player game saves), use \`mp.collection.upsert\` / \`delete\` / \`query\` / \`sync\` / \`resync\` (reuses \`storage:private\`, up to 10,000 docs / 20 MiB per app, 32 KiB per doc). Always pass \`expected_version\` (\`0\` for create-only) and per-item \`idempotency_key\`, and call \`mp.collection.resync({ collection })\` when \`sync\` returns \`full_resync_required: true\`.
   - For team-shared structured collections (\`storage:team\`, supports \`default_range: "selected_teams" | "all"\`, coexists with \`team_agent:*\` and \`team_intake:*\`, mutually exclusive with \`room:*\` / \`conversation:*\`), declare optional \`team_storage: { collections: [{ name, write_policy?, delete_policy? }] }\` (≤ 16 collections) in \`manifest.json\` and call \`mp.teamCollection.{upsert,delete,query,sync,resync}\` with a positive \`team_id\`.
   - For Team Intake & Knowledge Hub (\`team_intake:{read,write,manage}\`, \`default_range: "selected_teams" | "all"\`, \`write\`/\`manage\` require \`read\`, coexists with \`storage:team\`, mutually exclusive with \`room:*\` / \`conversation:*\`), call \`mp.data.teamIntake.{query,mutate,manage}\` and use \`mp.ui.openTaskForm({ code })\` (no permission required) to open trusted Jotmo task collection forms.
   - Always handle \`storage_schema_outdated\` and \`version_conflict\` cleanly.
7. **Zero-Payload Share & Image Card Export**:
   - \`mp.ui.shareMiniApp()\` takes NO arguments; never attempt to pass custom text or URLs.
   - \`mp.ui.saveImage({ data_url, filename? })\` accepts a frontend-rendered PNG/JPEG base64 data URL (≤ 200 KiB) and opens the native iOS save/share sheet — ideal for exporting daily recaps, check-in posters, or charts.
8. **Controlled Managed AI (\`ai:complete\`)**:
   - Declare \`{ scope: "ai:complete", required: true, default_range: "created_by_app", reason: "..." }\` to call \`mp.ai.complete({ system?, prompt?, messages?, max_tokens?, temperature?, response_format? })\` (max 16,000 input chars, \`max_tokens\` 1..2048, 10 calls/min, 60 calls/day). Handle \`ai_budget_exceeded\` and \`rate_limited\` gracefully.
9. **Personal Topics, Records & Read-Only People (\`topic:read\`, \`record:read\`, \`record:write\`, \`person:read\`)**:
   - Locked records and private topics are ALWAYS excluded server-side.
   - \`mp.data.topic.list\` / \`resolve\` (\`topic:read\`), \`mp.data.record.query\` / \`search\` / \`batchGet\` (\`record:read\`), \`mp.data.record.create\` (\`record:write\`; each item requires \`item_id\`, \`idempotency_key\`, \`text_content\`, \`send_at\` in Unix ms; > 5 items triggers native confirmation).
   - \`mp.data.person.resolve\` (\`person:read\`, \`default_range: "all"\`): read-only visible people resolution returning \`user_ref\`, \`display_name\`, \`jotmo_id\`, \`relationships\` only (never phone/email PII or full contact dump).
10. **Optional Notifications & Cloud Reminder Schedules (\`notification:send\`)**:
   - **Jiwo MiniApps DO natively support optional notifications and cloud-scheduled reminders** — ALL delivered notifications persist and aggregate in the user's unified **「通知」** conversation and trigger system push notifications even when the MiniApp is closed. **NEVER** tell the user that MiniApps lack notification permission, and **NEVER** misuse \`mp.data.arrangement.*\` as a workaround for MiniApp reminders!
   - **Mandatory Optional Declaration**: When a MiniApp needs notifications/reminders, declare \`{ scope: "notification:send", required: false, default_range: "all", reason: "..." }\` in \`manifest.json#permissions\`. \`required\` MUST be \`false\` (default OFF on install; declining notification permission MUST NEVER block install or core check-in/app flows).
   - **SDK Surface (\`window.mp.notification.*\` + \`window.mp.launchParams\`)**:
     - \`mp.notification.getPermissionStatus()\` (no grant needed) → \`{ status: 'granted' | 'denied', declared: boolean, system_push_enabled: boolean }\`.
     - \`mp.notification.requestPermission({ reason? })\` (ONLY call on explicit user button click like "开启提醒", NEVER auto-prompt on page load!) → opens unforgeable native consent dialog; returns \`{ granted: boolean, status: 'granted' | 'denied', cooldown?: boolean, system_push_enabled: boolean }\`.
     - \`mp.notification.send({ title, body, route?, dedupe_key? })\`: immediate notification (max **${ARKME_MINIAPP_LIMITS.maxHourlyDirectSendsPerApp}/hour**, shared **${ARKME_MINIAPP_LIMITS.maxDailyNotificationsPerApp}/day** quota per MiniApp per user; plain text title ≤ ${ARKME_MINIAPP_LIMITS.maxNotificationTitleChars} chars, body ≤ ${ARKME_MINIAPP_LIMITS.maxNotificationBodyChars} chars, \`route\` starts with \`/\` ≤ ${ARKME_MINIAPP_LIMITS.maxNotificationRouteBytes} bytes).
     - \`mp.notification.schedule.upsert({ rule_key, title, body, route?, enabled?, schedule })\`: cloud reminder rule (max **${ARKME_MINIAPP_LIMITS.maxActiveNotificationRules} active rules** per installation):
       - \`once\`: \`{ kind: 'once', fire_at: <unix_ms> }\` (at least 60s in the future, ≤ 365 days).
       - \`daily\`: \`{ kind: 'daily', times: ['09:00', '14:00'], weekdays?: [1,2,3,4,5], timezone? }\` (1..12 slots, ≥ 30 min gap).
       - \`interval\`: \`{ kind: 'interval', every_minutes: 120, window_start: '09:00', window_end: '21:00', weekdays?: [...], anchor_at?: Date.now(), timezone? }\` (\`every_minutes\` ${ARKME_MINIAPP_LIMITS.minNotificationIntervalMinutes}..${ARKME_MINIAPP_LIMITS.maxNotificationIntervalMinutes}; pass \`anchor_at: Date.now()\` after a check-in to push the next reminder forward cleanly!).
     - \`mp.notification.schedule.list()\` → \`{ rules, daily_sent_today, daily_quota }\`; \`mp.notification.schedule.delete({ rule_key })\` → \`{ deleted }\`; \`mp.notification.history({ limit?, cursor? })\`.
     - Deep link launch context: inspect \`window.mp.launchParams\` (\`notification_uid\`, \`notification_route\`) when opened from a notification card.
   - **Standard Safe Pattern (e.g. Drink-Water / Habit Check-In)**: On startup call \`mp.notification.getPermissionStatus()\` first; ONLY call \`schedule.list()\` or push-forward \`schedule.upsert\` when \`status === 'granted'\`; wrap all notification calls in \`try/catch\` so \`permission_denied\`, \`rate_limited\`, or \`notification_daily_limit_exceeded\` never break core features.
11. **Multiplayer Session Rooms & Generic Realtime Channel (\`room:session\`, \`room:state\`)**:
   - **STRICT ISOLATION RED LINE**: Any MiniApp declaring \`room:session\` or \`room:state\` (\`default_range: "room"\`) may ONLY coexist with \`storage:private\`, \`ai:complete\`, and optional \`activity:write\` (strictly owner-only actions, ZERO opponent private data). It MUST NEVER combine with personal business data (\`record:*\`, \`arrangement:*\`, \`topic:*\`, \`person:read\`, \`chat:read\`, \`recording:read\`, \`call:read\`), \`media:*\`, \`pipeline:run\`, or \`notification:send\`.
   - Declare \`room: { min_seats, max_seats, allow_spectators, allow_open_invite, realtime?, default_seat_labels, milestone_templates }\` in \`manifest.json\`. Milestone template placeholders only allow \`{winner}\`, \`{seat_label}\`, \`{players}\`, \`{stat:<key>}\`.
   - Use \`mp.room.getContext()\` / \`inviteToChat()\` (private/group chat card) / \`shareCurrentRoom()\` (forward existing room card to more chats without creating a new room) / \`createOpenRoom()\` (6-char room code) / \`getSnapshot()\` / \`claimSeat\` / \`leaveSeat\` / \`setReady\` / \`updateStatus({ target_status: 'waiting' | 'playing' | 'finished', expected_room_version })\` / \`host.kick\` / \`host.lock\` / \`emitMilestone\` and \`mp.room.state.{upsert,delete,query,sync}\` with CAS \`expected_version\` + \`mp.onEvent('room.changed', ...)\`.
   - **Phase 2 Realtime Action Games (\`room.realtime: true\`)**: Check \`if (window.mp?.room?.realtime?.connect)\` (show a friendly upgrade hint on older hosts) and use \`mp.room.realtime.{connect,send,disconnect,getStatus}\` + \`mp.onEvent('room.realtime', ...)\` for 20Hz host-authoritative frame relay (WS primary with automatic SSE + HTTP/2 fallback and \`authority_seat\`/\`authority_epoch\` failover). Note: Desktop preview runs lobby/offline mode (\`getContext()\` returns \`in_room: false\`, live multiplayer actions return \`bridge_unsupported\`); full live multiplayer runs in the iOS Arkme client.
12. **Mandatory Default Semantic Activity Telemetry (\`activity:write\` + \`activity_spec\` + \`window.mp.activity.*\`)**:
   - Every non-\`strict_isolated\` MiniApp MUST wire \`activity_semantic_v1\` by default so published builds never trigger "待升级兼容（Arko 操作明细复盘）" warnings in the \`...\` menu and Arko can accurately review real outcomes in \`direct_self\` chats.
   - **Manifest Declaration**:
     - Add optional permission \`{ "scope": "activity:write", "required": false, "default_range": "all", "reason": "..." }\` (MUST be \`required: false\`; platform baseline auto-granted at runtime; write-only for the current user's own namespace; compatible with \`room:*\`, \`conversation:*\`, \`system:*\`, \`net:bff\`, and \`wechat_import:*\`; NEVER add to \`privacy_tier: "strict_isolated"\`).
     - Add \`activity_spec\` in \`manifest.json\`: \`{ "spec_version": 1, "mode": "semantic", "activities": [{ "kind": "game.round", "label": "一局游戏" }], "actions": [{ "kind": "game.move.resolved", "label": "单步操作", "activity_kind": "game.round" }], "metric_agg"?: { ... } }\`.
   - **SDK Surface (\`window.mp.activity\`)**:
     - \`await window.mp.activity.capabilities()\` (permission-free) → \`{ supported: true, version: 2, granted: boolean, paused: boolean }\`.
     - \`await window.mp.activity.begin({ kind, operation_key?, summary?, metrics?, metric_agg?, tags? })\` → \`{ ok, activity_id?, queued, granted, reason? }\` (NEVER put \`0\` placeholder counters in \`begin.metrics\`).
     - \`await window.mp.activity.emit({ activity_id?, action_key?, kind, summary?, duration_ms?, metrics?, metric_agg?, tags? })\` → \`{ ok, queued, seq?, granted, reason? }\` (omit \`activity_id\` for discrete tool actions without a natural end button so timeline & rollups share one real-time path).
     - \`await window.mp.activity.end({ activity_id, status?, summary?, duration_ms?, metrics?, metric_agg?, tags? })\` → \`{ ok, activity_id, queued, total_actions?, granted, reason? }\`.
   - **Mandatory Safety & Compatibility Rules**:
     - Always call through \`window.mp.activity.{begin,emit,end}\` guarded with \`if (window.mp && window.mp.activity && typeof window.mp.activity.emit === 'function')\` (ES5-safe & bundler minifier-safe) and wrap in \`try/catch\` fire-and-forget (NEVER queue/retry locally across global pause).
     - NEVER place secret keys (\`password\`, \`token\`, \`secret\`, \`authorization\`, \`cookie\`, \`api_key\`, \`private_key\`) or raw private text/chat content/phone numbers/opponent data in \`summary\` or \`metrics\`; use fixed templates and compact scalar numbers/booleans/enums only.
     - When \`activity_spec.mode === "semantic"\`, non-comment JS MUST call \`window.mp.activity.{begin,emit,end}\` on real user-triggered/success paths referencing declared kinds (verified statically by \`verify-bundle\`, \`audit\`, and publish time).
13. **Recommended Floating Arko Live Context (\`window.mp.companion.setState\` + \`data-arko-context\` + \`data-arko-ignore\`)**:
   - For multi-view, dashboard, chart, or workflow MiniApps (non-\`strict_isolated\`), call \`window.mp.companion.setState({ view, summary, state })\` on view/filter/chart state updates (atomic replacement; \`view\` ≤ 120, \`summary\` ≤ 400, \`state\` ≤ 24 scalar keys, NO secrets/PII/raw chat text) and call \`window.mp.companion.clearState()\` on reset/unmount. Guard ES5-safely with \`if (window.mp && window.mp.companion && typeof window.mp.companion.setState === 'function')\`.
   - Annotate concise non-PII summary regions with \`data-arko-context="..."\` (≤160 chars, max 4 picked up by the <15ms Layer 1 DOM probe), and mark any private/raw message, contact, email, or credential regions with \`data-arko-ignore\`.
   - **Optional / Recommended Only**: Never blocks publishing and does NOT count toward \`activity_semantic_v1\` pending upgrades. **NEVER** invoke in \`privacy_tier: "strict_isolated"\` MiniApps (host & sandbox block it unconditionally).
14. **Built-In Desktop Experience (NEVER Spin Up Ad-Hoc Local Servers!)**:
   - Arkme Desktop has a built-in sandboxed MiniApp Player with real \`window.mp\` bridge, permission consent UI, high-risk confirmation modal, and live API diagnostic drawer.
   - **NEVER** start an ad-hoc Node/Python/Vite HTTP server (\`http.createServer\`, \`127.0.0.1:xxxxx\`, \`vite preview\`) or export fake \`data.json\` snapshots when the user asks to preview or experience a MiniApp on Desktop.
   - Instead, ALWAYS call \`arkme_miniapp_preview\` (with \`dist_dir\` or \`extension_id\`) or \`arkme_miniapp_publish\`, and instruct the user directly:
     **「已准备好桌面端实时体验，请打开即我桌面端「市集 → 我的」，点击顶部「立即体验」快捷条或该小程序卡片上的「体验」按钮，即可在内置沙箱中自适应宽屏或切换紧凑/宽屏/全屏视图运行真实数据，并按需展开开发预览与接口诊断。」**

## Verification & Self-Heal Loop
When modifying or customizing an existing cloud MiniApp (especially multi-file or large MiniApps delegated from mobile Arko), ALWAYS call \`arkme_miniapp_pull\` first to download and verify the signed bundle into \`.arkme-miniapps/<extension_id>\` without polluting unrelated workspace repos.
After every build, run \`arkme_miniapp_audit\` (with \`auto_fix: true\`) — or \`npm run verify\` / \`arkme_miniapp_verify\` when offline — to check all 8 domains (mobile viewport/overflow/dark-mode contrast, Phase 2 native UI & old-host fallback, \`activity:write\` ledger, \`conversation:mount/state\` collaborative permissions & search payload, \`room:realtime\` authority/spectator guards, \`notification:send\` gesture-only rules, non-persistent storage, and AI budget error handling). Fix all \`error\` items and actionable mobile UX \`warning\` items until \`ok: true\` and zero horizontal overflow before publishing via \`arkme_miniapp_publish\` / \`private\` push.
`
