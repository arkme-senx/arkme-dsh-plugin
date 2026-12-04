# 桌面端探索-事件下线与事件订阅小程序 16 项平台原语对齐 v1

> 最新编辑时间：2026-12-04 12:39 (UTC+08:00)

本契约沉淀桌面端（`arkme-dsh-plugin`）砍掉原生「探索 → 事件」板块，并完整补齐事件订阅小程序 16 项平台原语（`window.mp.data.event.*`）的产品拍板、红线禁区与避坑清单，与 iOS 端 `jotmo-frontend-ios/docs/feature-parity/miniapp-event-platform.md`（v3）保持跨端对齐。

## 1. 产品拍板与明确禁止项（DO NOTs）

- **彻底下线桌面端「探索 → 事件」板块与 `explore-event` 模型场景**：
  - `EXPLORE_MODULES` 仅保留 `profile` / `relations` / `goals` / `anniversaries`，严禁恢复 `'events'` 导航菜单、下拉选项、事件服务路由（`/api/v1/event/*`）或 `reclassify`/`supplement`/`create`/`subscribe`/`unsubscribe` 等探索页事件操作；
  - `ModelScene` 与模型目录移除 `'explore-event'`（事件整理）场景，事件模型统一由官方事件订阅小程序内通过 `mp.data.event.model.*` 管理；
  - 用户统一从「市集 → 事件订阅小程序」体验事件流、事件广场、自定义事件规则与渠道/模型管理。
- **保留但改文案（严禁误删）**：
  - `src/capabilities.ts` 中必须保留 `'event_insight'`（`capability-service.ts` 严格白名单校验依赖，删除会导致 502）；
  - `src/client/ArkmeAutomaticAiSettings.tsx` 保留「自动整理事件」开关，入口指引文案统一为 `'「市集 → 事件订阅小程序」'`；
  - `src/client/ArkmePointsConsumption.tsx` 保留 `event_insight: '事件整理'` 历史计费标签；
  - `src/services/explore-projection.ts` 保留 `ENTITY_TYPES[5] = '事件'`（属于实体分类，非探索事件板块）。
- **权限范围与隔离红线**：
  - `event:read` / `event:write` / `event:manage` 均强制为 `ALL_ONLY_SCOPES`（`range === 'all'`，拒绝 `created_by_app` 与 `topics`）；
  - **严禁**将任何 `event:*` 权限加入 `ROOM_ALLOWED_COEXISTENCE_SCOPES` 或 `CONVERSATION_ALLOWED_COEXISTENCE_SCOPES`；
  - `event:manage` 为高敏权限（`HIGH_RISK_SCOPES`），授权确认面板与设置面板必须红色警示并展示风险说明，禁止 self-heal 静默自动写入 `manifest.json`。

## 2. 16 项事件平台原语契约（`window.mp.data.event.*`）

| Scope | Bridge 方法 | OperationID | 参数校验 / 原生确认门禁 |
| :--- | :--- | :--- | :--- |
| `event:read` | `catalog.list` / `stream.query` / `detail.get` | `listEventCatalog` / `queryEventStream` / `getEventDetail` | `detail.get` 需非空 `event_id` |
| `event:write` | `note.create` / `record.feedback` / `subscription.set` | `createEventNote` / `submitEventRecordFeedback` / `setEventSubscription` | 必填非空参数；`action ∈ {dismiss,reclassify,edit_fields}`；`subscribed` 须为布尔 |
| `event:write` | `rule.draft` / `rule.confirm` / `rule.update` / `rule.delete` | `draftCustomEventRule` / `confirmCustomEventRule` / `updateCustomEventRule` / `deleteCustomEventRule` | **`rule.confirm`（非破坏性）与 `rule.delete`（破坏性）强制原生二次确认 + 120s 模态超时** |
| `event:manage` | `settings.getSourceScope` / `settings.setSourceScope` | `getEventSourceScope` / `setEventSourceScope` | `getSourceScope` 禁传额外参数；`setSourceScope` 需非空 `source_channels` 数组 |
| `event:manage` | `model.list` / `model.mutate` | `listEventModels` / `mutateEventModel` | `model.list` 禁传额外参数；`action ∈ {enable,select,activate,retry,disable}` 且非空 `route_key` |
| `event:manage` | `process.trigger` / `process.recalibrate` | `triggerEventProcess` / `recalibrateEvents` | **`process.recalibrate` 仅允许 `range_key ∈ {'','7d','30d','all'}` 且强制原生二次确认 + 120s 超时** |

## 3. 核心源码锚点

- 探索与模型目录裁剪：`src/explore-contract.ts`、`src/services/explore-service.ts`、`src/client/explore/{ExploreNavigation,ExploreSurface,ExploreModelControl}.tsx`、`src/explore-models.ts`、`src/model-directory.ts`、`src/services/model-directory-service.ts`、`src/client/model-catalog.ts`、`src/client/ArkmeAutomaticAiSettings.tsx`
- 小程序事件平台原语：`src/miniapps/{types,validator,self-heal,desktop-runtime,sdk-runtime,audit,mock-bridge,template}.ts`、`src/client/ArkmeMiniAppPlayerModal.tsx`

## 4. 实测与开发避坑清单（Gotchas）

1. **先校验参数再弹原生确认**：`desktop-runtime.ts` 在 `highRiskConfirmationInfo` 之前先执行 `validateEventBridgeParams`，防止非法载荷弹出无效确认框。
2. **全链路 `all`-only 一致性**：`desktop-runtime.ts` 需在 `restorePersistedGrants`、`openDirectory`/`openCloud` 权限规范化、`authoritativeGrantsForSession`、`confirmGrants` 及 `handleBridgeCall` 五处同步校验 `event:*` 为 `range === 'all'`，`ArkmeMiniAppPlayerModal.tsx` 的初始与提交授权构造同样锁定 `range: 'all'`。
3. **测试兼容性锚点**：`ExploreNavigation.tsx` 需保留 `['statistics' as const,...EXPLORE_MODULES,'location' as const]` 结构以维持 `world-native-integration.test.ts` 契约断言。

## 5. 跨端验收检查项

- [ ] 桌面端「探索」菜单与顶部切换下拉不含「事件」；直接调用 `explore.list({ module: 'events' })` 返回 `explore-unavailable`
- [ ] 「自动使用额度」保留「自动整理事件」开关且指引为 `「市集 → 事件订阅小程序」`
- [ ] 官方事件订阅小程序在桌面端可完成 `event:read`/`event:write`/`event:manage`（高敏警示）授权，16 项原语全链路转发至 `runtimeInvoke`，`rule.confirm`/`rule.delete`/`process.recalibrate` 触发原生二次确认
