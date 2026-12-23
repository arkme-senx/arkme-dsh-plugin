# 跨端功能契约：探索「实体」即我小程序（12 项原语、零重算复用与桌面端响应式适配） v1

> 最新编辑时间：2026-12-23 04:30 (UTC-08:00)

本契约定义官方「实体」即我小程序（`examples/entity-hub/`）的 12 项平台委托原语（`window.mp.data.entity.*`）、`entity:{read,write,manage}` 三档权限边界、服务端隐私过滤、双端头像代理、原文回跳与桌面端 Master-Detail 响应式布局规范，供 iOS / Desktop / Android / HarmonyOS 及后端仓对齐。

## 1. 产品拍板与明确禁止项（DO NOTs）

1. **零重算纯壳红线**：严禁在小程序内新建实体提取管线、副本表或重算统计；全部列表、分类计数、详情、编辑、删除拉黑及历史整理必须经 `Client → jotmo-backend (extensionruntime) → jotmo-openapi (/api/internal/v1/delegate/entity/*) → jotmo-relation (/api/internal/v1/relation/openapi/entity/*)` 复用既有 `compound` 逻辑。
2. **权限范围与互斥红线**：`entity:read`、`entity:write`、`entity:manage`（高敏）均强制锁定 `range = "all"`，严禁与 `room:*` / `conversation:*` 共存，亦不进入工坊游戏小程序；`home.page` 强制 `section = "entities"`，拒绝 `private_chats`。
3. **B-TOPIC-01 服务端隐私强过滤**：严禁依赖小程序客户端做隐私锁过滤。`entity/detail/get` 剥离内联未过滤 `records` / `topics` / `private_chat_topic_id` / `external_id`；`entity/records/list` 在 `jotmo-openapi` 经 `jotmo-record` `BatchGet`（携带 `ExcludePrivateTopics`）强滤上锁快记与私密主题，fail-closed 且支持最多 3 轮自动补翻避免空页。
4. **高危写操作不可绕过双闸**：`entity.delete`（含 `block_future`）、`cleanup.applyReversible`、`cleanup.mergeDuplicates`（不可撤销红框确认 + 后端强验 `confirm_irreversible_merge: true`）、`cleanup.rollback` 必须全部注册进双端 `modalGatedMethods`（120s 超时）；`apply-reversible` 与 `merge-duplicates` 在网关层物理拆路由，严禁混传偷渡。
5. **先稳后砍（Phase 1 保留全部原生入口）**：Phase 1 完整保留 iOS 探索「实体」入口及快记虚线/实体浮层、私聊「查看实体详情」、个人档案人物卡；待小程序双端真实账号跑稳验收后再另行执行 Phase 2 隐藏探索入口，且绝不误删三处共享的 `NativeExploreEntityView`。
6. **范围拍板（1A + 2A + 3A）**：人物关系档案在 iOS 通过轻量桥 `mp.ui.openRelationshipDossier` 复用原生 `NativeRelationshipDossierView`，桌面端引导至「我的记忆」；不搬入过渡期「我的私聊/协作者」；不暴露快记调试开关「显示候选实体」。

## 2. 权限域与 12 项平台原语契约

| Scope | 敏感级 | JS 桥方法 (`window.mp.data.entity.*`) | OperationID | `jotmo-openapi` 委托路径 | 原生确认 |
| :--- | :---: | :--- | :--- | :--- | :---: |
| `entity:read` | 常规 | `home.page` / `detail.get` / `records.list` | `queryEntityHomePage` / `getEntityDetail` / `listEntityRecords` | `/entity/{home/page,detail/get,records/list}` | 否 |
| `entity:read` | 常规 | `cleanup.{overview,scanStatus,items}` | `getEntityCleanupOverview` / `getEntityCleanupScanStatus` / `listEntityCleanupItems` | `/entity/cleanup/{overview,scan/status,items}` | 否 |
| `entity:write` | 常规 | `update` / `delete` | `updateEntity` / `deleteEntity` | `/entity/{update,delete}` | `delete`（红框） |
| `entity:manage` | **高敏** | `cleanup.{scanStart,applyReversible,mergeDuplicates,rollback}` | `startEntityCleanupScan` / `applyEntityCleanupReversible` / `mergeEntityDuplicates` / `rollbackEntityCleanup` | `/entity/cleanup/{scan/start,apply-reversible,merge-duplicates,rollback}` | `applyReversible`、`mergeDuplicates`（红框不可撤销）、`rollback` |

- **原文回跳**：`mp.ui.openEvidence({ kind: "record", uid })` 在 iOS 放行 `entity:read (range="all")` 打开原生快记底表；在 Desktop (`arkme-dsh-plugin`) 经 `ArkmeMiniAppPlayerModal` 渲染原生 `ArkmeTimelineDetailDrawer`。
- **头像宿主代理**：双端复用 Fake-IP TUN 兼容与 OSS 预签名去抖缓存，将 `linked_avatar` / `avatar` / `sender_avatar_url` 改写为本地 `_media/avatar_*` 句柄，失败静默回落首字圆头像。

## 3. 核心源码锚点

- `jotmo-relation`: `gin/api/entity_miniapp_openapi.go`, `gin/api/router.go`
- `jotmo-openapi`: `gin/api/internal_delegate_entity.go`, `gin/api/internal_delegate.go`
- `jotmo-extension-publish`: `internal/extension/miniapp_models.go`, `internal/publication/{miniapp_validator,miniapp_service,miniapp_workshop_service}.go`, `examples/entity-hub/`
- `jotmo-backend`: `internal/extensionruntime/{miniapp_entity_policy,miniapp_policy}.go`
- `jotmo-frontend-ios`: `Sources/JotmoCore/{MiniAppPackageStore,MiniAppContainer,MiniAppBridge}.swift`, `App/NativeMiniAppShellView.swift`
- `arkme-dsh-plugin`: `src/miniapps/{types,validator,self-heal,desktop-runtime}.ts`, `src/client/ArkmeMiniAppPlayerModal.tsx`

## 4. 跨端验收检查项

- [ ] 列表 7 规范分类（0 数量保位）+ 动态旧类 5/9、主名 6 级优先级、本人/联系人微标与真实代理头像、`又名` 3 项折行与原生 100% 一致
- [ ] 详情页热词置顶一键切换、编辑改类（禁 5/9）、删除/拉黑红框确认、10 类快记筛选与 `mp.ui.openEvidence` 双端原文打开正常
- [ ] 历史实体自助整理 5 桶抽查、异步体检恢复、可撤销一键整理与 7 天撤销、独立不可撤销智能归并全链路闭环
- [ ] 桌面端 `display.layout: "responsive"` 宽屏 Master-Detail 双栏与大屏双栏整理工作台无损缩放不丢草稿
