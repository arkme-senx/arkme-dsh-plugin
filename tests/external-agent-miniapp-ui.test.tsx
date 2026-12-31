// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as clientApi from '../src/client/api.js'
import { ArkmeExtensionPublishDialog, type ArkmeExtensionPublishFormValue } from '../src/client/ArkmeExtensionPublishDialog.js'
import { ArkmeExternalAgentMiniAppModal } from '../src/client/ArkmeExternalAgentMiniAppModal.js'
import { ArkmeTeamPublishMiniAppModal } from '../src/client/ArkmeTeamPublishMiniAppModal.js'
import { MyMiniAppCard } from '../src/client/ArkmeUnifiedMarketCards.js'
import { arkmeAuthStore } from '../src/client/auth-store.js'
import { resetMiniAppComplianceStoreForTests } from '../src/client/miniapp-compliance-store.js'
import { TeamSpacePanel } from '../src/client/team-phase1/TeamSpacePanel.js'
import { arkmeUi } from '../src/client/ui-controller.js'
import type { ArkmeMyExtensionItem } from '../src/extensions/owned-types.js'
import type { ArkmeTeam } from '../src/types.js'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let container: HTMLDivElement | undefined

function renderNode(node: ReactNode): HTMLDivElement {
  if (root) {
    act(() => { root!.unmount() })
    root = undefined
  }
  container?.remove()
  const el = document.createElement('div')
  document.body.appendChild(el)
  container = el
  root = createRoot(el)
  act(() => { root!.render(node) })
  return el
}

async function flushPromises(ticks = 5): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await act(async () => {
      await Promise.resolve()
    })
  }
}

beforeEach(() => {
  window.localStorage.clear()
  resetMiniAppComplianceStoreForTests()
})

afterEach(() => {
  if (root) {
    act(() => { root!.unmount() })
    root = undefined
  }
  container?.remove()
  container = undefined
  vi.restoreAllMocks()
  resetMiniAppComplianceStoreForTests()
})

describe('External Agent & Team MiniApp Desktop UI', () => {
  it('renders ArkmeExternalAgentMiniAppModal in team mode with zero-PII prompt and Arko handoff', async () => {
    const showArkoSpy = vi.spyOn(arkmeUi, 'showArkoWithPrefill').mockImplementation(() => undefined)
    const onClose = vi.fn()
    const onOpenPublishExisting = vi.fn()

    const el = renderNode(
      <ArkmeExternalAgentMiniAppModal
        scenario={{ kind: 'team', scene: 'company' }}
        teamContext={{ teamRef: 'team-ref-1', teamName: '森果研发', teamJotmoId: 'senguoyun' }}
        onOpenPublishExisting={onOpenPublishExisting}
        onClose={onClose}
      />,
    )

    expect(el.textContent).toContain('开发「森果研发」团队小程序')
    expect(el.textContent).toContain('npx -y @senguoyun/jotmo-miniapp skill install --target all')
    expect(el.textContent).toContain('get_miniapp_development_contract')
    expect(el.textContent).not.toContain('team_id')

    const arkoTab = el.querySelector<HTMLButtonElement>('[data-external-agent-modal-tab="arko"]')
    expect(arkoTab).toBeTruthy()
    act(() => { arkoTab!.click() })

    const openArkoBtn = el.querySelector<HTMLButtonElement>('[data-external-agent-send-arko="true"]')
    expect(openArkoBtn).toBeTruthy()
    act(() => { openArkoBtn!.click() })
    expect(showArkoSpy).toHaveBeenCalledTimes(1)
    expect(showArkoSpy.mock.calls[0]![0]).toContain('storage:team')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('loads private miniapps from extensions.my-list and publishes selected one to team', async () => {
    const calls: Array<{ op: string; params: unknown }> = []
    vi.spyOn(clientApi, 'callArkme').mockImplementation(async (op, params) => {
      calls.push({ op, params })
      if (op === 'extensions.my-list') {
        return {
          items: [
            {
              extension_id: 'mp-priv-1',
              name: '采购台账',
              description: '团队采购记录',
              visibility: 'private',
              status: 'active',
              artifact_kind: 'arkme-miniapp',
              latest_stable_version: '1.0.0',
            },
            {
              extension_id: 'mp-pub-2',
              name: '已公开作品',
              description: '应被过滤',
              visibility: 'public',
              status: 'active',
              artifact_kind: 'arkme-miniapp',
              latest_stable_version: '1.0.0',
            },
            {
              extension_id: 'dsh-3',
              name: '旧插件',
              description: '应被过滤',
              visibility: 'private',
              status: 'active',
              artifact_kind: 'dsh-bundle-tgz',
              version: '1.0.0',
            },
          ],
          total: 3,
        }
      }
      if (op === 'miniapps.team.publish') {
        return {
          extension_id: 'mp-priv-1',
          version: '1.0.0',
          visibility: 'team',
          publisher_type: 'team',
          team_id: 42,
          latest_stable_version: '1.0.0',
          published: true,
          updated_at: 1_700_000_000,
        }
      }
      return {}
    })

    const onPublished = vi.fn()
    const onClose = vi.fn()
    const el = renderNode(
      <ArkmeTeamPublishMiniAppModal
        accountKey="test:11"
        teamRef="team-ref-42"
        teamName="测试团队"
        teamJotmoId="demo_team"
        onPublished={onPublished}
        onClose={onClose}
      />,
    )
    await flushPromises()

    expect(el.querySelectorAll('[data-team-publish-candidate]').length).toBe(1)
    expect(el.textContent).toContain('采购台账')
    expect(el.textContent).not.toContain('已公开作品')
    expect(el.textContent).not.toContain('旧插件')

    const confirmBtn = el.querySelector<HTMLButtonElement>('[data-team-publish-confirm="true"]')
    expect(confirmBtn).toBeTruthy()
    expect(confirmBtn!.disabled).toBe(false)

    await act(async () => {
      confirmBtn!.click()
      await Promise.resolve()
    })
    await flushPromises()

    const pubCall = calls.find(c => c.op === 'miniapps.team.publish')
    expect(pubCall).toBeTruthy()
    expect(pubCall!.params).toMatchObject({
      extensionId: 'mp-priv-1',
      teamRef: 'team-ref-42',
      name: '采购台账',
      ageRating: '4+',
    })
    expect(onPublished).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('auto-selects first team after async load in ArkmeExtensionPublishDialog and submits team_internal audience', async () => {
    const item: ArkmeMyExtensionItem = {
      ownedRef: 'cloud:mp-priv-1',
      name: '值班表',
      description: '内部值班',
      states: ['published'],
      halves: { host: false, client: false },
      published: {
        extensionId: 'mp-priv-1',
        version: '1.0.0',
        visibility: 'private',
        artifactKind: 'arkme-miniapp',
      },
      publish: { allowed: false, reason: 'cloud-only' },
    }
    const onSubmit = vi.fn<(val: ArkmeExtensionPublishFormValue) => void>()

    const el = renderNode(
      <ArkmeExtensionPublishDialog
        item={item}
        busy={false}
        error=""
        teams={[]}
        onCancel={() => undefined}
        onSubmit={onSubmit}
      />,
    )
    expect(el.querySelector('[data-publish-audience-selector]')).toBeNull()

    const teams: ArkmeTeam[] = [{
      teamRef: 'team-ref-88',
      name: '核心研发组',
      jotmoId: 'core_dev',
      memberCount: 5,
      role: 'member',
    } as ArkmeTeam]

    act(() => {
      root!.render(
        <ArkmeExtensionPublishDialog
          item={item}
          busy={false}
          error=""
          teams={teams}
          onCancel={() => undefined}
          onSubmit={onSubmit}
        />,
      )
    })

    const teamRadio = el.querySelector<HTMLInputElement>('input[value="team_internal"]')
    expect(teamRadio).toBeTruthy()
    act(() => { teamRadio!.click() })

    const submitBtn = el.querySelector<HTMLButtonElement>('button[type="submit"]')
    expect(submitBtn).toBeTruthy()
    expect(submitBtn!.disabled).toBe(false)
    expect(submitBtn!.textContent).toContain('确认发布到「核心研发组」内部')

    const form = el.querySelector('form')!
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({
      publishAudience: 'team_internal',
      teamRef: 'team-ref-88',
      ageRating: '4+',
    })
  })

  it('shows retry error state vs actionable empty state in TeamSpacePanel', async () => {
    let failMiniApps = true
    vi.spyOn(clientApi, 'callArkme').mockImplementation(async (op) => {
      if (op === 'miniapps.feature.state') {
        return {
          enabled: true,
          policy: {
            version: 1,
            mode: 'normal',
            effectiveForUser: false,
            marketMiniAppEntryEnabled: true,
            gameEntryEnabled: true,
            includeTeamMiniApps: false,
            takedownNotice: '',
            offlineGraceSeconds: 86400,
            exemptExtensionIds: [],
            serverTimeMs: Date.now(),
            fetchedAtMs: Date.now(),
          },
        }
      }
      if (op === 'team.app.recommended-entries.get') {
        return { schemaVersion: 1, revision: 1, canManage: false, maxItems: 6, items: [] }
      }
      if (op === 'team.app.feature-links.get') return { items: [] }
      if (op === 'miniapps.recent.list') return { items: [] }
      if (op === 'miniapps.team.list') {
        if (failMiniApps) throw new Error('network error')
        return { items: [], total: 0, has_more: false }
      }
      return {}
    })

    arkmeAuthStore.setAuth({
      status: 'authenticated',
      environment: 'test',
      userId: 11,
    } as never)

    const team = {
      teamRef: 'team-ref-1',
      name: '产品研发团队',
      jotmoId: 'prod_rd',
      scene: 'company',
      memberCount: 8,
      role: 'member',
    } as ArkmeTeam

    const el = renderNode(
      <TeamSpacePanel
        accountKey="test:11"
        team={team}
        onOpenExternalUrl={() => undefined}
        onOpenMemberManager={() => undefined}
      />,
    )
    await flushPromises(8)

    expect(el.textContent).toContain('团队小程序加载失败，请重试')
    expect(el.querySelector('[data-team-space-create-miniapp="true"]')).toBeTruthy()
    expect(el.querySelector('[data-team-space-publish-existing="true"]')).toBeTruthy()

    failMiniApps = false
    const retryBtn = el.querySelector<HTMLButtonElement>('[data-team-space-miniapps-retry="true"]')
    expect(retryBtn).toBeTruthy()
    await act(async () => {
      retryBtn!.click()
      await Promise.resolve()
    })
    await flushPromises(8)

    expect(el.textContent).toContain('当前团队暂未发布团队小程序')
    expect(el.textContent).not.toContain('共享数据空间')
    expect(el.querySelector('[data-team-space-data-spaces]')).toBeNull()
    expect(el.querySelector('[data-team-space-empty-create="true"]')).toBeTruthy()
    expect(el.querySelector('[data-team-space-empty-publish="true"]')).toBeTruthy()
  })

  it('keeps team-locked miniapp locked to team_internal even when publish.allowed=true (F1)', () => {
    const teamLockedWithLocalBuild: ArkmeMyExtensionItem = {
      ownedRef: 'cloud:mp-team-1',
      name: '团队工单',
      description: '内部工单',
      states: ['published', 'cordis'],
      halves: { host: false, client: false },
      published: {
        extensionId: 'mp-team-1',
        version: '1.0.0',
        visibility: 'team',
        artifactKind: 'arkme-miniapp',
      },
      publish: {
        allowed: true,
        mode: 'version',
        route: 'dynamic-cordis-v2',
        artifactContractVersion: 2,
        artifactKind: 'dsh-bundle-tgz',
      },
    }
    const teams: ArkmeTeam[] = [{
      teamRef: 'team-ref-9',
      name: '运维团队',
      jotmoId: 'ops_team',
      memberCount: 4,
      role: 'member',
    } as ArkmeTeam]
    const onSubmit = vi.fn<(val: ArkmeExtensionPublishFormValue) => void>()

    const el = renderNode(
      <ArkmeExtensionPublishDialog
        item={teamLockedWithLocalBuild}
        busy={false}
        error=""
        teams={teams}
        onCancel={() => undefined}
        onSubmit={onSubmit}
      />,
    )
    expect(el.querySelector('input[value="team_internal"]')).not.toBeNull()
    expect(el.querySelector('input[value="public_market"]')).not.toBeNull()
    const form = el.querySelector('form')!
    act(() => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({
      publishAudience: 'team_internal',
      teamRef: 'team-ref-9',
    })
  })

  it('submits visibility=public directly when default public_market is kept on cloud-only private miniapp (F2) and preserves retry on teamsLoadError (F7)', () => {
    const privateCloudItem: ArkmeMyExtensionItem = {
      ownedRef: 'cloud:mp-priv-pub',
      name: '专注番茄',
      description: '私有待上架',
      states: ['published'],
      halves: { host: false, client: false },
      published: {
        extensionId: 'mp-priv-pub',
        version: '1.0.0',
        visibility: 'private',
        artifactKind: 'arkme-miniapp',
      },
      publish: { allowed: false, reason: 'cloud-only' },
    }
    const teams: ArkmeTeam[] = [{
      teamRef: 'team-ref-1',
      name: '产研',
      jotmoId: 'rd',
      memberCount: 3,
      role: 'member',
    } as ArkmeTeam]
    const onSubmit = vi.fn<(val: ArkmeExtensionPublishFormValue) => void>()

    const el = renderNode(
      <ArkmeExtensionPublishDialog
        item={privateCloudItem}
        busy={false}
        error=""
        teams={teams}
        onCancel={() => undefined}
        onSubmit={onSubmit}
      />,
    )
    const form = el.querySelector('form')!
    act(() => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({
      visibility: 'public',
      publishAudience: 'public_market',
    })

    const onRetry = vi.fn()
    const errEl = renderNode(
      <ArkmeExtensionPublishDialog
        item={privateCloudItem}
        busy={false}
        error=""
        teams={[]}
        teamsLoadError="network timeout"
        onRetryTeams={onRetry}
        initialAudience="team_internal"
        onCancel={() => undefined}
        onSubmit={vi.fn()}
      />,
    )
    expect(errEl.querySelector('[data-publish-teams-error="true"]')).toBeTruthy()
    const retryBtn = errEl.querySelector<HTMLButtonElement>('[data-publish-teams-retry="true"]')
    expect(retryBtn).toBeTruthy()
    act(() => { retryBtn!.click() })
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('keeps 下架 action and 团队内部 badge on MyMiniAppCard even when team miniapp is unhealthy (F6)', () => {
    const unhealthyTeamItem: ArkmeMyExtensionItem = {
      ownedRef: 'cloud:mp-team-unhealthy',
      name: '团队异常工具',
      description: '测试异常态',
      states: ['published'],
      halves: { host: false, client: false },
      published: {
        extensionId: 'mp-team-unhealthy',
        version: '1.0.0',
        visibility: 'team',
        status: 'suspended',
        artifactKind: 'arkme-miniapp',
      },
      publish: { allowed: false, reason: 'cloud-only' },
    }
    const onUnpublish = vi.fn()
    const el = renderNode(
      <MyMiniAppCard
        item={unhealthyTeamItem}
        showCategoryBadge={false}
        pendingUpgrades={[]}
        opening={false}
        unpublishing={false}
        canUnpublish={true}
        onOpen={() => undefined}
        onOpenDetail={() => undefined}
        onPublish={() => undefined}
        onUnpublish={onUnpublish}
        onUpgrade={() => undefined}
        onShowPeople={() => undefined}
      />,
    )
    expect(el.textContent).toContain('团队内部')
    expect(el.textContent).not.toContain('私有 · 可发布')
    const unpubBtn = el.querySelector<HTMLButtonElement>('[data-my-miniapp-unpublish="mp-team-unhealthy"]')
    expect(unpubBtn).toBeTruthy()
    act(() => { unpubBtn!.click() })
    expect(onUnpublish).toHaveBeenCalledTimes(1)
  })

  it('follows next_cursor across multiple pages and deduplicates candidates in ArkmeTeamPublishMiniAppModal (F4)', async () => {
    const cursors: Array<string | undefined> = []
    vi.spyOn(clientApi, 'callArkme').mockImplementation(async (op, params) => {
      if (op === 'extensions.my-list') {
        const cursor = (params as { cursor?: string } | undefined)?.cursor
        cursors.push(cursor)
        if (!cursor) {
          return {
            items: [{
              extension_id: 'mp-p1',
              name: '第一页私有',
              description: 'p1',
              visibility: 'private',
              status: 'active',
              artifact_kind: 'arkme-miniapp',
              latest_stable_version: '1.0.0',
            }],
            total: 2,
            next_cursor: 'cursor-page-2',
          }
        }
        return {
          items: [
            {
              extension_id: 'mp-p1',
              name: '第一页私有重复',
              description: 'dup',
              visibility: 'private',
              status: 'active',
              artifact_kind: 'arkme-miniapp',
              latest_stable_version: '1.0.0',
            },
            {
              extension_id: 'mp-p2',
              name: '第二页私有',
              description: 'p2',
              visibility: 'private',
              status: 'active',
              artifact_kind: 'arkme-miniapp',
              latest_stable_version: '1.1.0',
            },
          ],
          total: 2,
        }
      }
      return {}
    })

    const el = renderNode(
      <ArkmeTeamPublishMiniAppModal
        accountKey="test:11"
        teamRef="team-ref-42"
        teamName="测试团队"
        onPublished={() => undefined}
        onClose={() => undefined}
      />,
    )
    await flushPromises(8)

    expect(cursors).toEqual([undefined, 'cursor-page-2'])
    expect(el.querySelectorAll('[data-team-publish-candidate]').length).toBe(2)
    expect(el.textContent).toContain('第一页私有')
    expect(el.textContent).toContain('第二页私有')
  })
})
