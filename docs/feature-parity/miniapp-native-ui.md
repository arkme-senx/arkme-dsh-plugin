# 小程序原生体验组件 Phase 2 v4

> 最新编辑时间：2026-12-25 02:10 (UTC+08:00)
> 状态：PR1489→dev、PR1492→master 已合并；发布服务 TEST112/PROD68 成功；本次补充二级页宿主导航所有权红线、脚手架视图栈助手与双返回栏静/动双检告警。

## 产品决策与禁止事项
- `display.ui_kit` 仅允许省略、`none`、`arkme-v1`；省略/none 不注入宿主组件样式，历史包不批量升级。
- 云端新建零构建作品默认 arkme-v1；普通高阶工程保持原默认；六个显式 Blueprint 默认 arkme-v1。
- UI Kit 使用前缀类、低优先级 CSS layer，无 !important，允许作者覆盖；不添加第二个宿主标题栏。
- 普通 UI 确认不授予删除/批量写入权限；现有不可伪造高危确认、签名、禁网、审核、用户隔离继续有效。
- 不新增外部 CDN，不调用历史 App，不把生产发布或手工用户验收混入开发自测。

## 交互与边界
- confirm → `{confirmed}`；actionSheet/pickOption → `{cancelled:true}` 或 `{cancelled:false,value:稳定ID}`。
- pickTime 使用本地 HH:mm（不转 UTC）；分钟步长 1/2/3/4/5/6/10/12/15/20/30，初值须对齐。
- pickDate 使用合法 YYYY-MM-DD，可选 min/max，包含闰日校验；禁止日期跨时区偏移。
- 标题≤100、消息≤1000、按钮文案≤30、选项 ID≤80/标签≤100 UTF-16 单元；选项 1–50 个且 ID 唯一。
- 取消是正常结果；非法参数 invalid_request；同时弹窗 host_busy；切后台、销毁、进程中断取消未完成面板。
- `mp.ui.setBackButton({visible})` 只控制返回入口；根页隐藏；按钮/合格边缘手势发 nav.back，不直接关闭作品。
- **二级页导航所有权与视觉克制红线（默认强约定）**：非沉浸模式下宿主壳已托管左上角返回按钮 + 动态标题（`mp.ui.setTitle`）+ 右上角胶囊；二级页严禁在内容区顶部再绘制「← 返回 / ‹ 返回列表」固定/粘性或普通流返回栏（也不得为兼容旧宿主手写页内返回条，旧宿主由 `window.arkmeUI.setBackButton` 自动降级）。仅 4 类场景豁免：① 用户明确要求页内返回（标记 `data-arkme-allow-inline-back`）；② `display.immersive: true` 全屏游戏/画板；③ 局部弹层/抽屉自身关闭；④ 桌面宽屏（`responsive` ≥768px）多栏视图中仅宽屏可见的面包屑。静态 `mobile_duplicate_back_bar` 与运行态 `runtime_duplicate_backbar` 均先走 `warning` 进自愈闭环，不修改 `manifest.json` Schema、不自动删 DOM。
- `display.pull_to_refresh` 显式 opt-in；ui.pullRefresh 后应用调用 mp.ui.stopPullRefresh()，30 秒超时清理。
- 沉浸/横屏/横滚内容不接管下拉手势；显式 disable_bounce 的滚动禁用优先，游戏不默认开刷新。
- 普通控件≥44px、输入≥16px；明暗主题、安全区、减少动画；Web Sheet 锁背景并恢复滚动与焦点。

## 跨版本合同与部署
- 七个新 UI 方法属于无数据权限的宿主能力，capabilities 列出完整 mp.ui.* 名称。
- `window.arkmeUI` 优先能力探测/原生方法，仅 method_not_found/not_supported/bridge_unsupported 才降级。
- 取消、host_busy、业务/权限错误不得再降级重复操作；旧宿主返回按钮降为页面按钮，下拉刷新不伪报支持。
- 服务端为显式 arkme-v1 零构建 ZIP 固定内嵌同源 CSS/JS；旧请求字段为空时保留旧 ZIP 构造/重放路径。
- 静态资源源头：DSH `src/miniapps/native-ui/*`；`scripts/sync-miniapp-native-ui.mjs` 同步 Go embed/Swift 资源。
- 上线先发布服务接受字段与资源，再发布宿主/工具，最后开启云端生成默认值；旧客户端由包内资源降级。
- Android/HarmonyOS 本阶段尚未实现原生呈现；沿用安全降级，不能声明原生验收完成。

## 跨端验收清单
- [ ] 省略/none/arkme-v1 读回、无批量旧包修改；旧幂等重放 extension_id/web hash 不变。
- [ ] 五种面板成功/取消/闰日/范围/步长/重复 ID/超长文本；一份结果且无迟到回调。
- [ ] 弹窗并发、后台、关页、进程异常后能重新打开；普通 UI 不绕过高危门禁。
- [ ] 返回隐藏/显示/事件、边缘手势冲突；刷新主动结束/超时/销毁/禁用组合。
- [ ] 明暗主题、字体放大、VoiceOver/键盘、窄页面、安全区；失败保留输入和已加载内容。
- [ ] 六个 Blueprint 可独立打包；打卡、账本、统计、AI、游戏、房间分别核验真实合同与错误重试。
- [ ] AI 真机报告与浏览器报告分开标明代码、账号来源、服务环境；TestFlight/PROD 另行验收。

## Desktop / CLI owner 与避坑
- desktop-runtime 使用独立 loopback asset origin 与 sandbox iframe；新 UI 在 iframe 内受控 fallback，返回入口由播放器提供。
- 模拟下拉刷新仅桌面体验工具条、manifest opt-in 才出现；stopped 返回真实刷新状态，不伪报成功。
- 本地 latest 草稿入口独立于云端市集 RPC 错误，不把本地草稿可用性绑定 Cordis 是否就绪。
- standalone-core 可显式注入本机 miniapp owner；webMode 禁止注入，避免共享 owner 跨 SID；默认路由不变。
- SDK 类型须修改 openapi-sync 生成源再同步 sdk-types.generated.d.ts，inline React SDK/独立 CLI 一起核验。
- `init --blueprint habit-tracker|ledger-list|insight-dashboard|ai-utility|arcade-game|party-room` 无构建依赖。
- 打卡/账本只用 mp.local 本机存储，不宣称云同步/通知；统计与 AI 走真实 SDK；房间使用 expected_room_version。
- 统计模板刷新失败保留已加载指标；缺少 stats 聚合能力的旧宿主显示明确提示，不伪造数据。
- Blueprint 显式 --ui-kit none 不链接组件 CSS；helper 保留跨版本面板能力，作者自定页面样式。
- Blueprint 的 run 串行处理异步操作；保存成功后才改内存，失败保留输入；游戏可一步通关验证再复位。
- verify --fix / pack --fix / publish --fix 只确定性补 viewport，不自动修改产品布局/权限；手感警告不阻断发布。
- Web 验收固定3217与该聊天隔离profile，登录取已安装桌面 Keychain 会话，仅内存复用；未改安装版。
- 跨平台测试须同时注入 `sessionStore` 与 `pendingSessionStore`；只注入前者会使 Linux CI 访问不支持的原生凭据存储。测试对原生工厂设为立即失败，避免 Mac 本机掩盖夹具遗漏。
- PR1492 发版 CI 同时遇到 Actions 制品存储额度耗尽、上述夹具遗漏，以及两个既有用例波动；定向复验不能冒充全量云端 PASS。额度恢复后须沿原流水线验收 npm 与 Runtime。
- 独立 CLI 本阶段使用 `@senguoyun/jotmo-miniapp@0.1.2`；递增其 package.json 才会触发独立 npm 工作流，插件版本递增不替代该工具包发布。

## 本仓主锚点
- `src/miniapps/desktop-runtime.ts`
- `src/miniapps/sdk-runtime.ts`
- `src/miniapps/blueprints.ts`
- `src/miniapps/validator.ts`
- `src/miniapps/self-heal.ts`
- `src/client/ArkmeMiniAppPlayerModal.tsx`

## 既有合同继续生效
- [miniapp-notifications.md](miniapp-notifications.md)
