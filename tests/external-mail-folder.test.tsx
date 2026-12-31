// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArkmeSourceItem } from '../src/types.js'
import {
  filterExternalMailSourcesForChatFilter,
  isPendingEmailSource,
  resolveExternalMailAutoExpandToken,
  shouldFoldSourceIntoExternalMailFolder,
  shouldShowExternalMailFolderForFilter,
  summarizeExternalMailSources,
} from '../src/client/external-mail-folder.js'
import { arkmeMailMiniApp } from '../src/client/mail-miniapp-controller.js'
import { TeamWorkspaceDirectory } from '../src/client/TeamWorkspaceDirectory.js'
import { TeamConversationDirectory } from '../src/client/TeamConversationDirectory.js'

const workspaceSource = readFileSync(
  resolve(process.cwd(), 'src/client/ArkmeVirtualWorkspace.tsx'),
  'utf8',
)

const apiMocks = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('../src/client/api.js', () => ({ callArkme: apiMocks.call }))
vi.mock('../src/client/team-conversation-directory.js', async original => {
  const actual = await original<typeof import('../src/client/team-conversation-directory.js')>()
  let cachedLegacy: ReturnType<typeof actual.readTeamDirectory> | undefined
  return {
    ...actual,
    readTeamDirectory: (accountKey: string) => {
      if (accountKey === 'test:11:legacy') {
        if (!cachedLegacy) {
          cachedLegacy = { ...actual.readTeamDirectory(accountKey), hasLoaded: true, workspaceSupported: false, hasMore: false }
        }
        return cachedLegacy
      }
      return actual.readTeamDirectory(accountKey)
    },
  }
})

function makeSource(overrides: Partial<ArkmeSourceItem> = {}): ArkmeSourceItem {
  return {
    sourceRef: 'src_1',
    sourceKey: 'chat_1',
    kind: 'private_chat',
    displayName: '测试联系人',
    unreadCount: 0,
    activeAtMillis: 1_735_000_000_000,
    ...overrides,
  } as ArkmeSourceItem
}

describe('Desktop external mail folder folding parity', () => {
  it('folds unpinned pending_email and externalMailFolded rows while keeping pinned & human chats outside', () => {
    const strangerMuted = makeSource({
      sourceRef: 'src_stranger',
      sourceKey: 'maile_stranger',
      displayName: '陌生来信',
      directPairKey: 'pending_email:11:stranger@corp.com',
      externalMailFolded: true,
      isMuted: true,
      unreadCount: 2,
      activeAtMillis: 1_735_000_001_000,
      latestPreview: '✉️ [邮件] 推广活动',
    })
    const repliedUnmuted = makeSource({
      sourceRef: 'src_replied',
      sourceKey: 'maile_replied',
      displayName: '合作客户',
      directPairKey: 'pending_email:11:partner@corp.com',
      externalMailFolded: false,
      isMuted: false,
      unreadCount: 3,
      activeAtMillis: 1_735_000_002_000,
      latestPreview: '✉️ [邮件] 合同确认',
    })
    const readUnmuted = makeSource({
      sourceRef: 'src_read',
      sourceKey: 'maile_read',
      displayName: '已读客户',
      directPairKey: 'pending_email:11:read@corp.com',
      externalMailFolded: false,
      isMuted: false,
      unreadCount: 0,
      activeAtMillis: 1_735_000_000_500,
    })
    const pinnedVip = makeSource({
      sourceRef: 'src_vip',
      sourceKey: 'maile_vip',
      displayName: 'VIP 外部邮箱',
      directPairKey: 'pending_email:11:vip@corp.com',
      externalMailFolded: false,
      unreadCount: 1,
    })
    const humanWithEmail = makeSource({
      sourceRef: 'src_human',
      sourceKey: 'maild_human',
      displayName: '真人好友',
      directPairKey: 'direct:11:22',
      counterpartEmail: 'friend@corp.com',
      unreadCount: 1,
    })

    expect(isPendingEmailSource(strangerMuted)).toBe(true)
    expect(isPendingEmailSource(repliedUnmuted)).toBe(true)
    expect(isPendingEmailSource(humanWithEmail)).toBe(false)

    expect(shouldFoldSourceIntoExternalMailFolder(strangerMuted, false)).toBe(true)
    expect(shouldFoldSourceIntoExternalMailFolder(repliedUnmuted, false)).toBe(true)
    expect(shouldFoldSourceIntoExternalMailFolder(pinnedVip, true)).toBe(false)
    expect(shouldFoldSourceIntoExternalMailFolder(humanWithEmail, false)).toBe(false)

    // Mixed muted + unmuted unread shows unmuted numeric badge
    const summary = summarizeExternalMailSources([strangerMuted, repliedUnmuted, readUnmuted])
    expect(summary).not.toBeNull()
    expect(summary?.count).toBe(3)
    expect(summary?.totalUnread).toBe(5)
    expect(summary?.unmutedUnread).toBe(3)
    expect(summary?.allMuted).toBe(false)
    expect(summary?.effectiveMuted).toBe(false)
    expect(summary?.showsMutedRedDot).toBe(false)
    expect(summary?.displayUnread).toBe(3)
    expect(summary?.latestAtMillis).toBe(1_735_000_002_000)
    expect(summary?.previewText).toBe('✉️ [邮件] 合同确认')

    // All-read unmuted row MUST NOT falsely show muted state / mute icon (F1 regression guard)
    const allReadSummary = summarizeExternalMailSources([readUnmuted])
    expect(allReadSummary?.totalUnread).toBe(0)
    expect(allReadSummary?.allMuted).toBe(false)
    expect(allReadSummary?.effectiveMuted).toBe(false)
    expect(allReadSummary?.showsMutedRedDot).toBe(false)

    // All-muted with unread shows muted red dot
    const mutedSummary = summarizeExternalMailSources([strangerMuted])
    expect(mutedSummary?.allMuted).toBe(true)
    expect(mutedSummary?.effectiveMuted).toBe(true)
    expect(mutedSummary?.showsMutedRedDot).toBe(true)
    expect(mutedSummary?.displayUnread).toBe(2)

    // externalMailFolded=true without isMuted still respects real mute/badge consistency (F5)
    const foldedButUnmuted = makeSource({
      sourceRef: 'src_fu',
      sourceKey: 'maile_fu',
      externalMailFolded: true,
      isMuted: false,
      unreadCount: 2,
    })
    const fuSummary = summarizeExternalMailSources([foldedButUnmuted])
    expect(fuSummary?.effectiveMuted).toBe(false)
    expect(fuSummary?.unmutedUnread).toBe(2)

    // Filter visibility & sub-row filtering parity (F4)
    expect(shouldShowExternalMailFolderForFilter('all', summary)).toBe(true)
    expect(shouldShowExternalMailFolderForFilter('personal', summary)).toBe(true)
    expect(shouldShowExternalMailFolderForFilter('unread', summary)).toBe(true)
    expect(shouldShowExternalMailFolderForFilter('team', summary)).toBe(false)
    expect(shouldShowExternalMailFolderForFilter('unread', mutedSummary)).toBe(false)
    expect(shouldShowExternalMailFolderForFilter('unread', allReadSummary)).toBe(false)

    const unreadFiltered = filterExternalMailSourcesForChatFilter([strangerMuted, repliedUnmuted, readUnmuted], 'unread')
    expect(unreadFiltered.map(r => r.sourceRef)).toEqual(['src_replied'])
    expect(filterExternalMailSourcesForChatFilter([strangerMuted, repliedUnmuted], 'team')).toEqual([])
  })

  it('produces auto-expand tokens only on target change so manual collapse is never reverted', () => {
    const folded = new Set(['maile_1', 'maile_2'])
    const firstSelect = resolveExternalMailAutoExpandToken({
      foldedKeys: folded,
      selectedSourceIdentity: 'maile_1',
    })
    expect(firstSelect).toBe('select:maile_1')
    // Same selected target yields identical token -> effect skips re-expanding after manual collapse
    const repeatedSelect = resolveExternalMailAutoExpandToken({
      foldedKeys: folded,
      selectedSourceIdentity: 'maile_1',
    })
    expect(repeatedSelect).toBe(firstSelect)
    // New unread jump revision produces a distinct token -> re-expands drawer cleanly
    const jump1 = resolveExternalMailAutoExpandToken({
      foldedKeys: folded,
      selectedSourceIdentity: 'maile_1',
      unreadJumpKey: 'maile_2',
      unreadJumpRevision: 1,
    })
    expect(jump1).toBe('jump:1:maile_2')
    expect(jump1).not.toBe(firstSelect)
    const jump2 = resolveExternalMailAutoExpandToken({
      foldedKeys: folded,
      selectedSourceIdentity: 'maile_1',
      unreadJumpKey: 'maile_2',
      unreadJumpRevision: 2,
    })
    expect(jump2).toBe('jump:2:maile_2')
    expect(jump2).not.toBe(jump1)
    // Non-folded target yields empty token
    expect(resolveExternalMailAutoExpandToken({
      foldedKeys: folded,
      selectedSourceIdentity: 'direct_human',
    })).toBe('')
    // Verify effect does NOT re-trigger on externalMailExpanded toggle
    expect(workspaceSource).toContain('lastAutoExpandedMailTokenRef.current !== autoExpandMailToken')
    expect(workspaceSource).not.toContain('}, [externalMailExpanded,')
  })
})

describe('Desktop TeamWorkspaceDirectory team mailbox shortcut', () => {
  let host: HTMLDivElement
  let root: Root

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('IntersectionObserver', class {
      observe() {}
      disconnect() {}
    })
    apiMocks.call.mockReset()
    apiMocks.call.mockResolvedValue({ items: [], complete: true, hasMore: false })
    host = document.createElement('div')
    document.body.append(host)
    root = createRoot(host)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    vi.restoreAllMocks()
  })

  it('opens official mail-miniapp team-settings with channel.teamRef when clicking 团队邮箱', async () => {
    const openSpy = vi.spyOn(arkmeMailMiniApp, 'open').mockImplementation(() => {})
    await act(async () => {
      root.render(
        <TeamWorkspaceDirectory
          accountKey="test:11"
          teamRef="team_ref_7"
          channel={{
            teamRef: 'team_ref_7',
            name: '即我',
            jotmoId: 'jiwo',
            publicRef: 'pub_jiwo',
            link: 'https://www.jotmo.cc/team-message?channel=pub_jiwo',
            enabled: true,
            revision: 1,
            canManage: true,
          }}
          onBack={() => {}}
        />,
      )
    })
    const btn = host.querySelector<HTMLButtonElement>('[data-team-workspace-open-mail="jiwo"]')
    expect(btn).not.toBeNull()
    expect(btn?.disabled).toBe(false)
    await act(async () => {
      btn?.click()
    })
    expect(openSpy).toHaveBeenCalledWith({ route: 'team-settings', team_ref: 'team_ref_7' })
  })

  it('opens official mail-miniapp team-settings from fallback TeamConversationDirectory header', async () => {
    const openSpy = vi.spyOn(arkmeMailMiniApp, 'open').mockImplementation(() => {})
    await act(async () => {
      root.render(
        <TeamConversationDirectory
          accountKey="test:11:legacy"
          folder={{
            channel: {
              teamRef: 'team_ref_8',
              name: '即我备用目录',
              jotmoId: 'jiwo_legacy',
              publicRef: 'pub_jiwo_legacy',
              link: 'https://www.jotmo.cc/team-message?channel=pub_jiwo_legacy',
              enabled: true,
              revision: 1,
              canManage: true,
            },
          }}
          onBack={() => {}}
        />,
      )
    })
    const btn = host.querySelector<HTMLButtonElement>('[data-team-directory-open-mail="jiwo_legacy"]')
    expect(btn).not.toBeNull()
    expect(btn?.disabled).toBe(false)
    await act(async () => {
      btn?.click()
    })
    expect(openSpy).toHaveBeenCalledWith({ route: 'team-settings', team_ref: 'team_ref_8' })
  })
})
