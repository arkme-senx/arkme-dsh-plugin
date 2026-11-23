import { ARKME_MINIAPP_LIMITS } from './types.js'

/**
 * Built-in Arko constraint Skill for generating Arkme MiniApps (`T-P1-13`).
 * Guarantees AI-generated code obeys offline zero-network CSP, OpenAPI V1 bounds,
 * `arkme.theme.v1` CSS tokens, static `mp.*` permission alignment, and `verify-bundle`.
 */
export const ARKME_MINIAPP_ARKO_SKILL_MD = `# Arkme MiniApp Development Skill (Arko Constraints v1)

You are building an offline HTML5 MiniApp for the **即我 (Arkme)** iOS platform (\`arkme-miniapp\`).

## Non-Negotiable Security & Runtime Rules
1. **100% Offline Zero-Network Sandbox**:
   - The iOS container blocks ALL \`http(s)\` / \`ws(s)\` / WebRTC / \`sendBeacon\` / external \`src\` / \`href\` / CSS \`url()\`.
   - NEVER call \`fetch("https://...")\`, \`XMLHttpRequest\`, \`WebSocket\`, \`eval\`, or \`new Function\`.
   - Relative \`fetch("./assets/data.json")\` inside your own package IS allowed.
2. **Strict CSP (No Inline Scripts, No Bundled Fonts)**:
   - \`index.html\` MUST NOT contain inline \`<script>\`, inline \`on*=\` handlers, or \`dns-prefetch\`/\`preconnect\`.
   - NEVER bundle \`.ttf\` / \`.otf\` / \`.woff\` / \`.woff2\` / \`.wasm\`. Use system fonts only.
   - Total ZIP archive MUST be ≤ ${ARKME_MINIAPP_LIMITS.maxArchiveBytes / (1024 * 1024)} MiB; extracted total ≤ ${ARKME_MINIAPP_LIMITS.maxExtractedBytes / (1024 * 1024)} MiB; ≤ ${ARKME_MINIAPP_LIMITS.maxExtractedFiles} files.
   - SVG files MUST NOT contain \`<script>\`, \`<foreignObject>\`, \`on*=\`, \`javascript:\`, or external \`href\`/\`url()\`.
3. **Server-Allocated Authoritative ID**:
   - \`manifest.json\` MUST NOT include \`id\` or \`extension_id\`.
   - \`allowed_external_urls\` MUST be \`[]\`.
4. **Native Theme Integration (\`arkme.theme.v1\`)**:
   - Style surfaces and text using injected CSS variables:
     \`--arkme-page\`, \`--arkme-surface\`, \`--arkme-primary-text\`, \`--arkme-secondary-text\`, \`--arkme-tertiary-text\`, \`--arkme-chip\`, \`--arkme-border\`, \`--arkme-accent\`, \`--arkme-corner-radius\`.
5. **Bridge & OpenAPI V1 Data Contract**:
   - Always call named literal SDK methods (\`window.mp.data.arrangement.query\`, \`window.mp.storage.get\`, etc.) so static permission extraction aligns with \`manifest.json#permissions\`. NEVER construct method strings dynamically.
   - Arrangements use \`arrangement_uid\`, integer \`version\` (CAS optimistic lock), string status (\`'identified' | 'following' | 'completed' | 'deleted'\`), and millisecond timestamps.
   - Pagination \`limit\`: **1..${ARKME_MINIAPP_LIMITS.maxQueryPageSize}** (default ${ARKME_MINIAPP_LIMITS.defaultQueryPageSize}). Batch writes/reads: **1..${ARKME_MINIAPP_LIMITS.maxWriteBatchItems}**.
   - Every \`create\` MUST supply a unique \`idempotency_key\`.
   - Every \`delete\` and any \`update\`/\`transition\` with **> ${ARKME_MINIAPP_LIMITS.batchUpdateConfirmThreshold} items** triggers a native confirmation sheet; handle \`confirmation_rejected\` gracefully without crashing.
   - Handle \`version_conflict\` by refreshing via \`query\` / \`batchGet\`; handle \`rate_limited\` by waiting \`meta.retry_after_ms\`; handle \`offline\` with a retry button.
   - Subscribe to \`data.changed\` via \`mp.onEvent('data.changed', ...)\` to refresh arrangements created in the main app.
6. **Private Storage (No \`localStorage\`)**:
   - iOS WebView uses \`nonPersistent\` storage; NEVER rely on \`localStorage\` or cookies.
   - Persist state via \`mp.storage.get\` / \`set\` / \`remove\` / \`listKeys\` (≤ ${ARKME_MINIAPP_LIMITS.maxStorageValueBytes / 1024} KiB per value, ≤ ${ARKME_MINIAPP_LIMITS.maxStorageBatchKeys} keys and ≤ ${ARKME_MINIAPP_LIMITS.maxStorageBatchPayloadBytes / 1024} KiB per batch, ≤ 1 MiB / 500 keys total).
   - Always handle \`storage_schema_outdated\` cleanly.
7. **Zero-Payload Share**:
   - \`mp.ui.shareMiniApp()\` takes NO arguments; never attempt to pass custom text or URLs.

## Verification & Self-Heal Loop
After every build, run \`npm run verify\` (\`verify-bundle\`). Fix every reported error code until \`ok: true\` before publishing via \`private\` push.
`
