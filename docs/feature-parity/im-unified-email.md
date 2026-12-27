# Arkme即我邮箱（`@arkme.cn`）桌面薄宿主契约 v3

> 最新编辑时间：2026-12-27 10:05 (UTC-08:00)

## 1. 定位与边界
- 与 iOS / Android 100% 对齐，复用同一套 `mail-miniapp` 官方系统小程序（`trust_tier="system"`, `system_slug="mail"`, `scope="system:mail"`, `range="all"`）。
- 桌面端只保留极薄宿主层：`ArkmeMailMiniAppWorkspace`、`desktop-runtime` / `sdk-runtime` / `validator` 注册、静态纯文本 `displayKind === 2` 邮件卡片（单击开 `route="detail"`，回复按钮开 `route="reply"`，覆盖个人私聊、外部邮箱单侧会话与团队消息通道）、团队外部邮箱新对话（`TeamAppService` 解码 `external_email`/`external_name`/`can_send_team_mail`/`isExternalEmail` 与顶层/合成 `mail_card`，`TeamMessagingPanel` 渲染信封头像、「外部邮箱」标签、邮件回复栏或只读权限条，且 `TeamConversationMessage` 按 `message.side === conversationSide` 修正成员自发本团队邮件的左右对齐）、以及顶部快捷 `+ -> 写邮件`、单聊与团队会话输入区 `+ -> 邮件`、侧栏「即我邮箱」、设置「即我邮箱」入口。

## 2. DO NOTs（安全红线）
- 严禁在聊天流中直接解析或渲染第三方 HTML 邮件。
- 严禁在 `about:` / `data:` / `blob:` 子 iframe 注入 `window.mp`；宿主 `iframe` 锁定 `sandbox="allow-scripts allow-forms allow-modals"`（无 `allow-same-origin`），`postMessage` 必须校验 `event.source === iframeRef.current.contentWindow`。
- 严禁放开社区小程序或 `system:contacts` 调用 `mp.data.mail.{query,mutate}`，也严禁 `system:mail` 调用 `mp.data.contacts.*`。

## 3. 源码锚点（arkme-dsh-plugin）
- `src/miniapps/desktop-runtime.ts`
- `src/miniapps/sdk-runtime.ts`
- `src/miniapps/validator.ts`
- `src/mail-card-metadata.ts`
- `src/client/mail-miniapp-controller.ts`
- `src/client/ArkmeMailMiniAppWorkspace.tsx`
