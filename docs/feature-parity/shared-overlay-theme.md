# Web 与桌面共用浮层主题 v1

2026-11-30（Asia/Shanghai）。状态：本地实现，未发布。

## 根因与共同入口

Web 与桌面都由 standalone-core 提供 standalone-shell 资源；mountStandaloneShell 在主界面、独立会话和长文分支之前安装基础主题。原内联变量集遗漏 UI primitives 0.2.1-rc.2 的 MenuSurface 材质、阴影和圆角变量，导致菜单透明。Tooltip 背景、HoverCard 媒体预览、Modal 遮罩也有缺口。HoverCard 默认卡片自带背景，不属于背景缺失。

## 约定与修复位置

arkme-base-theme.css 属于 Arkme 公共前端层，不依赖 Electron 或 DSH 启动。浅色菜单白色实底，深色菜单深灰实底；子菜单保持相同语义。Tooltip 使用深色实底白字；Modal 使用半透明遮罩。背景、阴影别名同时定义在 body，保证 portal、自定义主题及独立文档正确解析，不把浅色根节点解析值继承到深色窗口。保留现有 theme preference 和 appearance store。

## 验证与边界

- Chromium 使用实际依赖 CSS 验证菜单、子菜单、Tooltip、HoverCard 默认卡片及媒体预览、Modal；四个独立文档各测试浅色/深色及 body 自定义主题覆盖。
- 校验公共主题初始化早于独立会话、长文分流。
- ARKME_TEST_MISSING_OVERLAY=1 故障注入必须失败于透明菜单断言。
- 此测试验证真实浏览器 CSS 和入口顺序，不冒充已登录 Web、完整独立窗口业务端到端验收或已安装客户端修复。

运行：`electron tests/fixtures/shared-overlay-theme/verify.cjs`。主题回归：`vitest run tests/arkme-theme.test.ts tests/appearance-theme-phase5.test.tsx tests/redesign-dark-theme.test.ts`。

## 2026-11-30 真实登录验收进度

使用本分支构建产物与隔离 stateDirectory（loopback 3180），通过桌面现有凭据正常登录；独立 Electron 预览挂接客户端 conversation/long-article IPC 与 preload。未替换已安装客户端。

已实际点击并截图观察：主窗口浅色添加菜单；独立会话浅色/深色通话菜单及消息右键菜单；既有长文的原生独立窗口（arkmeLongArticle=1）浅色/深色操作菜单、导出子菜单。均有实底、圆角、边界与阴影，无底层文本穿透。未发消息、未呼叫、未导出、未修改文档正文。

真实 Web 模式在 loopback 3179 启动，拥有独立 SID，用户已在内置浏览器完成真实扫码登录。已实际验证浅色/深色添加菜单、通话菜单，背景正常。内置浏览器中会话历史显示“本机没有已保存的聊天记录，联网后重试”，发给自己显示“离线时无法读取云端记录”，重新加载仍受阻；代码对应 navigator.onLine === false 的离线分支（use-chat-preview-timeline.ts、ArkmeSidebar.tsx）。这是本轮真实数据验收阻塞，尚未把网络信号问题归因为主题回归，也未改动离线策略。已准备标准 Chrome 同地址页面，等待该浏览器登录后补齐消息右键和已有长文验收；不能将上述项目记为 Web 已通过。桌面预览的主题模式暂设浅色（原为跟随系统），仅影响隔离预览浏览器存储。


## Chrome 真实登录补验完成

2026-11-30，用户在标准 Chrome 完成扫码登录后，使用同一 loopback 3179 Web 构建继续验证。真实会话历史及发给自己的已有长文正常加载，未出现内置浏览器的离线阻塞。

| 场景 | 浅色 | 深色 |
| --- | --- | --- |
| 真实会话消息右键操作菜单 | 通过 | 通过 |
| 已有长文操作菜单 | 通过 | 通过 |
| 长文导出子菜单 | 通过 | 通过 |
| Web 长文工作区遮罩 | 通过 | 通过 |

流程：打开既有会话 → 对已有消息右键 → 从发给自己的已有卡片打开长文 → 展开更多操作及导出子菜单 → 通过通用设置切换深色重复上述操作 → 恢复原先跟随系统偏好。均通过真实 UI 点击和截图观察，未执行复制、转发、导出、删除、发消息或修改正文。Web 使用页面内长文工作区；原生独立会话和长文窗口由前述桌面验收覆盖。

本轮未发现新的透明浮层问题，无需追加业务代码修改。根因仍为公共主题缺失 UI primitives 浮层变量；排查链路为核对共用入口、依赖 CSS 变量消费、公共变量定义、实际 Chromium 计算样式与故障注入，最后以真实登录 Web / 桌面浅深色 UI 复验。内置浏览器离线提示作为验收环境差异保留，不据此改动业务离线策略。

本地截图证据（不纳入仓库，避免携带真实会话资料）：`/tmp/arkme-web-light-message-menu.png`、`/tmp/arkme-web-dark-message-menu.png`、`/tmp/arkme-web-light-article-menu.png`、`/tmp/arkme-web-dark-article-menu.png`。长文证据截取菜单及周边，未包含背景会话正文。修复仍为本地未提交、未发布，未替换已安装客户端。
