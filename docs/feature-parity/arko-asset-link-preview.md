# 桌面端 Arko 与聊天产物链接（`#arkme_asset=` / `/asset/v1.`）按需续签与内嵌预览契约 v1

> 更新时间：2026-12-28

## 背景与根因

1. Arko 云工作区（`jotmo-sandbox`）与多模态生成产物默认输出带 `#arkme_asset=<uid>&mime=<mime>&name=<name>` 的私有桶短时预签名 URL（600s 过期）；转发或分享后输出 `/asset/v1.<payload>.<sig>` 受控访问令牌链接。
2. 超过 10 分钟后浏览器直接访问原 OSS 链接会收到 `AccessDenied: Request has expired.`。
3. 移动端（iOS `ArkmeAssetLink.swift` / Android / 鸿蒙 v2）已拦截该类链接并向 `jotmo-record` 按需续签；桌面端需要保持单一 Host Owner 并同步覆盖 UI、SDK 与 DSH Tools 三个消费面。

## 契约要点

### 1. 纯逻辑解析（`src/arkme-asset-link.ts`）
- 仅接受 `http:` / `https:` 无认证信息 URL。
- 解析 fragment 中的 `arkme_asset`、`mime`、`name`（兼容 `+` 空格与 percent-encoding）与路径 `/asset/v1.<payload>.<sig>`。
- 清洗显示标题中的媒体图标前缀（`📄`、`🎬`、`🖼️`、`🎵`），对文件名去除路径分隔符与控制字符。

### 2. Host 单一业务 Owner（`src/services/media-service.ts` + `src/services/media-service/media-refresh-broker.ts`）
- Host 路由：`'files.asset.resolve'`，能力标志：`features.assetLinkResolve = true`。
- 调用 `POST /api/v1/files/assets/context-resolve`（`preserveHttpError: true`, `preserveForbiddenError: true`），精准映射：
  - `shared_asset_expired` → `asset-link-expired` (410)
  - `shared_asset_revoked` → `asset-link-revoked` (410)
  - `shared_asset_not_found` → `asset-link-not-found` (404)
  - `shared_asset_unauthorized` / HTTP 403 → `asset-link-unauthorized` (403)
  - 老服务纯路由 404/405（无 `shared_asset_*` reason）且含 `fileAssetUid` → 回退 `/api/v1/files/assets/query`
- 校验返回的 `download_url`/`preview_url` 必须命中受信任媒体域名白名单（防 SSRF），仅返回不透明本地 `mediaRef` / `originalRef` 与 `ArkmeContentBlock` 元数据，**绝不向浏览器、SDK 或模型工具暴露裸 OSS 签名 URL 或 grant token**。
- `MediaRefreshTarget` 支持内存态 `kind: 'asset_link'` 自动续签（不持久化 `grantToken` 到 SQLite），确保预览窗或接收流打开超 10 分钟仍可无缝续签。
- 受控分享/转发授权（`copy_link` / `forward` / 非 `direct`）不签发可落盘缓存的 `originalRef`，并拒绝写入 `FileTransfers` 本地缓存；在线预览与用户显式「另存为」统一经实时复权且 `Cache-Control: private, no-store` 的 `/api/media` 流式读取，撤权或过期后立即失效。

### 3. 全消费面覆盖
- **UI**：`ArkmeMarkdownBody` 与 `ArkmeLinkText` 在登录态下拦截左键普通点击（保留 Cmd/Ctrl/Shift/Alt 修饰键、右键复制与消息多选模式），通过 `arkme-asset-link-open.ts` 单一状态机（带请求代次与账号切换围栏）解析后，在 Electron 桌面端优先通过 `showAttachmentPreview` 独立预览窗、在 Web/受限环境下通过页内 Portal 挂载 `<ArkmeFileViewer openLocalFile />` 全格式内嵌预览；`<ArkmeAssetLinkHost />` 挂载于主窗、独立会话窗、独立小程序窗与全局快捷窗。
- **SDK**：`ArkmeSdk.resolveAssetLink(input, signal)` + 导出 `parseArkmeAssetLink` 及类型 `ArkmeAssetLinkReference` / `ArkmeAssetLinkResolveInput` / `ArkmeResolvedAssetLink`，调用前执行 `features.assetLinkResolve` 能力探测。
- **Tools**：只读工具 `arkme_file_resolve_asset`（`media` 域）复用同一 Host Owner，返回不透明 `original_ref` / `media_ref` 与元数据，可直接衔接 `arkme_file_receive`。
