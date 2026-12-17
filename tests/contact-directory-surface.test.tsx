import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it, vi } from 'vitest'
import type { ArkmeDirectoryItem, ArkmeDirectoryPage, ArkmeDirectorySectionKind } from '../src/types.js'
import {
  ContactDirectorySurface,
  ContactDirectoryContent,
  DirectoryItemRow,
  directoryStateForAccount,
} from '../src/client/redesign/contacts/ContactDirectorySurface.js'
import { invalidateTeamMessages } from '../src/client/team-messaging-events.js'
import { CollapsibleDirectorySection } from '../src/client/redesign/contacts/CollapsibleDirectorySection.js'
import {
  CONTACT_DIRECTORY_SECTION_ORDER,
  contactDirectoryReducer,
  createContactDirectoryState,
  type ContactDirectorySectionState,
  type ContactDirectoryState,
} from '../src/client/redesign/contacts/contact-directory-state.js'

const botSummary = {
  botRef: 'bot-ref', name: '旅行助手', provider: 'webhook', description: '', status: 'online',
  directChatAvailable: true, privateChatOutboundEnabled: true, conversationProjection: 'chat',
} as const

const items: Record<ArkmeDirectorySectionKind, ArkmeDirectoryItem[]> = {
  groups: [{ kind: 'group', sourceRef: 'group-ref', displayName: '产品共创' }],
  bots: [{ kind: 'bot', bot: botSummary }],
  'unmarked-speakers': [{
    kind: 'unmarked-speaker', candidateRef: 'candidate-ref', speakerToken: 'B', displayName: '说话人 B', subtitle: '3 天 · 最新：今天 09:28',
  }],
  teams: [{ kind: 'team', teamRef: `team_v1_${'a'.repeat(32)}`, displayName: 'Arkme 产品组', publicId: 'arkme_team', role: 'member' }],
  'manual-speakers': [{ kind: 'manual-speaker', speakerKey: 'manual-1', speakerRef: 'manual-ref', displayName: '设计伙伴' }],
  contacts: [
    { kind: 'contact', contactRef: 'alice', displayName: 'Alice', nickname: 'Alice', remark: '', letter: 'A' },
    { kind: 'contact', contactRef: 'zhang', displayName: '张三', nickname: '张三', remark: '', letter: 'Z' },
    { kind: 'contact', contactRef: 'hash', displayName: '😀', nickname: '', remark: '', letter: '#' },
  ],
}

function readyState(): ContactDirectoryState {
  let state = createContactDirectoryState('account-a')
  for (const [index, section] of CONTACT_DIRECTORY_SECTION_ORDER.entries()) {
    state = contactDirectoryReducer(state, {
      type: 'set-expanded', section, expanded: true,
    })
    state = contactDirectoryReducer(state, {
      type: 'load-start', section, accountKey: 'account-a', generation: index + 1, mode: 'replace',
    })
    const page: ArkmeDirectoryPage = {
      section,
      items: items[section],
      total: section === 'contacts' ? 25 : index + 2,
      hasMore: section === 'contacts',
      ...(section === 'contacts' ? { nextCursor: 'contacts-next' } : {}),
    }
    state = contactDirectoryReducer(state, {
      type: 'load-success', section, accountKey: 'account-a', generation: index + 1, mode: 'replace', page,
    })
  }
  return contactDirectoryReducer(state, {
    type: 'select', selection: { kind: 'contact', contactRef: 'zhang' },
  })
}

describe('ContactDirectorySurface content', () => {
  it('hides the previous account state synchronously before reset effects run', () => {
    const previous = readyState()

    expect(directoryStateForAccount(previous, 'account-a')).toBe(previous)
    const next = directoryStateForAccount(previous, 'account-b')
    expect(next.accountKey).toBe('account-b')
    expect(next.selection).toEqual({ kind: 'none' })
    expect(CONTACT_DIRECTORY_SECTION_ORDER.flatMap(section => next.sections[section].items)).toEqual([])
  })

  it('renders the five section headings in order with counts and controlled expansion semantics', () => {
    const state = readyState()
    state.sections.bots.expanded = false
    const markup = renderToStaticMarkup(<ContactDirectoryContent
      state={state}
      onToggle={() => undefined}
      onRetry={() => undefined}
      onLoadMore={() => undefined}
      onSelect={() => undefined}
      onOpenGroup={() => undefined}
      onOpenBot={() => undefined}
    />)

    expect(markup).not.toContain('未标记说话人')
    const headings = ['群聊', 'Bot', '团队', '手动说话人', '联系人']
    expect(headings.map(heading => markup.indexOf(`<strong>${heading}</strong>`)))
      .toEqual([...headings.map(heading => markup.indexOf(`<strong>${heading}</strong>`))].sort((a, b) => a - b))
    expect(markup).toContain('data-directory-section="groups"')
    expect(markup).toContain('aria-controls="arkme-directory-section-groups"')
    expect(markup).toContain('id="arkme-directory-section-bots"')
    expect(markup).toContain('aria-expanded="false"')
    expect(markup).toContain('<strong>群聊</strong></span><span class="arkme-contact-directory-count">2</span>')
    expect(markup).toContain('<strong>联系人</strong></span><span class="arkme-contact-directory-count">25</span>')
  })

  it('groups contacts under A–Z/# labels and marks only the selected actionable row current', () => {
    const markup = renderToStaticMarkup(<ContactDirectoryContent
      state={readyState()}
      onToggle={() => undefined}
      onRetry={() => undefined}
      onLoadMore={() => undefined}
      onSelect={() => undefined}
      onOpenGroup={() => undefined}
      onOpenBot={() => undefined}
    />)

    expect(markup).toContain('data-directory-letter="A"')
    expect(markup).toContain('data-directory-letter="Z"')
    expect(markup).toContain('data-directory-letter="#"')
    expect(markup.indexOf('data-directory-letter="A"')).toBeLessThan(markup.indexOf('data-directory-letter="Z"'))
    expect(markup.indexOf('data-directory-letter="Z"')).toBeLessThan(markup.indexOf('data-directory-letter="#"'))
    expect(markup).toContain('aria-label="😀的头像"')
    expect(markup).not.toContain('�')
    expect(markup).toContain('data-directory-row-ref="zhang" aria-current="true"')
    expect(markup).toContain('data-directory-row-ref="alice" aria-current="false"')
  })

  it('uses the shared Arkme avatar treatment and does not repeat Bot as row copy', () => {
    const contactMarkup = renderToStaticMarkup(<DirectoryItemRow
      item={{ ...items.contacts[0]!, avatarRef: 'avatar-ref' }}
      selected={false}
      onOpenGroup={() => undefined}
      onOpenBot={() => undefined}
      onSelect={() => undefined}
    />)
    const botMarkup = renderToStaticMarkup(<DirectoryItemRow
      item={items.bots[0]!}
      selected={false}
      onOpenGroup={() => undefined}
      onOpenBot={() => undefined}
      onSelect={() => undefined}
    />)

    expect(contactMarkup).toContain('class="arkme-contact-directory-avatar"')
    expect(contactMarkup).toContain('aria-label="Alice的头像"')
    expect(botMarkup).not.toContain('<small>Bot</small>')
  })

  it('renders contacts as one line with remark, nickname, then display name priority', () => {
    const renderContact = (item: Extract<ArkmeDirectoryItem, { kind: 'contact' }>) => renderToStaticMarkup(<DirectoryItemRow
      item={item}
      selected={false}
      onOpenGroup={() => undefined}
      onOpenBot={() => undefined}
      onSelect={() => undefined}
    />)
    const base = {
      kind: 'contact' as const,
      contactRef: 'contact-ref',
      displayName: '显示名称',
      nickname: '联系人昵称',
      remark: '项目伙伴',
      letter: 'X',
    }

    const withRemark = renderContact(base)
    const withGeneratedAvatar = renderContact({ ...base, avatarFallback: { kind: 'phone_default', colorIndex: 3, label: '林' } })
    expect(withGeneratedAvatar).toContain('>林<')
    const withNickname = renderContact({ ...base, remark: '' })
    const withDisplayName = renderContact({ ...base, remark: '', nickname: '' })

    expect(withRemark).toContain('<strong>项目伙伴</strong>')
    expect(withRemark).not.toContain('<small>')
    expect(withRemark).not.toContain('联系人昵称')
    expect(withNickname).toContain('<strong>联系人昵称</strong>')
    expect(withNickname).not.toContain('<small>')
    expect(withDisplayName).toContain('<strong>显示名称</strong>')
    expect(withDisplayName).not.toContain('<small>')
  })

  it('renders group rows with the same member mosaic used by conversations', () => {
    const markup = renderToStaticMarkup(<DirectoryItemRow
      item={{
        kind: 'group', sourceRef: 'group-ref', displayName: '产品共创',
        groupAvatar: {
          memberCount: 2, strategy: 'recent_active', computedAtMillis: 123,
          slots: [{ fallback: { kind: 'default' } }, { fallback: { kind: 'default' } }],
        },
      } as ArkmeDirectoryItem}
      selected={false}
      onOpenGroup={() => undefined}
      onOpenBot={() => undefined}
      onSelect={() => undefined}
    />)

    expect(markup).toContain('data-arkme-group-avatar-count="2"')
    expect(markup).toContain('aria-label="产品共创的群聊头像"')
  })

  it('renders every Bot row as a circular robot avatar', () => {
    const markup = renderToStaticMarkup(<DirectoryItemRow
      item={{
        kind: 'bot', bot: { ...botSummary, avatarRef: 'ignored-bot-avatar' },
      }}
      selected={false}
      onOpenGroup={() => undefined}
      onOpenBot={() => undefined}
      onSelect={() => undefined}
    />)
    const speakerMarkup = renderToStaticMarkup(<DirectoryItemRow
      item={{ kind: 'unmarked-speaker', candidateRef: 'speaker-ref', displayName: '说话人 H', subtitle: '' }}
      selected={false}
      onOpenGroup={() => undefined}
      onOpenBot={() => undefined}
      onSelect={() => undefined}
    />)
    const sharedDefaultFrame = 'background:var(--dsw-alias-bg-module-platform, var(--dsw-alias-bg-layer-1, #f5f6f8));color:var(--dsw-alias-label-caption, #a3a8ae)'

    expect(markup).toContain('class="arkme-contact-directory-avatar is-bot"')
    expect(markup).toContain('role="img"')
    expect(markup).toContain('aria-label="旅行助手的机器人头像"')
    expect(markup).toContain('<svg width="25.840000000000003" height="25.840000000000003" viewBox="0 0 24 24"')
    expect(markup).toContain('<rect x="6.5" y="6.5" width="11" height="11" rx="0.75"')
    expect(markup.match(/<circle/g)).toHaveLength(2)
    expect(markup).toContain('stroke-linecap="round"')
    expect(markup).not.toContain('viewBox="0 0 256 256"')
    expect(markup).not.toContain('ignored-bot-avatar')
    expect(speakerMarkup).toContain('arkme-unmarked-speaker-token-avatar')
    expect(markup).toContain(sharedDefaultFrame)
  })

  it('uses the mobile speaker-token avatar instead of a generic person silhouette', () => {
    const markup = renderToStaticMarkup(<DirectoryItemRow
      item={items['unmarked-speakers'][0]!}
      selected={false}
      onOpenGroup={() => undefined}
      onOpenBot={() => undefined}
      onSelect={() => undefined}
    />)

    expect(markup).toContain('class="arkme-unmarked-speaker-token-avatar"')
    expect(markup).toContain('aria-label="说话人 B的说话人头像"')
    expect(markup).toContain('>B</span>')
    expect(markup).not.toContain('<path d="M4.5 20')
  })

  it('keeps the disclosure caret and section name in one leading title group', () => {
    const section = createElement(CollapsibleDirectorySection, {
      section: readyState().sections.contacts,
      label: '联系人',
      emptyLabel: '暂无联系人',
      onToggle: () => undefined,
      onRetry: () => undefined,
      onLoadMore: () => undefined,
      children: <div />,
    })
    const markup = renderToStaticMarkup(section)

    expect(markup).toContain('class="arkme-contact-directory-section-title"')
    expect(markup).toContain('<span class="arkme-contact-directory-caret"')
    expect(markup.indexOf('arkme-contact-directory-section-title')).toBeLessThan(markup.indexOf('arkme-contact-directory-count'))
  })

  it('offers a product refresh only after failure, without a manual pagination button', () => {
    const section: ContactDirectorySectionState = {
      ...readyState().sections.contacts,
      status: 'error',
      warning: '联系人加载失败',
      hasMore: true,
    }
    const onRetry = vi.fn()
    const onLoadMore = vi.fn()
    const content = createElement(CollapsibleDirectorySection, {
      section,
      label: '联系人',
      emptyLabel: '暂无联系人',
      onToggle: () => undefined,
      onRetry,
      onLoadMore,
      children: <div>保留的联系人</div>,
    })
    const markup = renderToStaticMarkup(content)

    expect(markup).toContain('保留的联系人')
    expect(markup).toContain('role="alert"')
    expect(markup).toContain('联系人加载失败')
    let renderer!: ReactTestRenderer
    act(() => { renderer = create(content) })
    try {
      const buttons = renderer.root.findAllByType('button')
      act(() => {
        buttons.find(button => button.children.join('') === '刷新')!.props.onClick()
      })
      expect(onRetry).toHaveBeenCalledOnce()
      expect(onLoadMore).not.toHaveBeenCalled()
      expect(markup).not.toContain('加载更多')
    } finally {
      act(() => { renderer.unmount() })
    }
  })

  it('selects every directory row without opening a conversation', () => {
    const onOpenGroup = vi.fn()
    const onOpenBot = vi.fn()
    const onSelect = vi.fn()

    for (const item of [items.groups[0], items.bots[0], items.contacts[0], items.teams[0], items['unmarked-speakers'][0]]) {
      if (item === undefined) throw new Error('fixture missing')
      const row = DirectoryItemRow({
        item,
        selected: false,
        onOpenGroup,
        onOpenBot,
        onSelect,
      }) as ReactElement<{ onClick?(): void }>
      expect(row.type).toBe('button')
      row.props.onClick?.()
    }

    expect(onOpenGroup).not.toHaveBeenCalled()
    expect(onSelect).toHaveBeenNthCalledWith(1, items.groups[0])
    expect(onOpenBot).not.toHaveBeenCalled()
    expect(onSelect).toHaveBeenNthCalledWith(2, items.bots[0])
    expect(onSelect).toHaveBeenNthCalledWith(3, { kind: 'contact', contactRef: 'alice' })
    expect(onSelect).toHaveBeenNthCalledWith(4, { kind: 'team', teamRef: `team_v1_${'a'.repeat(32)}` })
    expect(onSelect).toHaveBeenNthCalledWith(5, { kind: 'unmarked-speaker', candidateRef: 'candidate-ref' })
  })

  it('renders Team rows as selectable buttons using only the opaque Team reference', () => {
    const team = items.teams[0]
    if (team === undefined) throw new Error('fixture missing')
    const row = DirectoryItemRow({
      item: team,
      selected: true,
      onOpenGroup: vi.fn(),
      onOpenBot: vi.fn(),
      onSelect: vi.fn(),
    }) as ReactElement<Record<string, unknown>>
    const markup = renderToStaticMarkup(row)

    expect(row.type).toBe('button')
    expect(row.props.onClick).toBeTypeOf('function')
    expect(row.props['aria-current']).toBe(true)
    expect(markup).toContain('data-directory-row-kind="team"')
    expect(markup).toContain('data-directory-row-ref="team_v1_')
    expect(markup).toContain('aria-current="true"')
  })

  it('renders the shared team avatar presentation in directory rows', () => {
    const team = items.teams[0]
    if (team === undefined) throw new Error('fixture missing')
    const markup = renderToStaticMarkup(<DirectoryItemRow
      item={team}
      selected={false}
      onOpenGroup={() => undefined}
      onOpenBot={() => undefined}
      onSelect={() => undefined}
    />)

    expect(markup).toContain('class="arkme-contact-directory-avatar is-team"')
    expect(markup).toContain('role="img"')
    expect(markup).toContain('aria-label="Arkme 产品组的团队头像"')
    expect(markup).toContain('arkme-team-name-avatar')
    expect(markup).toContain('>AR</span>')
  })

  it('loads only the visible sections and completes the cache without waiting for speakers', async () => {
    const loadPage = vi.fn(async (section: ArkmeDirectorySectionKind): Promise<ArkmeDirectoryPage> => ({
      section, items: [], total: 0, hasMore: false,
    }))
    const onStateChange = vi.fn()
    const props = {
      accountKey: 'account-a',
      onSelectionChange: vi.fn(), onOpenGroup: vi.fn(), onOpenBot: vi.fn(),
      onStateChange, loadPage,
    }
    let renderer!: ReactTestRenderer
    await act(async () => { renderer = create(<ContactDirectorySurface {...props} />) })
    expect(loadPage.mock.calls.map(call => call[0])).toEqual(['groups', 'bots', 'teams', 'manual-speakers', 'contacts'])
    expect(onStateChange.mock.calls.at(-1)?.[1]).toBe(true)
    const initialState = onStateChange.mock.calls.at(-1)![0] as ContactDirectoryState
    expect(initialState.sections['unmarked-speakers'].status).toBe('idle')
    expect(renderer.root.findAllByProps({ 'data-directory-section': 'unmarked-speakers' })).toHaveLength(0)
    await act(async () => { renderer.unmount() })
    loadPage.mockClear()
    await act(async () => { renderer = create(<ContactDirectorySurface {...props} initialState={initialState} cacheFresh />) })
    expect(loadPage).not.toHaveBeenCalled()
    await act(async () => { renderer.unmount() })
  })

  it('keeps stale cached rows visible while replacing loaded sections in the background', async () => {
    let resolveContacts!: (page: ArkmeDirectoryPage) => void
    const contactsResponse = new Promise<ArkmeDirectoryPage>(resolve => { resolveContacts = resolve })
    const loadPage = vi.fn(async (
      section: ArkmeDirectorySectionKind,
      options: { limit: number; cursor?: string; countOnly?: boolean },
    ): Promise<ArkmeDirectoryPage> => {
      if (section === 'contacts' && options.countOnly !== true) return await contactsResponse
      return { section, items: options.countOnly === true ? [] : items[section], total: items[section].length, hasMore: false }
    })
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(<ContactDirectorySurface
        accountKey="account-a"
        initialState={readyState()}
        cacheFresh={false}
        selection={{ kind: 'none' }}
        onSelectionChange={() => undefined}
        onOpenGroup={() => undefined}
        onOpenBot={() => undefined}
        loadPage={loadPage}
      />)
      await Promise.resolve()
    })

    expect(renderer.root.findByProps({ 'data-directory-row-ref': 'alice' })).toBeDefined()
    expect(loadPage.mock.calls.filter(([section, options]) => section === 'contacts' && options.countOnly !== true)).toHaveLength(1)

    await act(async () => {
      resolveContacts({
        section: 'contacts', total: 1, hasMore: false,
        items: [{ kind: 'contact', contactRef: 'fresh', displayName: '最新联系人', nickname: '最新联系人', remark: '', letter: 'Z' }],
      })
      await Promise.resolve()
    })
    expect(renderer.root.findByProps({ 'data-directory-row-ref': 'fresh' })).toBeDefined()
    expect(renderer.root.findAllByProps({ 'data-directory-row-ref': 'alice' })).toHaveLength(0)
  })

  it('loads all five first pages on entry and does not reload a collapsed section when it opens', async () => {
    const loadPage = vi.fn(async (
      section: ArkmeDirectorySectionKind,
      options: { limit: number; cursor?: string; countOnly?: boolean },
    ): Promise<ArkmeDirectoryPage> => ({
      section,
      items: options.countOnly === true ? [] : items[section],
      total: section === 'contacts' ? 3 : 7,
      hasMore: false,
    }))
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(<ContactDirectorySurface
        accountKey="account-a"
        onSelectionChange={() => undefined}
        onOpenGroup={() => undefined}
        onOpenBot={() => undefined}
        loadPage={loadPage}
      />)
      await Promise.resolve()
    })

    expect(loadPage.mock.calls.map(([section, options]) => [section, options])).toEqual([
      ['groups', { limit: 50 }],
      ['bots', { limit: 50 }],
      ['teams', { limit: 50 }],
      ['manual-speakers', { limit: 50 }],
      ['contacts', { limit: 50 }],
    ])
    expect(renderer.root.findByProps({ 'data-directory-section': 'groups' })
      .findByProps({ className: 'arkme-contact-directory-count' }).children).toEqual(['7'])

    const groupHeader = renderer.root.findByProps({ 'data-directory-section': 'groups' }).findByType('button')
    await act(async () => { groupHeader.props.onClick(); await Promise.resolve() })
    expect(renderer.root.findByProps({ 'data-directory-row-ref': 'group-ref' })).toBeDefined()
    expect(loadPage.mock.calls.filter(([section]) => section === 'groups')).toHaveLength(1)
    await act(async () => { groupHeader.props.onClick(); groupHeader.props.onClick(); await Promise.resolve() })
    expect(loadPage.mock.calls.filter(([section]) => section === 'groups')).toHaveLength(1)
  })

  it('synchronizes a controlled Team selection once and keeps its opaque reference when control is released', async () => {
    const initialState = readyState()
    initialState.sections.contacts.hasMore = false
    initialState.sections.contacts.nextCursor = undefined
    const onStateChange = vi.fn()
    const sharedProps = {
      accountKey: 'account-a', initialState, cacheFresh: true,
      onSelectionChange: vi.fn(), onStateChange,
      onOpenGroup: vi.fn(), onOpenBot: vi.fn(),
      loadPage: vi.fn(),
    }
    const teamSelection = { kind: 'team' as const, teamRef: `team_v1_${'a'.repeat(32)}` }
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(<ContactDirectorySurface {...sharedProps} selection={teamSelection} />)
      await Promise.resolve()
    })
    expect(onStateChange).toHaveBeenCalledOnce()

    await act(async () => {
      renderer.update(<ContactDirectorySurface {...sharedProps} selection={{ ...teamSelection }} />)
      await Promise.resolve()
    })
    expect(onStateChange).toHaveBeenCalledOnce()

    await act(async () => {
      renderer.update(<ContactDirectorySurface {...sharedProps} />)
      await Promise.resolve()
    })
    expect(renderer.root.findByProps({ 'data-directory-row-ref': teamSelection.teamRef }).props['aria-current']).toBe(true)
  })

  it('loads later contact pages only when the scroll boundary requests them', async () => {
    const loadPage = vi.fn(async (
      section: ArkmeDirectorySectionKind,
      options: { limit: number; cursor?: string; countOnly?: boolean },
    ): Promise<ArkmeDirectoryPage> => {
      if (section === 'contacts' && options.cursor === undefined) return {
        section, total: 2, hasMore: true, nextCursor: 'contacts-page-2',
        items: [{ kind: 'contact', contactRef: 'contact-a', displayName: '阿一', nickname: '阿一', remark: '', letter: 'A' }],
      }
      if (section === 'contacts') return {
        section, total: 2, hasMore: false,
        items: [{ kind: 'contact', contactRef: 'contact-b', displayName: '白二', nickname: '白二', remark: '', letter: 'B' }],
      }
      if (section === 'groups') return {
        section, total: 2, hasMore: true, nextCursor: 'groups-page-2',
        items: [{ kind: 'group', sourceRef: 'group-a', displayName: '群聊一' }],
      }
      return { section, total: 0, hasMore: false, items: [] }
    })
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(<ContactDirectorySurface
        accountKey="account-a"
        onSelectionChange={() => undefined}
        onOpenGroup={() => undefined}
        onOpenBot={() => undefined}
        loadPage={loadPage}
      />)
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(loadPage.mock.calls.filter(([section]) => section === 'contacts')).toHaveLength(1)
    await act(async () => {
      renderer.root.findAllByType(CollapsibleDirectorySection).find(node => node.props.section.section === 'contacts')!.props.onLoadMore()
    })
    expect(loadPage.mock.calls.filter(([section]) => section === 'contacts').map(([, options]) => options))
      .toEqual([{ limit: 50 }, { limit: 50, cursor: 'contacts-page-2' }])
    expect(loadPage.mock.calls.filter(([section]) => section === 'groups')).toHaveLength(1)
    expect(renderer.root.findByProps({ 'data-directory-row-ref': 'contact-a' })).toBeDefined()
    expect(renderer.root.findByProps({ 'data-directory-row-ref': 'contact-b' })).toBeDefined()
    expect(renderer.root.findByProps({ 'data-directory-section': 'contacts' })
      .findAllByProps({ className: 'arkme-contact-directory-more' })).toHaveLength(0)
  })

  it('keeps the group title count at 137 across first-page and append responses', async () => {
    const groups = Array.from({ length: 50 }, (_, index) => ({
      kind: 'group' as const, sourceRef: `group-${String(index + 1)}`, displayName: `群聊 ${String(index + 1)}`,
    }))
    const loadPage = vi.fn(async (
      section: ArkmeDirectorySectionKind,
      options: { limit: number; cursor?: string; countOnly?: boolean },
    ): Promise<ArkmeDirectoryPage> => {
      if (section === 'groups' && options.cursor === undefined) {
        return { section, items: groups, total: 137, hasMore: true, nextCursor: 'page-2' }
      }
      if (section === 'groups') return {
        section, items: [{ kind: 'group', sourceRef: 'group-51', displayName: '群聊 51' }], total: 87, hasMore: false,
      }
      return { section, items: [], total: 0, hasMore: false }
    })
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(<ContactDirectorySurface
        accountKey="account-a"
        onSelectionChange={() => undefined}
        onOpenGroup={() => undefined}
        onOpenBot={() => undefined}
        loadPage={loadPage}
      />)
      await Promise.resolve()
    })
    const groupsSection = renderer.root.findByProps({ 'data-directory-section': 'groups' })
    const count = () => groupsSection.findByProps({ className: 'arkme-contact-directory-count' }).children
    expect(count()).toEqual(['137'])
    await act(async () => { groupsSection.findByType('button').props.onClick(); await Promise.resolve() })
    expect(count()).toEqual(['137'])
    await act(async () => {
      renderer.root.findAllByType(CollapsibleDirectorySection).find(node => node.props.section.section === 'groups')!.props.onLoadMore()
      await Promise.resolve()
    })
    expect(count()).toEqual(['137'])
  })


})

it('pauses automatic contact pagination while hidden and resumes without replacing the loaded page', async () => {
  let resolveFirst!: (page: ArkmeDirectoryPage) => void
  const loadPage = vi.fn(async (section: ArkmeDirectorySectionKind, options: { cursor?: string }) => {
    if (section !== 'contacts') return { section, items: [], total: 0, hasMore: false }
    if (!options.cursor) return await new Promise<ArkmeDirectoryPage>(resolve => { resolveFirst = resolve })
    return { section, items: [items.contacts[1]!], total: 2, hasMore: false }
  })
  const props = { accountKey: 'pause-account', onSelectionChange: vi.fn(), onOpenGroup: vi.fn(), onOpenBot: vi.fn(), loadPage }
  let view!: ReactTestRenderer
  await act(async () => { view = create(<ContactDirectorySurface {...props} />) })
  await act(async () => {
    view.update(<ContactDirectorySurface {...props} active={false} />)
    resolveFirst({ section: 'contacts', items: [items.contacts[0]!], total: 2, hasMore: true, nextCursor: 'next' })
  })
  expect(loadPage.mock.calls.filter(([section]) => section === 'contacts')).toHaveLength(1)
  expect(JSON.stringify(view.toJSON())).toContain('Alice')
  await act(async () => { view.update(<ContactDirectorySurface {...props} active />) })
  expect(loadPage.mock.calls.filter(([section]) => section === 'contacts')).toHaveLength(1)
  await act(async () => { view.root.findAllByType(CollapsibleDirectorySection).find(node => node.props.section.section === 'contacts')!.props.onLoadMore() })
  expect(loadPage.mock.calls.filter(([section]) => section === 'contacts')).toHaveLength(2)
  expect(JSON.stringify(view.toJSON())).toContain('Alice')
  expect(JSON.stringify(view.toJSON())).toContain('张三')
  await act(async () => { view.unmount() })
})

describe('flattened team directory experience', () => {
  it('shows teams expanded by default with direct 1-click create and join buttons when 0 teams exist', async () => {
    const loadPage = vi.fn(async (section: ArkmeDirectorySectionKind): Promise<ArkmeDirectoryPage> => ({
      section, items: [], total: 0, hasMore: false,
    }))
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(<ContactDirectorySurface
        accountKey="empty-team-account"
        onSelectionChange={() => undefined}
        onOpenGroup={() => undefined}
        onOpenBot={() => undefined}
        loadPage={loadPage}
      />)
      await Promise.resolve()
    })
    const teamsSection = renderer.root.findByProps({ 'data-directory-section': 'teams' })
    expect(teamsSection.findByProps({ className: 'arkme-contact-directory-section-header' }).props['aria-expanded']).toBe(true)
    expect(teamsSection.findByProps({ 'data-team-empty-actions': 'true' })).toBeDefined()
    const createBtn = teamsSection.findByProps({ 'data-team-quick-action': 'create' })
    const joinBtn = teamsSection.findByProps({ 'data-team-quick-action': 'join' })
    expect(createBtn).toBeDefined()
    expect(joinBtn).toBeDefined()
    // 1-click opens TeamMembershipForm in create mode without going through the dropdown menu
    await act(async () => { createBtn.props.onClick() })
    expect(JSON.stringify(renderer.toJSON())).toContain('创建团队后，可以邀请成员共同使用团队功能。')
    // Switching accounts closes the modal and resets state cleanly
    await act(async () => {
      renderer.update(<ContactDirectorySurface
        accountKey="other-account"
        onSelectionChange={() => undefined}
        onOpenGroup={() => undefined}
        onOpenBot={() => undefined}
        loadPage={loadPage}
      />)
      await Promise.resolve()
    })
    expect(JSON.stringify(renderer.toJSON())).not.toContain('创建团队后，可以邀请成员共同使用团队功能。')
    await act(async () => { renderer.unmount() })
  })

  it('directly displays single-team row for 1-click detail opening alongside inline quick actions', async () => {
    const onSelectionChange = vi.fn()
    const teamItem: ArkmeDirectoryItem = {
      kind: 'team', teamRef: 'team_v1_single', displayName: '唯一团队', publicId: 'only_team', role: 'owner',
    }
    const loadPage = vi.fn(async (section: ArkmeDirectorySectionKind): Promise<ArkmeDirectoryPage> => ({
      section,
      items: section === 'teams' ? [teamItem] : [],
      total: section === 'teams' ? 1 : 0,
      hasMore: false,
    }))
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(<ContactDirectorySurface
        accountKey="single-team-account"
        onSelectionChange={onSelectionChange}
        onOpenGroup={() => undefined}
        onOpenBot={() => undefined}
        loadPage={loadPage}
      />)
      await Promise.resolve()
    })
    const teamsSection = renderer.root.findByProps({ 'data-directory-section': 'teams' })
    const teamRow = teamsSection.findByProps({ 'data-directory-row-ref': 'team_v1_single' })
    await act(async () => { teamRow.props.onClick() })
    expect(onSelectionChange).toHaveBeenCalledWith({ kind: 'team', teamRef: 'team_v1_single' })
    // Inline create/join buttons remain immediately accessible without opening a dropdown
    const joinBtn = teamsSection.findByProps({ 'data-team-quick-action': 'join' })
    await act(async () => { joinBtn.props.onClick() })
    expect(JSON.stringify(renderer.toJSON())).toContain('填写团队即我号，申请加入已有团队。')
    // Existing 团队操作 menu button stays preserved
    expect(teamsSection.findByProps({ 'aria-label': '团队操作' })).toBeDefined()
    await act(async () => { renderer.unmount() })
  })

  it('caps inline team preview at 5 items with expand/collapse toggle and reveals selected overflow team', async () => {
    const sevenTeams: ArkmeDirectoryItem[] = Array.from({ length: 7 }, (_, i) => ({
      kind: 'team' as const,
      teamRef: `team_v1_${i + 1}`,
      displayName: `团队 ${i + 1}`,
      publicId: `team_${i + 1}`,
      role: 'member' as const,
    }))
    const loadPage = vi.fn(async (section: ArkmeDirectorySectionKind): Promise<ArkmeDirectoryPage> => ({
      section,
      items: section === 'teams' ? sevenTeams : [],
      total: section === 'teams' ? 7 : 0,
      hasMore: false,
    }))
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(<ContactDirectorySurface
        accountKey="many-teams-account"
        onSelectionChange={() => undefined}
        onOpenGroup={() => undefined}
        onOpenBot={() => undefined}
        loadPage={loadPage}
      />)
      await Promise.resolve()
    })
    const teamsSection = () => renderer.root.findByProps({ 'data-directory-section': 'teams' })
    expect(teamsSection().findAllByProps({ 'data-directory-row-kind': 'team' })).toHaveLength(5)
    const expandBtn = teamsSection().findByProps({ 'data-team-overflow-toggle': 'expand' })
    expect(expandBtn.children.join('')).toBe('展开全部 7 个团队')
    await act(async () => { expandBtn.props.onClick() })
    expect(teamsSection().findAllByProps({ 'data-directory-row-kind': 'team' })).toHaveLength(7)
    const collapseBtn = teamsSection().findByProps({ 'data-team-overflow-toggle': 'collapse' })
    await act(async () => { collapseBtn.props.onClick() })
    expect(teamsSection().findAllByProps({ 'data-directory-row-kind': 'team' })).toHaveLength(5)
    // Selecting team #7 automatically reveals all teams
    await act(async () => {
      renderer.update(<ContactDirectorySurface
        accountKey="many-teams-account"
        selection={{ kind: 'team', teamRef: 'team_v1_7' }}
        onSelectionChange={() => undefined}
        onOpenGroup={() => undefined}
        onOpenBot={() => undefined}
        loadPage={loadPage}
      />)
    })
    expect(teamsSection().findAllByProps({ 'data-directory-row-kind': 'team' })).toHaveLength(7)
    // Clicking collapse while team #7 is selected immediately collapses back to 5 without inverting state
    await act(async () => { teamsSection().findByProps({ 'data-team-overflow-toggle': 'collapse' }).props.onClick() })
    expect(teamsSection().findAllByProps({ 'data-directory-row-kind': 'team' })).toHaveLength(5)
    expect(teamsSection().findByProps({ 'data-team-overflow-toggle': 'expand' })).toBeDefined()
    // Selecting a different overflow team (#6) reveals it again and clears the old collapse marker
    await act(async () => {
      renderer.update(<ContactDirectorySurface
        accountKey="many-teams-account"
        selection={{ kind: 'team', teamRef: 'team_v1_6' }}
        onSelectionChange={() => undefined}
        onOpenGroup={() => undefined}
        onOpenBot={() => undefined}
        loadPage={loadPage}
      />)
    })
    expect(teamsSection().findAllByProps({ 'data-directory-row-kind': 'team' })).toHaveLength(7)
    // Re-selecting team #7 after switching away keeps all teams visible instead of re-collapsing
    await act(async () => {
      renderer.update(<ContactDirectorySurface
        accountKey="many-teams-account"
        selection={{ kind: 'team', teamRef: 'team_v1_7' }}
        onSelectionChange={() => undefined}
        onOpenGroup={() => undefined}
        onOpenBot={() => undefined}
        loadPage={loadPage}
      />)
    })
    expect(teamsSection().findAllByProps({ 'data-directory-row-kind': 'team' })).toHaveLength(7)
    // Switching account resets overflow expansion back to preview cap
    await act(async () => {
      renderer.update(<ContactDirectorySurface
        accountKey="another-many-teams-account"
        onSelectionChange={() => undefined}
        onOpenGroup={() => undefined}
        onOpenBot={() => undefined}
        loadPage={loadPage}
      />)
      await Promise.resolve()
    })
    expect(teamsSection().findAllByProps({ 'data-directory-row-kind': 'team' })).toHaveLength(5)
    await act(async () => { renderer.unmount() })
  })

  it('suppresses team load-more sentinel while truncated at 5 items and appends immediately upon expanding', async () => {
    const firstFive: ArkmeDirectoryItem[] = Array.from({ length: 5 }, (_, i) => ({
      kind: 'team' as const, teamRef: `team_p1_${i + 1}`, displayName: `团队 ${i + 1}`, publicId: `t_${i + 1}`, role: 'member' as const,
    }))
    const nextTwo: ArkmeDirectoryItem[] = Array.from({ length: 2 }, (_, i) => ({
      kind: 'team' as const, teamRef: `team_p2_${i + 6}`, displayName: `团队 ${i + 6}`, publicId: `t_${i + 6}`, role: 'member' as const,
    }))
    const loadPage = vi.fn(async (section: ArkmeDirectorySectionKind, options: { cursor?: string }): Promise<ArkmeDirectoryPage> => {
      if (section !== 'teams') return { section, items: [], total: 0, hasMore: false }
      if (!options.cursor) return { section, items: firstFive, total: 7, hasMore: true, nextCursor: 'teams-p2' }
      return { section, items: nextTwo, total: 7, hasMore: false }
    })
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(<ContactDirectorySurface
        accountKey="paged-teams-account"
        onSelectionChange={() => undefined}
        onOpenGroup={() => undefined}
        onOpenBot={() => undefined}
        loadPage={loadPage}
      />)
      await Promise.resolve()
    })
    const teamsSection = () => renderer.root.findByProps({ 'data-directory-section': 'teams' })
    expect(teamsSection().findAllByProps({ 'data-directory-page-sentinel': 'teams' })).toHaveLength(0)
    expect(loadPage.mock.calls.filter(([s]) => s === 'teams')).toHaveLength(1)
    await act(async () => {
      teamsSection().findByProps({ 'data-team-overflow-toggle': 'expand' }).props.onClick()
      await Promise.resolve()
    })
    expect(loadPage.mock.calls.filter(([s]) => s === 'teams')).toHaveLength(2)
    expect(loadPage.mock.calls.find(([s, o]) => s === 'teams' && o.cursor === 'teams-p2')).toBeDefined()
    expect(teamsSection().findAllByProps({ 'data-directory-row-kind': 'team' })).toHaveLength(7)
    await act(async () => { renderer.unmount() })
  })

  it('invalidates cache, expands collapsed teams section on team mutation, and avoids persisting search-only expansion', async () => {
    const onTeamsChanged = vi.fn()
    const onExpandedChange = vi.fn()
    const loadPage = vi.fn(async (section: ArkmeDirectorySectionKind): Promise<ArkmeDirectoryPage> => ({
      section, items: [], total: 0, hasMore: false,
    }))
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(<ContactDirectorySurface
        accountKey="mutation-account"
        onSelectionChange={() => undefined}
        onExpandedChange={onExpandedChange}
        onTeamsChanged={onTeamsChanged}
        onOpenGroup={() => undefined}
        onOpenBot={() => undefined}
        loadPage={loadPage}
      />)
      await Promise.resolve()
    })
    const teamsHeader = () => renderer.root.findByProps({ 'data-directory-section': 'teams' }).findByProps({ className: 'arkme-contact-directory-section-header' })
    // Collapse teams manually first
    await act(async () => { teamsHeader().props.onClick() })
    expect(teamsHeader().props['aria-expanded']).toBe(false)
    onExpandedChange.mockClear()

    // Trigger TeamDirectoryActions.onChanged while not searching -> expands teams + invalidates cache + reloads
    const teamActions = renderer.root.findByProps({ className: 'arkme-team-directory-actions' }).parent!
    await act(async () => { teamActions.props.onChanged(); await Promise.resolve() })
    expect(onTeamsChanged).toHaveBeenCalledTimes(1)
    expect(onExpandedChange).toHaveBeenCalledWith('teams', true)
    expect(teamsHeader().props['aria-expanded']).toBe(true)

    // Collapse again, enter search query, trigger onChanged -> must NOT call persistent onExpandedChange
    await act(async () => { teamsHeader().props.onClick() })
    onExpandedChange.mockClear()
    const searchInput = renderer.root.findByProps({ 'aria-label': '搜索联系人' })
    await act(async () => { searchInput.props.onChange({ currentTarget: { value: 'abc' } }) })
    await act(async () => { teamActions.props.onChanged(); await Promise.resolve() })
    expect(onExpandedChange).not.toHaveBeenCalled()
    await act(async () => { renderer.unmount() })
  })

  it('reloads both contacts and teams when a team mutation and contact addition overlap while inactive', async () => {
    const loadPage = vi.fn(async (section: ArkmeDirectorySectionKind): Promise<ArkmeDirectoryPage> => ({
      section, items: [], total: 0, hasMore: false,
    }))
    let renderer!: ReactTestRenderer
    await act(async () => {
      renderer = create(<ContactDirectorySurface
        active
        cacheFresh
        accountKey="overlap-account"
        contactsAddedRevision={0}
        onSelectionChange={() => undefined}
        onOpenGroup={() => undefined}
        onOpenBot={() => undefined}
        loadPage={loadPage}
      />)
      await Promise.resolve()
    })
    // Hide directory panel
    await act(async () => {
      renderer.update(<ContactDirectorySurface
        active={false}
        cacheFresh
        accountKey="overlap-account"
        contactsAddedRevision={0}
        onSelectionChange={() => undefined}
        onOpenGroup={() => undefined}
        onOpenBot={() => undefined}
        loadPage={loadPage}
      />)
    })
    loadPage.mockClear()
    // Fire team mutation while inactive, then resume with contactsAddedRevision bumped
    invalidateTeamMessages('overlap-account', false, { kind: 'team.directory.changed' })
    expect(loadPage).not.toHaveBeenCalled()
    await act(async () => {
      renderer.update(<ContactDirectorySurface
        active
        cacheFresh
        accountKey="overlap-account"
        contactsAddedRevision={1}
        onSelectionChange={() => undefined}
        onOpenGroup={() => undefined}
        onOpenBot={() => undefined}
        loadPage={loadPage}
      />)
      await Promise.resolve()
    })
    const refreshedSections = loadPage.mock.calls.map(([section]) => section)
    expect(refreshedSections).toContain('contacts')
    expect(refreshedSections).toContain('teams')
    await act(async () => { renderer.unmount() })
  })
})
