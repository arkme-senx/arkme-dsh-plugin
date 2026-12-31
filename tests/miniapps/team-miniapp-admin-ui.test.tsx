// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import * as clientApi from '../../src/client/api.js'
import { TeamMiniAppManageModal } from '../../src/client/team-phase1/TeamMiniAppManageModal.js'
import { ArkmeExtensionPublishDialog } from '../../src/client/ArkmeExtensionPublishDialog.js'
import { MyMiniAppCard } from '../../src/client/ArkmeUnifiedMarketCards.js'

const SAMPLE_EXT = 'mp-11111111111111111111111111111111'

describe('Team MiniApp Admin Browser UI', () => {
  it('renders capability-driven actions in TeamMiniAppManageModal and unlocks direct team <-> public switch in ArkmeExtensionPublishDialog', async () => {
    const managedList = {
      team_ref: 'teamref_ok',
      team_name: '核心研发团队',
      state_filter: 'published',
      total: 1,
      items: [{
        extension_id: SAMPLE_EXT,
        team_ref: 'teamref_ok',
        name: '团队工单助手',
        description: '内部工单流转',
        visibility: 'team',
        status: 'active',
        ownership_type: 'team',
        release_state: 'team',
        publisher_type: 'team',
        latest_version: '1.2.0',
        latest_draft_version: '1.3.0',
        visibility_revision: 3,
        created_at: 1700000000000,
        updated_at: 1700000010000,
        can_manage_team: true,
        can_update_team: true,
        can_read_source: true,
        can_edit_metadata: true,
        can_manage_media: true,
        can_push_draft: true,
        can_publish_team: true,
        can_publish_public: true,
        can_unpublish: true,
        can_rotate_share: false,
        can_trash: true,
        can_restore: false,
        can_purge: false,
        can_customize: true,
      }],
      has_more: false,
    }

    const prevActEnv = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const callArkmeSpy = vi.spyOn(clientApi, 'callArkme').mockImplementation(async (operation: string) => {
      if (operation === 'miniapps.team.manage-list') return managedList as never
      return {} as never
    })
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    try {
      await act(async () => {
        root.render(createElement(TeamMiniAppManageModal, {
          accountKey: 'test:1',
          teamRef: 'teamref_ok',
          teamName: '核心研发团队',
          onOpenMiniApp: () => {},
          onChanged: () => {},
          onClose: () => {},
        }))
      })
      await act(async () => { await new Promise(r => setTimeout(r, 20)) })
      expect(callArkmeSpy).toHaveBeenCalledWith('miniapps.team.manage-list', expect.objectContaining({
        teamRef: 'teamref_ok',
        stateFilter: 'published',
      }), expect.anything())
      expect(container.textContent).toContain('团队工单助手')
      expect(container.textContent).toContain('编辑信息')
      expect(container.textContent).toContain('AI 换图标')
      expect(container.textContent).toContain('公开上架')
      expect(container.textContent).toContain('发布草稿 v1.3.0 到团队')
      expect(container.textContent).toContain('公开草稿 v1.3.0')
      expect(container.textContent).toContain('下架')
      expect(container.textContent).toContain('移入回收站')

      // F4: Clicking stable 「公开上架」 MUST submit stable version 1.2.0 (NOT unreviewed draft 1.3.0)
      const publishPublicBtn = container.querySelector('[data-team-miniapp-action="publish-public:' + SAMPLE_EXT + '"]') as HTMLButtonElement | null
      expect(publishPublicBtn).not.toBeNull()
      await act(async () => { publishPublicBtn!.click() })
      await act(async () => { await new Promise(r => setTimeout(r, 20)) })
      expect(callArkmeSpy).toHaveBeenCalledWith('miniapps.visibility.publish', expect.objectContaining({
        extensionId: SAMPLE_EXT,
        version: '1.2.0',
      }))

      // F4: Clicking explicit 「公开草稿 v1.3.0」 submits draft version 1.3.0
      const publishDraftBtn = container.querySelector('[data-team-miniapp-action="publish-public-draft:' + SAMPLE_EXT + '"]') as HTMLButtonElement | null
      expect(publishDraftBtn).not.toBeNull()
      await act(async () => { publishDraftBtn!.click() })
      await act(async () => { await new Promise(r => setTimeout(r, 20)) })
      expect(callArkmeSpy).toHaveBeenCalledWith('miniapps.visibility.publish', expect.objectContaining({
        extensionId: SAMPLE_EXT,
        version: '1.3.0',
      }))

      // F2: ArkmeExtensionPublishDialog allows team-internal MiniApp to switch directly to public_market
      // and NEVER submits availableTeams[0] when initialTeamRef is unknown for multi-team admins
      const submittedValues: Array<Record<string, unknown>> = []
      await act(async () => {
        root.render(createElement(ArkmeExtensionPublishDialog, {
          item: {
            ownedRef: `cloud:${SAMPLE_EXT}`,
            name: '团队工单助手',
            description: '内部工单流转',
            states: ['published'],
            halves: { host: false, client: false },
            published: {
              extensionId: SAMPLE_EXT,
              version: '1.2.0',
              visibility: 'team',
              artifactKind: 'arkme-miniapp',
            },
            publish: { allowed: false, reason: '已发布' },
          },
          busy: false,
          error: '',
          teams: [
            { teamRef: 'teamref_a', name: '团队 A', jotmoId: 'a' } as never,
            { teamRef: 'teamref_b', name: '团队 B', jotmoId: 'b' } as never,
          ],
          onCancel: () => {},
          onSubmit: val => { submittedValues.push(val as unknown as Record<string, unknown>) },
        }))
      })
      expect(container.textContent).toContain('公开上架到市集')
      expect(container.textContent).not.toContain('请先下架转回私有')
      const publicRadio = container.querySelector('input[value="public_market"]') as HTMLInputElement | null
      expect(publicRadio).not.toBeNull()
      await act(async () => { publicRadio!.click() })
      const form = container.querySelector('form') as HTMLFormElement | null
      await act(async () => { form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
      expect(submittedValues.length).toBe(1)
      expect(submittedValues[0]?.publishAudience).toBe('public_market')
      expect(submittedValues[0]?.teamRef).toBeUndefined()
    } finally {
      await act(async () => { root.unmount() })
      container.remove()
      callArkmeSpy.mockRestore()
      ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = prevActEnv
    }
  })

  it('guards trashed bulk purge by can_purge, real search filter, pending reload and reload failure (R1-F5, R2-F1, R2-F8)', async () => {
    const prevActEnv = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    let trashedCanPurge = false
    let holdUnfilteredReload: { resolve: (v: unknown) => void; reject: (e: Error) => void } | null = null
    let shouldHoldNextUnfilteredTrashed = false
    const makeTrashItem = (canPurge: boolean) => ({
      extension_id: SAMPLE_EXT,
      team_ref: 'teamref_ok',
      name: '已删小程序',
      description: 'desc',
      visibility: 'private',
      status: 'trashed',
      ownership_type: 'team',
      release_state: 'trashed',
      can_manage_team: true,
      can_update_team: false,
      can_read_source: false,
      can_edit_metadata: false,
      can_manage_media: false,
      can_push_draft: false,
      can_publish_team: false,
      can_publish_public: false,
      can_unpublish: false,
      can_rotate_share: false,
      can_trash: false,
      can_restore: true,
      can_purge: canPurge,
      can_customize: false,
    })
    const callArkmeSpy = vi.spyOn(clientApi, 'callArkme').mockImplementation(async (operation: string, params?: unknown) => {
      if (operation === 'miniapps.team.manage-list') {
        const p = (params ?? {}) as { stateFilter?: string; search?: string }
        if (p.stateFilter === 'trashed') {
          if (!p.search && shouldHoldNextUnfilteredTrashed) {
            shouldHoldNextUnfilteredTrashed = false
            return await new Promise((resolve, reject) => {
              holdUnfilteredReload = { resolve, reject }
            }) as never
          }
          return {
            team_ref: 'teamref_ok',
            state_filter: 'trashed',
            total: p.search ? 1 : 3,
            items: [makeTrashItem(trashedCanPurge)],
            has_more: false,
          } as never
        }
        return { team_ref: 'teamref_ok', state_filter: p.stateFilter ?? 'published', total: 0, items: [], has_more: false } as never
      }
      return {} as never
    })
    const setInputValue = (input: HTMLInputElement, value: string) => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    }
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    try {
      await act(async () => {
        root.render(createElement(TeamMiniAppManageModal, {
          accountKey: 'test:1',
          teamRef: 'teamref_ok',
          teamName: '核心研发团队',
          onOpenMiniApp: () => {},
          onChanged: () => {},
          onClose: () => {},
        }))
      })
      await act(async () => { await new Promise(r => setTimeout(r, 20)) })
      const trashedTab = container.querySelector('[data-team-miniapp-manage-tab="trashed"]') as HTMLButtonElement
      await act(async () => { trashedTab.click() })
      await act(async () => { await new Promise(r => setTimeout(r, 20)) })
      // can_purge=false -> bulk purge button MUST NOT render
      expect(container.querySelector('[data-team-miniapp-purge-all="true"]')).toBeNull()

      // Enable can_purge=true and reload trashed tab -> unfiltered purge-all renders with total=3
      trashedCanPurge = true
      const publishedTab = container.querySelector('[data-team-miniapp-manage-tab="published"]') as HTMLButtonElement
      await act(async () => { publishedTab.click() })
      await act(async () => { await new Promise(r => setTimeout(r, 20)) })
      await act(async () => { trashedTab.click() })
      await act(async () => { await new Promise(r => setTimeout(r, 20)) })
      expect(container.querySelector('[data-team-miniapp-purge-all="true"]')).not.toBeNull()
      expect(container.textContent).toContain('共 3 个')

      // Type search keyword -> after 220ms debounce, bulk purge-all MUST be hidden while searching
      const searchInput = container.querySelector('[data-team-miniapp-manage-search="true"]') as HTMLInputElement
      await act(async () => { setInputValue(searchInput, '已删') })
      await act(async () => { await new Promise(r => setTimeout(r, 280)) })
      expect(container.querySelector('[data-team-miniapp-purge-all="true"]')).toBeNull()
      expect(container.textContent).toContain('清除搜索关键词')

      // Clear search while unfiltered reload is pending -> purge-all MUST stay hidden (cannot confirm stale search total=1)
      shouldHoldNextUnfilteredTrashed = true
      await act(async () => { setInputValue(searchInput, '') })
      await act(async () => { await new Promise(r => setTimeout(r, 280)) })
      expect(holdUnfilteredReload).not.toBeNull()
      expect(container.querySelector('[data-team-miniapp-purge-all="true"]')).toBeNull()

      // If unfiltered reload fails, purge-all MUST remain hidden (never retain stale search items/total)
      await act(async () => { holdUnfilteredReload!.reject(new Error('network error')) })
      await act(async () => { await new Promise(r => setTimeout(r, 20)) })
      expect(container.querySelector('[data-team-miniapp-purge-all="true"]')).toBeNull()
      expect(callArkmeSpy).not.toHaveBeenCalledWith('miniapps.trash.purge', expect.anything())

      // R3-F2: MyMiniAppCard hides governance buttons by default on team-internal cards without authoritative caps,
      // and exposes 「切换范围」 + 「下架」 only when explicitly authorized by server capabilities
      const onPublish = vi.fn()
      const baseTeamCardItem = {
        ownedRef: `cloud:${SAMPLE_EXT}`,
        name: '团队工单助手',
        description: 'desc',
        states: ['published' as const],
        halves: { host: false, client: false },
        published: {
          extensionId: SAMPLE_EXT,
          version: '1.2.0',
          visibility: 'team' as const,
          artifactKind: 'arkme-miniapp' as const,
        },
        publish: { allowed: false, reason: '已发布' },
      }
      await act(async () => {
        root.render(createElement(MyMiniAppCard, {
          item: baseTeamCardItem,
          showCategoryBadge: false,
          pendingUpgrades: [],
          opening: false,
          unpublishing: false,
          onOpen: () => {},
          onPublish,
          onUnpublish: () => {},
          onOpenDetail: () => {},
          onUpgrade: () => {},
        }))
      })
      expect(container.querySelector('[data-my-miniapp-switch-visibility="' + SAMPLE_EXT + '"]')).toBeNull()
      expect(container.querySelector('[data-my-miniapp-unpublish="' + SAMPLE_EXT + '"]')).toBeNull()

      await act(async () => {
        root.render(createElement(MyMiniAppCard, {
          item: baseTeamCardItem,
          showCategoryBadge: false,
          pendingUpgrades: [],
          opening: false,
          unpublishing: false,
          canSwitchVisibility: true,
          canUnpublish: true,
          onOpen: () => {},
          onPublish,
          onUnpublish: () => {},
          onOpenDetail: () => {},
          onUpgrade: () => {},
        }))
      })
      const switchBtn = container.querySelector('[data-my-miniapp-switch-visibility="' + SAMPLE_EXT + '"]') as HTMLButtonElement | null
      expect(switchBtn).not.toBeNull()
      expect(container.querySelector('[data-my-miniapp-unpublish="' + SAMPLE_EXT + '"]')).not.toBeNull()
      await act(async () => { switchBtn!.click() })
      expect(onPublish).toHaveBeenCalledTimes(1)

      // R3-F1: Promoting an existing 12+ team MiniApp to public MUST preserve 12+ (never implicitly downgrade to 4+)
      const submittedValues: Array<Record<string, unknown>> = []
      await act(async () => {
        root.render(createElement(ArkmeExtensionPublishDialog, {
          key: 'age-12',
          item: baseTeamCardItem,
          busy: false,
          error: '',
          teams: [{ teamRef: 'teamref_ok', name: '核心研发团队', role: 1 } as never],
          initialAudience: 'public_market',
          initialTeamRef: 'teamref_ok',
          initialAgeRating: '12+',
          onCancel: () => {},
          onSubmit: val => { submittedValues.push(val as unknown as Record<string, unknown>) },
        }))
      })
      const formEl = container.querySelector('form') as HTMLFormElement
      await act(async () => { formEl.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
      expect(submittedValues[0]?.ageRating).toBe('12+')

      // And when initialAgeRating is unknown and untouched, public submit MUST omit ageRating instead of sending 4+
      await act(async () => {
        root.render(createElement(ArkmeExtensionPublishDialog, {
          key: 'age-unknown',
          item: baseTeamCardItem,
          busy: false,
          error: '',
          teams: [{ teamRef: 'teamref_ok', name: '核心研发团队', role: 1 } as never],
          initialAudience: 'public_market',
          initialTeamRef: 'teamref_ok',
          onCancel: () => {},
          onSubmit: val => { submittedValues.push(val as unknown as Record<string, unknown>) },
        }))
      })
      const formEl2 = container.querySelector('form') as HTMLFormElement
      await act(async () => { formEl2.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })) })
      expect(submittedValues[1]?.ageRating).toBeUndefined()
    } finally {
      await act(async () => { root.unmount() })
      container.remove()
      callArkmeSpy.mockRestore()
      ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = prevActEnv
    }
  })
})
