# 跨端功能契约：外部高能力 Agent 制作即我小程序 CLI/SDK 与标准 Skill（`@senguoyun/jotmo-miniapp`） v6

> 最新编辑时间：2026-12-23 15:42 (UTC-08:00)
> 状态：`v6 补齐特定会话上下文深链（page_deeplink_template + launchParams 冷热双监听 + 保留键禁令 + bind_agent_conversation_deeplink）标准 Skill 指引` ｜ 基准分支：`dev` ｜ 配套仓：`jotmo-frontend-ios` · `jotmo-extension-publish` · `jotmo-camellia` · `jotmo-intelligent` · `jotmo-openapi`

---

## 1. 产品拍板与明确禁止项（DO NOTs）

- **[DO NOT — 严禁引入 Cordis / DSH 内部运行时依赖]** `@senguoyun/jotmo-miniapp` 位于公开仓 `packages/jotmo-miniapp/`，通过 `scripts/build-miniapp-cli.mjs` 从 `src/miniapps/` 独立打包，必须保持 **`dependencies: {}`（零运行时外部依赖，仅内联 `semver`）**，供无即我内部代码库的普通用户与外部 Agent 直接 `npx` 运行。
- **[DO NOT — 严禁使用全权 `app-scan-login` JWT 或对预签名 PUT 发送认证头]** CLI 登录强制走 `https://openapi.jotmo.cc` 标准 OAuth 2.1 + PKCE + 动态客户端注册（`client_name: "Jotmo MiniApp CLI"`、`scope: "miniapps:author"`）或 `JOTMO_API_KEY`，经 Stateless Streamable HTTP `POST /mcp` 调用 9 个小程序工具 + `get_current_user_profile`；向对象存储 `artifact_upload.url` 执行 `PUT` 时严格剥离任何 `Authorization` 头。
- **[DO NOT — 严禁 `init` 静默覆盖已有工程文件]** `jotmo-miniapp init` 写入前必须全量扫描冲突文件，默认拒绝覆盖；仅显式传入 `--force` 才允许覆盖。
- **[DO NOT — 严禁降级 Manifest v2 或错配权限范围]** `buildServerContractManifest` 必须完整保留 `format_version: 1 | 2`、`age_rating`、`ai`、`pipelines` 与 `display`（含 `allow_zoom` / `horizontal_scroll` / `allow_selection` 逃生舱）；按 `isValidMiniAppGrantRangeForScope` / `defaultMiniAppGrantRangeForScope` 精确校验与补齐每项权限的 `default_range`（`chat:read` 默认 `selected_chats`；`recording:read`/`call:read`/`person:read`/`ai:embed`/`ai:multimodal`/`ai:media_gen`/`pipeline:run`/`notification:send` 仅允许 `all`；`permissions` 上限 24 项）。
- **[DO NOT — 移动端体验告警一律非阻断，不得限制高级作者]** `verifyMiniAppDirectory` 新增的移动端体验建议（`mobile_viewport_missing` / `mobile_viewport_fit_cover` / `mobile_input_font_too_small` / `mobile_fixed_wide_body`）必须作为 `warnings` 输出，严禁升级为阻断发布的 `errors`；且桌面预览默认注入与 iOS 对齐的 `@layer arkme-baseline` 零特异度基线 CSS（无 `!important`），高级作者可随时用普通或 `@layer` CSS 与 `display.{horizontal_scroll,allow_selection,allow_zoom}` 全量覆盖。

---

## 2. 关键交互、类型导出与模板对齐口径

- **CLI 子命令**：`init [--template zero-build|react-vite] [--force]`、`verify [--fix]`、`pack [--out] [--fix]`、`login [--no-open]`、`logout`、`whoami`、`contract`、`list`、`publish [--id] [--channel stable|draft] [--from mp-...@ver] [--fix]`、`skill print|install`。
  - 布尔标志（`--fix`/`--json`/`--no-open`/`--force`/`--help`/`-h`）严禁吞掉后续位置参数。
  - `login --no-open --json` 必须始终将授权链接输出至 `stderr`，同时保持 `stdout` 为纯净 JSON。
- **并发刷新与无头环境容错**：`JotmoMiniAppOpenAPIClient` 对单次轮换的 `refresh_token` 采用实例内共享 Promise + 凭证文件独占锁（`auth.json.lock`）+ 锁内重读 + 临时文件原子替换；拉起浏览器子进程挂载 `error` 监听器，缺失 `xdg-open`/`open` 时不崩溃。
- **包导出契约（`packages/jotmo-miniapp/package.json`）**：根入口 `.` 同时导出 `types: "./dist/index.d.mts"` 与 `default: "./dist/index.mjs"`；浏览器端 `window.mp` 类型独立经 `./sdk`（`./dist/sdk.d.ts`）导出；标准 Agent Skill 经 `./skill`（`./SKILL.md`）导出。

---

## 3. 本仓核心源码锚点（首行均挂 `PARITY_SPEC:`）

- `src/miniapps/cli.ts`（独立 CLI 入口、布尔参数解析、发布成功打印 `page_deeplink_template`、零构建模板、防覆盖 `init` 与 `skill install`）
- `src/miniapps/openapi-client.ts`（OAuth 2.1 PKCE、并发刷新锁、Streamable HTTP `/mcp` 与预签名 PUT 隔离）
- `src/miniapps/external-skill.ts`（标准外部 Agent `SKILL.md`，覆盖完整权限能力域、对话底部挂载范式、以及 Section 3 特定页面/远程开工会话上下文深链直达范式：`extshare_*#miniapp` 公共链接 vs `/app/miniapp/<id>?page=...` 会话深链、`window.mp.launchParams` + `launch.params` 冷热双监听、禁用 `session_id`/`token`/`team_id` 保留键与 `bind_agent_conversation_deeplink` MCP 工具）
- `src/miniapps/types.ts`、`src/miniapps/validator.ts`、`src/miniapps/publisher.ts`、`src/miniapps/self-heal.ts`、`src/miniapps/template.ts`（与服务端 Wave A / Stage 4 / Phase 1 Room 单一事实源对齐）
- `.github/workflows/publish-miniapp-cli.yml`（`@senguoyun/jotmo-miniapp` 独立 GitHub Actions OIDC Trusted Publishing 发版工作流，仅 `master` 放行正式发布并复用 `.github/scripts/wait-for-npm-release.mjs` 回读 provenance）

---

## 4. 实测与交叉评审已踩坑清单（Gotchas）

1. **零构建模板桥接存储契约**：`window.mp.storage.set` 接收 `items: Record<string, string>`，而 `mp.storage.get` 返回 `{ items: Record<string, string | null> }`，切勿写成数组或读取 `res.values`。
2. **`mp.ai.complete` 多模态权限静态识别**：宿主多模态能力经 `mp.ai.complete({ slot: "multimodal.understand", attachments: [...] })` 触发，静态提取须按顶层参数区分 `ai:multimodal` 与 `ai:complete`（空 `attachments: []` 归 `ai:complete`）。
3. **`react-vite` 模板内嵌 `scripts/verify-bundle.mjs` 同步**：须与官方 CLI 保持相同的 12 MiB / 15 后缀 / `format_version: 1 | 2` / 24 权限 / 按 scope 范围校验与多模态识别规则，避免 `npm run verify` 与 `jotmo-miniapp verify` 结论矛盾。
4. **`tsdown` 独立构建须传 `config: false`**：防止继承根目录 `tsdown.config.ts` 的旧版 `noExternal` 选项导致与 `deps.alwaysBundle` 冲突。

---

## 5. 最小回归验收清单

- [ ] `pnpm run typecheck && npx vitest run tests/miniapps/ tests/service-architecture.test.ts` 全绿。
- [ ] `pnpm run build:miniapp-cli` 产出 `dist/{cli.mjs,index.mjs,index.d.mts,sdk.d.ts}` 与 `SKILL.md`，`npm pack --dry-run` 确认零运行时依赖且包外 TypeScript 消费类型检查通过。
- [ ] 在空 `/tmp` 工作目录（无任何即我内部代码）跑通 `init -> verify --fix -> pack -> login (miniapps:author) -> publish -> list` 真实三端联调闭环。
