# 桌面端图片独立预览窗口交互与移动端对齐契约 v2

> 最新编辑时间：2026-12-31 15:28 (UTC+08:00)

本契约定义桌面端（`arkme-dsh-plugin`）图片独立预览窗口与 iOS 移动端（`NativePhotoGalleryController`）在缩放、旋转、自适应窗口贴合、附言、发送者及定位原消息上的统一口径与避坑红线。

## 1. DO NOTs（红线）
- **[DO NOT]** 严禁把 CSS `grid; place-items: center` 用于自然尺寸超出视口的旋转/缩放图片容器（会导致大高宽图片向下溢出偏离视口）；旋转与缩放态图片及实况视频覆盖层必须采用 `position: absolute; left: 50%; top: 50%; transform: translate3d(panX, panY, 0) translate(-50%, -50%) scale(s) rotate(deg)` 保证任意比例下绝对居中。
- **[DO NOT]** 严禁按版本号（`bridge.version >= 2`）判断新宿主能力；必须保持 `version === 1` 入口判定，并对 `fit` / `revealOpener` 做方法级探测以兼容旧壳。
- **[DO NOT]** 严禁让 `computeImageZoomBounds(fitScale)` 出现 `minScale > fitScale` 或 `maxScale < fitScale`（否则超长图缩小会反向放大、小图放大按钮被误禁用）。
- **[DO NOT]** 严禁在 `ArkmeMessageContent` 每次时间线渲染时急切解析预览元数据（需延迟至 `openPreview` 与实际弹层挂载时计算）。
- **[DO NOT]** 严禁在 Team 授权预检未完成或撤权后暴露附言、发送者或定位回调；授权失效必须与 `img.src` 同步清除。
- **[DO NOT]** 严禁让独立窗首次点击（`openSessionAttachmentPreview`）与上下切换（`registerPresentation`）使用两套不一致的源图 URL 校验逻辑：两处必须共用 `isAuthorizedPresentedImageElement`，同时认可原图 URL、`variant=thumb` 缩略图 URL 及当前账号 L1 `MediaPresentationStore` 的活跃 `blob:` URL（仍严格要求 `isConnected && complete && naturalWidth > 0 && src === currentSrc`，且点击至 canvas 绘制之间被篡改 `src` 仍必须立即中止交接）。

## 2. 功能与跨端对齐口径
- **连续缩放**：对数滑条（`0..1000` 映射 `[minScale, maxScale]`）、`+`/`-` 按钮、百分比重置、`wheel` 滚轮缩放、macOS 触摸板双指捏合（`ctrlKey + wheel` 与 `gesture*` 互斥防双倍）、指针锚点缩放、缩放后 2D 拖拽平移与快捷键 `+`/`-`/`0`/`R`。
- **旋转**：顺/逆时针 90° 仅预览态旋转（不重编码导出字节、保留 EXIF 与实况照片配对），切图自动重置为 `0°`；独立窗下旋转自动按新宽高比触发 `bridge.fit`。
- **发送者与附言（对齐 iOS `NativePhotoGalleryController`）**：
  - 顶栏主标题：`sourceLabel || senderName || 图片/视频`，副标题：`sourceLabel ? "sender · time" : time`，右侧展示页码与「定位原消息」。
  - 附言卡位于底部工具栏上方：默认 3 行截断 + `展开`/`收起`（展开限高 `36vh` 内部滚动、不触发宿主窗口重排）+ `复制附言`（使用预览子窗 `defaultView.navigator.clipboard`）；切图自动重置为折叠态。
- **定位原消息**：按当前浏览条目实时绑定——普通会话/群聊/发给自己走 `arkmeUi.showConversationTarget(..., true)`（校验消息仍在活动列表）；团队会话走 `readLocatedMessage`；团队只读预览定位到可见行（不在当前分页则明示提示）；搜索窗口补齐 `SearchMediaWindow` 的真实跨会话定位与单调 `fitGeneration`；草稿/发布等无原消息入口隐藏按钮。定位后通过 `revealOpener` 置前 opener 窗口并保持预览窗非模态打开。

## 3. 核心源码锚点
- `src/client/image-preview-transform.ts`
- `src/client/ArkmeMediaPreviewChrome.tsx`
- `src/client/ArkmeRichContent.tsx`
- `src/client/attachment-preview-window.tsx`
- `src/client/attachment-preview-navigation.tsx`
- 入口接线：`src/client/ArkmeSidebar.tsx`, `src/client/TeamMessageContent.tsx`, `src/client/TeamMessagingPanel.tsx`, `src/client/TeamConversationPreview.tsx`, `src/client/ArkmeConversationSearch.tsx`

## 4. 踩坑记录与验证
- 实机 Electron 截图验证发现 `place-items: center` 在 `360×1280` 旋转 `90°` 后因布局盒高大于视口高导致整图偏出可视区，已改为 `left:50%;top:50%` 绝对居中并在 Electron E2E 加入像素级居中几何断言。
- 单测覆盖：`tests/image-preview-ux.test.tsx` + 全部既有 9 套附件预览测试套件（291/291）+ `arkme-gh preflight` + 真实 macOS Electron E2E 16/16。
