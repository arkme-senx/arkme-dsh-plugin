# 侧边栏「微信导入」历史对话入口与只读时间线契约（已下线） v3

> 最新编辑时间：2026-12-25 01:28 (UTC+08:00)

## 1. 下线决议与 DO NOTs
- **已下线（2026-12-25）**：因官方「微信聊天记录导入」小程序（`bridge 2.5.0`）已在桌面端与原生 iOS 上线，对话列表/侧边栏处的原生「微信导入」入口卡片、二级会话目录、只读对话阅读器、专属 `host-api` RPC（`wechat.query`）、置顶白名单键（`wechat_import`）及对应图标/Store/格式化工具已彻底清理移除。
- **DO NOT 恢复侧边栏入口**：任何端（桌面端 / iOS / Android / HarmonyOS）严禁再在对话列表/侧边栏新增或恢复原生「微信导入」入口、二级目录或后台探测轮询；历史微信记录阅读统一收口到官方导入小程序。

## 2. 仍保留的底层能力（见 `miniapp-chat-import-privacy.md`）
- 底层 `WechatService.queryUi`、`MediaService`（微信头像域名白名单 SSRF 防护、`<userId>/` 前缀与环境桶校验、OSS STS 惰性签名与跨账号拒绝）、`wechat-import-contract.ts` DTO 均继续服务于官方微信导入小程序宿主桥接（`src/miniapps/chat-import-host-bridge.ts`）与 8 个微信 AI Tools，安全回归覆盖已迁入 `tests/wechat-import-service-safety.test.ts`。
