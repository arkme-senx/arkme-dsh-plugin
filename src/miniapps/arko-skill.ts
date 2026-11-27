import { ARKME_MINIAPP_LIMITS } from './types.js'

/**
 * Built-in Arko constraint Skill for generating Arkme MiniApps (MiniApp 2.0 / Stage 4).
 * Guarantees AI-generated code obeys offline zero-network CSP, OpenAPI V1 bounds,
 * `arkme.theme.v1` CSS tokens, static `mp.*` permission alignment, `manifest.json` v2
 * `ai` slots & declarative `pipelines[]`, dual-track semantic vectors, and `verify-bundle`.
 */
export const ARKME_MINIAPP_ARKO_SKILL_MD = `# Arkme MiniApp Development Skill (Arko Constraints v2 — MiniApp 2.0)

You are building an offline HTML5 MiniApp for the **即我 (Arkme)** platform (\`arkme-miniapp\`, \`format_version: 1 | 2\`).

## Non-Negotiable Security & Runtime Rules
1. **100% Offline Zero-Network Sandbox**:
   - The container blocks ALL \`http(s)\` / \`ws(s)\` / WebRTC / \`sendBeacon\` / external \`src\` / \`href\` / CSS \`url()\`.
   - NEVER call \`fetch("https://...")\`, \`XMLHttpRequest\`, \`WebSocket\`, \`eval\`, or \`new Function\`.
   - Relative \`fetch("./assets/data.json")\` inside your own package IS allowed.
   - All AI completions, vector embeddings, personal data reads, and background pipelines run through Arkme's own controlled backend — user data NEVER flows back to the developer.
2. **Strict CSP (No Inline Scripts, No Bundled Fonts)**:
   - \`index.html\` MUST NOT contain inline \`<script>\`, inline \`on*=\` handlers, or \`dns-prefetch\`/\`preconnect\`.
   - NEVER bundle \`.ttf\` / \`.otf\` / \`.woff\` / \`.woff2\` / \`.wasm\`. Use system fonts only.
   - Total ZIP archive MUST be ≤ ${ARKME_MINIAPP_LIMITS.maxArchiveBytes / (1024 * 1024)} MiB; extracted total ≤ ${ARKME_MINIAPP_LIMITS.maxExtractedBytes / (1024 * 1024)} MiB; ≤ ${ARKME_MINIAPP_LIMITS.maxExtractedFiles} files; ≤ ${ARKME_MINIAPP_LIMITS.maxPermissions} permissions.
   - SVG files MUST NOT contain \`<script>\`, \`<foreignObject>\`, \`<animate>\`, \`@import\`, \`on*=\`, \`javascript:\`, or external \`href\`/\`url()\`.
3. **Server-Allocated Authoritative ID & Manifest v2**:
   - \`manifest.json\` MUST NOT include \`id\` or \`extension_id\`.
   - \`allowed_external_urls\` MUST be \`[]\`.
   - Use \`"format_version": 2\` whenever declaring \`ai\` capability slots or \`pipelines[]\` (fully backward-compatible with \`format_version: 1\`).
4. **Native Theme Integration (\`arkme.theme.v1\`)**:
   - Style surfaces and text using injected CSS variables:
     \`--arkme-page\`, \`--arkme-surface\`, \`--arkme-primary-text\`, \`--arkme-secondary-text\`, \`--arkme-tertiary-text\`, \`--arkme-chip\`, \`--arkme-border\`, \`--arkme-accent\`, \`--arkme-corner-radius\`.
5. **Bridge & OpenAPI V1 Data Contract**:
   - Always call named literal SDK methods (\`window.mp.data.arrangement.query\`, \`window.mp.storage.get\`, \`window.mp.collection.vectorSearch\`, \`window.mp.pipeline.trigger\`, etc.) so static permission extraction aligns with \`manifest.json#permissions\`. NEVER construct method strings dynamically. Note \`mp.ui.*\` methods (including \`mp.ui.openEvidence\`) require NO permission declaration.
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
   - Every \`delete\`, any \`update\`/\`transition\`/\`record.create\` with **> ${ARKME_MINIAPP_LIMITS.batchUpdateConfirmThreshold} items**, and every \`mp.pipeline.trigger\` historical backfill triggers a native confirmation sheet; handle \`confirmation_rejected\` gracefully without crashing.
   - Handle \`version_conflict\` by refreshing via \`query\` / \`batchGet\`; handle \`rate_limited\` by waiting \`meta.retry_after_ms\`; handle \`offline\` with a retry button.
   - Subscribe to \`data.changed\`, \`ai.stream.chunk\`, and \`pipeline.progress\` via \`mp.onEvent(...)\`.
6. **Private Storage, Collections & Managed Vector Search (Track B — No \`localStorage\`)**:
   - iOS WebView uses \`nonPersistent\` storage; NEVER rely on \`localStorage\` or cookies.
   - For lightweight app settings/KV, use \`mp.storage.get\` / \`set\` / \`remove\` / \`listKeys\` (≤ ${ARKME_MINIAPP_LIMITS.maxStorageValueBytes / 1024} KiB per value, ≤ ${ARKME_MINIAPP_LIMITS.maxStorageBatchKeys} keys and ≤ ${ARKME_MINIAPP_LIMITS.maxStorageBatchPayloadBytes / 1024} KiB per batch, ≤ 1 MiB / 500 keys total).
   - For structured multi-device synced datasets & AI insight stores (profiles, anniversaries, entity memory, ledgers), use \`mp.collection.upsert\` / \`delete\` / \`query\` / \`sync\` / \`resync\` / \`vectorSearch\` (reuses \`storage:private\`, up to 10,000 docs / 20 MiB per app, 32 KiB per doc).
   - **Track B Managed Vector Index**: pass optional \`vector_text\` (≤ ${ARKME_MINIAPP_LIMITS.maxVectorTextChars} chars) in \`mp.collection.upsert\` items so the server automatically embeds (1024-dim) and stores compressed vectors; call \`mp.collection.vectorSearch({ collection, query_text?, query_vector_b64?, tags?, limit?, min_score? })\` for namespace-isolated exact cosine similarity retrieval and entity deduplication/merging.
   - Always pass \`expected_version\` (\`0\` for create-only) and per-item \`idempotency_key\`, and call \`mp.collection.resync({ collection })\` when \`sync\` returns \`full_resync_required: true\`.
7. **Unified Multi-Slot AI Gateway (\`ai.required_slots\`, \`mp.ai.complete\`, \`mp.ai.embed\`)**:
   - Declare needed slots in \`manifest.json\`:
     \`\`\`json
     "ai": {
       "required_slots": ["text.fast", "text.reasoning", "embedding"],
       "optional_slots": ["multimodal.understand"]
     }
     \`\`\`
     Valid slots: \`text.fast\`, \`text.balanced\`, \`text.reasoning\`, \`embedding\`, \`multimodal.understand\`, \`image.gen\`, \`speech.tts\`, \`music.gen\`, \`video.gen\`.
   - Zero-tool isolation is always enforced server-side (\`tools: []\`, \`enable_search: false\`); routing inherits the installer's ModelHub slot preferences (BYOK or official points) and per-MiniApp overrides.
   - \`mp.ai.complete({ slot?, system?, prompt?, messages?, max_tokens?, temperature?, response_format?, response_schema?, stream?, attachments? })\`:
     - Text slots (\`text.fast\` / \`text.balanced\` / \`text.reasoning\`) require \`ai:complete\` (≤ 64k input chars, ≤ 128k for \`text.reasoning\`, \`max_tokens\` ≤ 8,192).
     - Multimodal (\`slot: "multimodal.understand"\` or non-empty \`attachments\`) requires \`ai:multimodal\`.
     - Prefer \`response_format: "json_schema"\` + \`response_schema\` for strict structured extraction.
     - Always handle \`ai_slot_unconfigured\`, \`ai_budget_exceeded\`, and \`rate_limited\` cleanly (guide user to configure the slot in ModelHub settings on \`ai_slot_unconfigured\`).
   - \`mp.ai.embed({ texts, encoding? })\` requires \`ai:embed\` (1..${ARKME_MINIAPP_LIMITS.maxEmbedTexts} texts, 1024 dims, \`float32\` or \`base64_f32\`).
8. **Full Read-Only Personal Data Sources & Track A Semantic Recall**:
   - Locked/hidden/deleted items and private topics are ALWAYS excluded server-side (\`B-TOPIC-01\`).
   - Topics, Records & People: \`mp.data.topic.{list, resolve}\` (\`topic:read\`), \`mp.data.record.{query, search, batchGet}\` (\`record:read\`), \`mp.data.record.create\` (\`record:write\`), \`mp.data.person.resolve\` (\`person:read\`, \`default_range: "all"\`).
   - **Recordings (\`recording:read\`, \`default_range: "all"\`)**: \`mp.data.recording.{query, batchGet, transcript, summaries, summaryRead, resolveSpeakers}\`.
   - **Calls (\`call:read\`, \`default_range: "all"\`)**: \`mp.data.call.{query, batchGet, transcript}\`.
   - **Chats (\`chat:read\`, \`default_range: "selected_chats" | "direct_only" | "group_only" | "all"\`)**: \`mp.data.chat.{listConversations, queryConversations, resolveConversations, queryMessages, searchMessages, batchGetMessages, readContext, listMembers, listMessageSources, readMessageChanges, readMessageContent}\`. For public MiniApps, prefer \`default_range: "selected_chats"\`; recalled/deleted/locked messages and phone/email PII are stripped server-side. Never assume \`chat:write\` (strictly read-only).
   - **Track A Cross-Source Semantic Search**: \`mp.data.semantic.search({ query, sources: ['record', 'recording', 'chat'], limit?, start_at?, end_at?, min_score? })\` recalls across authorized native personal sources with Owner-layer privacy filtering (every source in \`sources\` MUST have its matching \`*:read\` scope declared).
9. **Read-Only Evidence Deep-Link (\`mp.ui.openEvidence\`) & Export**:
   - Every AI-extracted insight should store source evidence references and let users tap straight back to the original source via \`mp.ui.openEvidence({ kind, uid, sub_anchor? })\`, where \`kind\` is \`'record' | 'recording' | 'call' | 'chat_message' | 'arrangement'\` (e.g. \`sub_anchor: "t=124000"\` for a recording timestamp or \`"seq=42"\` for a chat message).
   - \`mp.ui.shareMiniApp()\` takes NO arguments; \`mp.ui.saveImage({ data_url, filename? })\` exports rendered recap/poster cards (≤ 200 KiB).
10. **Declarative Managed Background Pipelines (\`pipelines[]\` in \`manifest.json\` v2)**:
    - When building AI-native personal insight apps (e.g. **Anniversary Radar / 纪念日雷达** or **Personal Dimension Profile / 个人维度档案**), declare deterministic JSON DAG pipelines in \`manifest.json\` instead of scraping everything on the UI thread!
    - **Hard Rules**:
      - Requires \`format_version: 2\` plus BOTH \`pipeline:run\` (\`default_range: "all"\`) and \`storage:private\` in \`permissions\`.
      - Max **${ARKME_MINIAPP_LIMITS.maxPipelines} pipelines**, each with **1..${ARKME_MINIAPP_LIMITS.maxPipelineTriggers} triggers** (\`manual_backfill\`, \`on_data_change\` with \`debounce_minutes\` in \`5..120\`, \`schedule\` with **daily/weekly cron ONLY** — NEVER per-minute or per-hour crons!) and **1..${ARKME_MINIAPP_LIMITS.maxPipelineSteps} acyclic steps**.
      - Allowed step \`kind\` primitives (6 only): \`fetch_source\`, \`semantic_recall\`, \`llm_extract\`, \`llm_reduce\`, \`collection_write\`, \`notify\`.
      - Every \`system_prompt\` / \`user_prompt_template\` ≤ ${ARKME_MINIAPP_LIMITS.maxPipelinePromptChars} chars; \`fetch_source.sources\` MUST be a subset of declared read permissions; no arbitrary scripts or cycles.
      - Control & observe from UI via \`mp.pipeline.list()\` (no params -> \`{ pipelines: [{ pipeline_id, name?, state, latest_run? }] }\`), \`mp.pipeline.trigger({ pipeline_id, mode?, range_days?, reset_watermark?, async?: true, idempotency_key? })\` (\`-> { run }\`; NEVER pass \`lookback_days\`, \`trigger_kind\`, or \`force\`), \`mp.pipeline.cancel({ pipeline_id?, run_id? })\` (\`-> { run }\`), \`mp.pipeline.getStatus({ pipeline_id?, run_id?, limit? })\` (\`-> { run?, state?, runs? }\`), and \`mp.onEvent('pipeline.progress', ...)\`; handle \`pipeline_busy\` and \`pipeline_paused\` cleanly.
    - **Reference Pattern — Anniversary Radar / Personal Dimension Profile (\`manifest.json\` v2)**:
      \`\`\`json
      {
        "format": "arkme-miniapp",
        "format_version": 2,
        "ai": {
          "required_slots": ["text.fast", "text.reasoning", "embedding"]
        },
        "permissions": [
          { "scope": "storage:private", "required": true, "reason": "保存沉淀的纪念日与维度档案并建立向量索引" },
          { "scope": "pipeline:run", "required": true, "default_range": "all", "reason": "后台增量提取并更新个人洞察" },
          { "scope": "record:read", "required": true, "default_range": "all", "reason": "读取快记线索" },
          { "scope": "recording:read", "required": false, "default_range": "all", "reason": "读取录音转写线索" },
          { "scope": "chat:read", "required": false, "default_range": "selected_chats", "reason": "读取选定会话中的纪念日与事件线索" },
          { "scope": "ai:complete", "required": true, "default_range": "all", "reason": "在前端执行即时补全与追问" },
          { "scope": "ai:embed", "required": true, "default_range": "all", "reason": "对私有集合条目建立向量索引并执行相似度检索" }
        ],
        "pipelines": [
          {
            "id": "anniversary_radar",
            "name": "纪念日与个人维度增量雷达",
            "description": "每日增量与历史回溯提取纪念日/个人维度，并用向量去重合并",
            "triggers": [
              { "type": "manual_backfill", "default_range_days": 180 },
              { "type": "on_data_change", "sources": ["record", "recording", "chat"], "debounce_minutes": 15 },
              { "type": "schedule", "cron": "0 9 * * *", "timezone": "Asia/Shanghai" }
            ],
            "steps": [
              { "id": "fetch", "kind": "fetch_source", "sources": ["record", "recording", "chat"], "limit": 50 },
              { "id": "extract", "kind": "llm_extract", "depends_on": ["fetch"], "slot": "text.fast", "system_prompt": "从个人记录中提取纪念日或个人维度事实，附带 evidence_kind 与 evidence_uid。", "user_prompt_template": "{{steps.fetch.items}}" },
              { "id": "recall", "kind": "semantic_recall", "depends_on": ["extract"], "collection": "dimensions", "top_k": 5, "min_score": 0.72 },
              { "id": "merge", "kind": "llm_reduce", "depends_on": ["extract", "recall"], "slot": "text.reasoning", "system_prompt": "将新线索与已有档案去重合并，保留全部原始证据引用。", "user_prompt_template": "{{steps.extract.output}}\\n{{steps.recall.items}}" },
              { "id": "save", "kind": "collection_write", "depends_on": ["merge"], "collection": "dimensions", "vector_text_template": "{{item.title}} {{item.summary}}" }
            ]
          }
        ]
      }
      \`\`\`
11. **Built-In Desktop Experience (NEVER Spin Up Ad-Hoc Local Servers!)**:
    - Arkme Desktop has a built-in sandboxed MiniApp Player with real \`window.mp\` bridge, permission consent UI, high-risk confirmation modal (including pipeline backfill confirmation), and live API diagnostic drawer.
    - **NEVER** start an ad-hoc Node/Python/Vite HTTP server (\`http.createServer\`, \`127.0.0.1:xxxxx\`, \`vite preview\`) or export fake \`data.json\` snapshots when the user asks to preview or experience a MiniApp on Desktop.
    - Instead, ALWAYS call \`arkme_miniapp_preview\` (with \`dist_dir\` or \`extension_id\`) or \`arkme_miniapp_publish\`, and instruct the user directly:
      **「已准备好桌面端实时体验，请打开即我桌面端「市集 → 我的」，点击顶部「立即体验」快捷条或该小程序卡片上的「体验」按钮，即可在内置手机沙箱中确认权限、运行真实数据并展开底部「接口诊断」面板排查任何接口问题。」**

## Verification & Self-Heal Loop
After every build, run \`npm run verify\` (\`verify-bundle\`). Fix every reported error code until \`ok: true\` before publishing via \`private\` push.
`
