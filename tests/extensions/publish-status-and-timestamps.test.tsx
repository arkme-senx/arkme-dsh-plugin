import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import {
  ArkmeExtensionLifecycleRow,
  ExtensionCard,
  MyExtensionCard,
  formatExtensionTimeMeta,
} from '../../src/client/ArkmeMarketplace.js'
import { ArkmeExtensionEditDialog } from '../../src/client/ArkmeExtensionEditDialog.js'
import { resolveMyExtensionPublishHealth } from '../../src/client/my-extension-model.js'
import type { ArkmeMyExtensionItem } from '../../src/extensions/owned-types.js'
import type { ArkmeExtensionCatalogItem, ArkmeInstalledExtensionView } from '../../src/extensions/types.js'

const CREATED_TS = Date.UTC(2026, 10, 27, 12, 16)
const UPDATED_TS = Date.UTC(2026, 10, 27, 14, 30)

describe('Marketplace publish health clarity & timestamps', () => {
  it('formats updated_at when newer than created_at, else created_at, else installedAt', () => {
    const updated = formatExtensionTimeMeta({ createdAt: CREATED_TS, updatedAt: UPDATED_TS })
    expect(updated.label).toContain('更新于')
    expect(updated.title).toContain('创建时间')
    expect(updated.title).toContain('更新时间')

    const createdOnly = formatExtensionTimeMeta({ createdAt: CREATED_TS, updatedAt: CREATED_TS })
    expect(createdOnly.label).toContain('创建于')

    const installedOnly = formatExtensionTimeMeta({ installedAt: CREATED_TS })
    expect(installedOnly.label).toContain('安装于')
  })

  it('surfaces audit_rejected directly on MyExtensionCard, replaces fake 已发布 badge, hides 体验 & 编辑, and offers 删除', () => {
    const item: ArkmeMyExtensionItem = {
      ownedRef: 'owned_view_habit',
      name: '习惯打卡',
      description: '自定义习惯每日打卡',
      states: ['published'],
      halves: { host: false, client: false },
      published: {
        extensionId: 'mp-0123456789abcdef0123456789abcdef',
        visibility: 'private',
        status: 'active',
        artifactKind: 'arkme-miniapp',
        createdAt: CREATED_TS,
        updatedAt: CREATED_TS,
        latestPublish: {
          publish_session_id: 'pub_habit',
          version: '1.0.0',
          status: 'audit_rejected',
          audit_reason: '疑似突破离线沙箱的桥接发送逻辑 + 动态代码构造',
        },
      },
      publish: { allowed: false, reason: '该扩展已发布' },
    }

    const health = resolveMyExtensionPublishHealth(item)
    expect(health.hasUsableVersion).toBe(false)
    expect(health.canExperience).toBe(false)
    expect(health.isBlocked).toBe(true)
    expect(health.statusBadge?.label).toBe('审核未通过')

    const html = renderToStaticMarkup(
      <MyExtensionCard
        item={item}
        onExperience={() => undefined}
        onEdit={() => undefined}
        onOpen={() => undefined}
        onDelete={() => undefined}
      />,
    )
    expect(html).toContain('审核未通过')
    expect(html).not.toContain('>已发布<')
    expect(html).toContain('疑似突破离线沙箱的桥接发送逻辑')
    expect(html).not.toContain('>体验<')
    expect(html).not.toContain('>编辑<')
    expect(html).toContain('>删除<')
    expect(html).toContain('创建于')
  })

  it('preserves live v1.0.0 experience while surfacing newer v1.0.1 audit rejection warning', () => {
    const item: ArkmeMyExtensionItem = {
      ownedRef: 'owned_view_stats',
      name: '即我统计',
      description: '统计工具',
      states: ['published'],
      halves: { host: false, client: false },
      published: {
        extensionId: 'mp-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        version: '1.0.0',
        visibility: 'private',
        status: 'active',
        artifactKind: 'arkme-miniapp',
        createdAt: CREATED_TS,
        updatedAt: UPDATED_TS,
        latestPublish: {
          version: '1.0.1',
          status: 'audit_rejected',
          audit_reason: '新版存在动态 eval 风险',
        },
      },
      publish: { allowed: false, reason: '该扩展已发布' },
    }

    const health = resolveMyExtensionPublishHealth(item)
    expect(health.hasUsableVersion).toBe(true)
    expect(health.canExperience).toBe(true)
    expect(health.isBlocked).toBe(false)

    const html = renderToStaticMarkup(
      <MyExtensionCard
        item={item}
        onExperience={() => undefined}
        onEdit={() => undefined}
        onOpen={() => undefined}
      />,
    )
    expect(html).toContain('已发布')
    expect(html).toContain('>体验<')
    expect(html).toContain('新版 v1.0.1 审核未通过：新版存在动态 eval 风险')
    expect(html).toContain('v1.0.0')
    expect(html).toContain('更新于')
  })

  it('renders timestamps on Discover (community + list) and Installed/Update lifecycle rows', () => {
    const catalogItem: ArkmeExtensionCatalogItem = {
      extension_id: 'mp-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      name: '即我日历',
      description: '日历工具',
      visibility: 'public',
      version: '1.0.1',
      artifact_kind: 'arkme-miniapp',
      owner_name: '阿森',
      created_at: CREATED_TS,
      updated_at: UPDATED_TS,
    }
    const communityHtml = renderToStaticMarkup(
      <ExtensionCard item={catalogItem} presentation="community" onClick={() => undefined} />,
    )
    expect(communityHtml).toContain('更新于')

    const listHtml = renderToStaticMarkup(
      <ExtensionCard item={catalogItem} presentation="list" onClick={() => undefined} />,
    )
    expect(listHtml).toContain('v1.0.1')
    expect(listHtml).toContain('更新于')

    const installed: ArkmeInstalledExtensionView = {
      extensionId: 'ext-installed-1',
      installedVersion: '1.0.0',
      manifest: {
        schema_version: 1,
        name: '本地插件',
        version: '1.0.0',
        description: '测试',
        halves: { host: true, client: false },
        permissions: [],
        entrypoints: { host: 'host.js' },
      },
      enabled: true,
      active: true,
      permissionSnapshot: [],
      updateChannel: 'stable',
      installedAtMillis: CREATED_TS,
      lastCheckedAtMillis: UPDATED_TS,
    }
    const lifecycleHtml = renderToStaticMarkup(
      <ArkmeExtensionLifecycleRow
        item={{ ...catalogItem, created_at: undefined, updated_at: undefined }}
        installed={installed}
        kind="installed"
        onOpen={() => undefined}
      />,
    )
    expect(lifecycleHtml).toContain('安装于')
  })

  it('disables selecting public visibility in EditDialog when extension has no published version', () => {
    const unpublished: ArkmeMyExtensionItem = {
      ownedRef: 'owned_unpub',
      name: '未过审插件',
      description: '说明',
      states: ['published'],
      halves: { host: true, client: false },
      published: {
        extensionId: 'ext_unpub',
        visibility: 'private',
      },
      publish: { allowed: false, reason: '该扩展已发布' },
    }
    const html = renderToStaticMarkup(
      <ArkmeExtensionEditDialog
        item={unpublished}
        busy={false}
        error=""
        onCancel={() => undefined}
        onSubmit={() => undefined}
      />,
    )
    expect(html).toContain('disabled=""')
    expect(html).toContain('尚无通过审核的可用版本')
  })

  it('surfaces newer revoked version warning while preserving older live version and ignores clean audit_reason on revocation', () => {
    const revokedNewer: ArkmeMyExtensionItem = {
      ownedRef: 'owned_revoked_newer',
      name: '回退测试',
      description: 'desc',
      states: ['published'],
      halves: { host: false, client: false },
      published: {
        extensionId: 'mp-cccccccccccccccccccccccccccccccc',
        version: '1.0.0',
        visibility: 'private',
        status: 'active',
        artifactKind: 'arkme-miniapp',
        latestPublish: {
          version: '1.0.1',
          status: 'revoked',
          audit_reason: 'clean',
          revocation_reason: '存在严重漏洞已撤销',
        },
      },
      publish: { allowed: false, reason: '该扩展已发布' },
    }
    const healthNewer = resolveMyExtensionPublishHealth(revokedNewer)
    expect(healthNewer.canExperience).toBe(true)
    expect(healthNewer.alert?.text).toContain('新版 v1.0.1 已被撤销：存在严重漏洞已撤销')
    expect(healthNewer.alert?.text).not.toContain('clean')

    const suspendedExt: ArkmeMyExtensionItem = {
      ...revokedNewer,
      published: {
        ...revokedNewer.published!,
        status: 'suspended',
        revocationReason: '合规巡检停用',
      },
    }
    const healthSuspended = resolveMyExtensionPublishHealth(suspendedExt)
    expect(healthSuspended.isBlocked).toBe(true)
    expect(healthSuspended.alert?.text).toContain('合规巡检停用')
    expect(healthSuspended.alert?.text).not.toContain('clean')
  })
})
