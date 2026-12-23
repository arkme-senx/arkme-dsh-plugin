# 联系人系统小程序（`system_slug="contacts"`）跨端契约与避坑清单 v1

> 最新编辑时间：2026-12-23 22:01 (UTC+08:00)

本仓为桌面端嵌入式宿主实现，完整契约同步维护于 `jotmo-frontend-web/docs/feature-parity/contacts-miniapp.md`：
- **Phase 1 并行共存**：默认仍展示原版联系人，通过工具栏「体验新版」按钮与「通用设置 → 联系人板块使用新版小程序」双向一键切换，零删除原版代码；待用户验收确认后再推进 Phase 2 裁剪。
- **嵌入式保活宿主页**：`ArkmeContactsMiniAppWorkspace.tsx` 以 `presentation="embedded"` 铺满主区（无弹窗阴影/无手机框/无开发者抽屉），切往对话时 `visibility: hidden` 保活并派发 `lifecycle.pause`/`resume`，切换账号立即销毁旧会话。
- **三环 Ed25519 验签隔离**：`resolveMiniAppTrustedSigningRings` 将 community / official / system 公钥严格隔离，`verifyMiniAppResolutionSignature` 规范 JSON 按顺序包含 `trust_tier` 与 `system_slug`，与 iOS/Go 字节级一致。
- **头像代理与动作桥接**：`mp.data.contacts.query` 经 `proxyTeamAgentResponseAvatars` 代理至隔离 `_media/avatar_*`；`mp.host.dispatchAction` 经受控 `miniapps.desktop.resolve-contacts-target`（校验活跃 `system_slug="contacts"` 会话）打开私聊/群聊/Bot/通话/个人世界/团队世界/团队外联。
