# Arkme即我邮箱（`@arkme.cn`）桌面薄宿主契约 v6

> 最新编辑时间：2026-12-31 07:07 (UTC-08:00)

## 1. 定位与边界
- 与 iOS / Android 100% 对齐，复用同一套 `mail-miniapp` 官方系统小程序（`trust_tier="system"`, `system_slug="mail"`, `scope="system:mail"`, `range="all"`）。
- **桌面端统一走小程序独立新窗口（严禁再在主窗口内覆盖全屏自绘遮罩）**：所有桌面邮箱入口（侧栏「即我邮箱」、顶部快捷 `+ -> 写邮件`、单聊/团队会话输入区 `+ -> 邮件`、设置「即我邮箱」、静态邮件卡片点击 `route="detail"` 与回复按钮 `route="reply"`、以及独立会话窗内触发）统一经 `arkmeMailMiniApp.open(...)` → `arkmeUi.openMiniApp({ systemSlug: 'mail', singleInstance: true, ... })` → `ArkmeMiniAppPlayerHost` → `openMiniAppInWindowOrFallback` 在 Electron 独立 `BrowserWindow`（`?arkmeMiniApp=1`，`ArkmeMiniAppWindow` + `ArkmeMiniAppPlayerModal` + 统一 36px `ArkmeMiniAppWindowHeader`）中打开；老壳（`<= 3.0.44`）/Web 模式优雅回退至统一 `ArkmeMiniAppPlayerModal`（带 `role="dialog"` 与 `-webkit-app-region: no-drag`，并在已打开时支持原位热传 `liveLaunchParams`）。
- **云端安装授权 CAS 同步与 403 漂移自愈**：`desktop-runtime.ts#openCloud` 打开验签通过的 `system:mail`（及 `system:contacts`）云端发布包（`mp-*`）时，若本地尚未完成当前版本/SHA 的授权确认，**必须**先经 `syncVerifiedSystemCloudGrants`（`/api/v1/miniapps/grants/get` + `/api/v1/miniapps/grants/upsert-conditional` CAS，冲突重试 1 次）将 `system:mail` 授权落库至 `jotmo-extension-publish` 并写入本地持久化授权，严禁仅在内存置位 `grantsConfirmed = true` 导致 `runtime/invoke` 返回 HTTP 403 (`grant_not_found`)；运行期 `bridge-dispatch.ts` 遇 `permission_denied` 且云端授权确实缺失/版本漂移时自动单次自愈补齐并重试（业务 403 不重试）。
- **按账号单例复用与实时 `launch.params` 热切换**：`buildMiniAppWindowKey` 对 `systemSlug === 'mail'` 固定生成按账号单例键 `cloud:<accountKey>:system:mail`（不受 `route` / `team_ref` 拆分）；窗口已打开时复用 `bridge.focusExisting` 0ms 唤起聚焦并经 `BroadcastChannel` + `localStorage` 实时投递 `launch.params` 至已运行 iframe，触发 `mail-miniapp` `handleHotRelaunch` 无闪烁切路由。
- 桌面端保留极薄宿主层：`mail-miniapp-controller`、`miniapp-player/mail-system-host-actions`（仅对验签通过的 `trustTier === 'system' && systemSlug === 'mail'` 暴露并执行 9 项邮件宿主动作，其中 `open_chat` / `open_user_world` / `open_team_world` / `open_miniapp` 在独立窗口内经 `publishMiniAppHostEvent` 回主窗 `bindMiniAppWindowMainHost` 执行）、`desktop-runtime` / `sdk-runtime` / `validator` 注册、静态纯文本 `displayKind === 2` 邮件卡片与团队外部邮箱通道。
- **侧边栏「外部来信」统一折叠抽屉与团队文件夹「团队邮箱」入口（v5 新增）**：
  - `src/client/external-mail-folder.ts` + `ArkmeVirtualWorkspace.tsx` 与 iOS 保持 100% 口径对齐：所有未置顶的外部未绑定邮箱会话（`!pinned && (externalMailFolded || directPairKey.startsWith('pending_email:') || sourceKey.startsWith('maile_'))`）统一收纳至单行可展开「外部来信」抽屉（置顶项保留在置顶区且不重复；适配 `all/personal/unread` 筛选、在 `team` 筛选下自动隐藏），保留真实免打扰未读徽标语义并在展开栏内置「打开邮箱」一键唤起 `arkmeMailMiniApp.open({ route: 'home' })`。
  - `TeamWorkspaceDirectory.tsx` 与 `TeamConversationDirectory.tsx` 顶栏新增「团队邮箱」快捷按钮，一键唤起 `arkmeMailMiniApp.open({ route: 'team-settings', team_ref: channel.teamRef })`。

## 2. DO NOTs（安全与体验红线）
- **严禁在主窗口内挂载无规范标题栏的 `position: fixed; inset: 0` 全屏自绘邮箱遮罩**（历史 `ArkmeMailMiniAppWorkspace` 已移除；防止与 macOS 红绿灯重叠或被 `#arkme-mac-window-drag-region` 吞掉关闭点击导致困死主界面）。
- 严禁在聊天流中直接解析或渲染第三方 HTML 邮件。
- 严禁在 `about:` / `data:` / `blob:` 子 iframe 注入 `window.mp`；宿主 `iframe` 锁定 `sandbox="allow-scripts allow-forms allow-downloads"`（严禁 `allow-same-origin`），`postMessage` 必须校验 `event.source === iframeRef.current.contentWindow`。
- 严禁放开社区小程序或 `system:contacts` 调用 `mp.data.mail.{query,mutate}` 或邮件专属 `mp.host.dispatchAction` 动作，也严禁 `system:mail` 调用 `mp.data.contacts.*`。

## 3. 源码锚点（arkme-dsh-plugin）
- `src/miniapps/desktop-runtime.ts`
- `src/miniapps/sdk-runtime.ts`
- `src/miniapps/validator.ts`
- `src/mail-card-metadata.ts`
- `src/client/external-mail-folder.ts`
- `src/client/ArkmeVirtualWorkspace.tsx`
- `src/client/TeamWorkspaceDirectory.tsx`
- `src/client/TeamConversationDirectory.tsx`
- `src/client/mail-miniapp-controller.ts`
- `src/client/miniapp-window.ts`
- `src/client/ArkmeMiniAppPlayerModal.tsx`
- `src/client/ArkmeMiniAppPlayerHost.tsx`
- `src/client/miniapp-player/miniapp-player-bridge.ts`
- `src/client/miniapp-player/mail-system-host-actions.ts`
