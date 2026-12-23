// @vitest-environment jsdom
import { act, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ChartBar } from '@phosphor-icons/react/dist/icons/ChartBar'
import { ArkmeConversationSearch } from '../src/client/ArkmeConversationSearch.js'
import { ArkmeConversationHeaderIconButton } from '../src/client/ArkmeGroupChatControls.js'
import { callArkme } from '../src/client/api.js'
import { arkmeUi } from '../src/client/ui-controller.js'
import { findSelectedMessageText } from '../src/client/message-selection-search.js'
import type { ArkmeSourceItem } from '../src/types.js'

vi.mock('../src/client/api.js', async original => ({ ...await original<typeof import('../src/client/api.js')>(), callArkme: vi.fn() }))
vi.mock('../src/client/arkme-membership.js', () => ({ useMembership: () => ({ state: { status: 'ready', value: { memberType: 1 } } }) }))
const topic: ArkmeSourceItem = { sourceRef: 'signed-topic', sourceKey: 'topic:1', kind: 'topic', displayName: '工作笔记', activeAtMillis: 1, unreadCount: 0 }
let host: HTMLDivElement, root: Root
function Harness({ account = 'prod:7', source = topic }: { account?: string; source?: ArkmeSourceItem }) {
  const panel = useRef<HTMLDivElement>(null), [open, setOpen] = useState<'search'>()
  return <div ref={panel}>
    <ArkmeConversationSearch source={source} host={panel} accountKey={account} label="搜索发给自己"
      open={open === 'search'} onOpenChange={value => setOpen(value ? 'search' : undefined)}/>
    <ArkmeConversationHeaderIconButton
      label="发给自己统计"
      onClick={() => {
        setOpen(undefined)
        arkmeUi.showStatistics()
      }}
    ><ChartBar size={22} aria-hidden /></ArkmeConversationHeaderIconButton>
  </div>
}
const button = (name: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.getAttribute('aria-label') === name || b.textContent === name)!
const click = async (name: string) => { expect(button(name), name).toBeDefined(); await act(async () => button(name).click()) }
beforeEach(() => {
  vi.useFakeTimers(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  sessionStorage.clear()
  arkmeUi.dismissMiniAppLaunch()
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  vi.mocked(callArkme).mockImplementation(async operation => {
    if (operation === 'search.scene') return { items: [], hasMore: false, queryGuard: { state: 'complete' } } as never
    if (operation === 'search.records') return { items: [{ recordUid: 'record', recordOwnerUserId: 7, sourceKind: 2, targetSource: topic, sendAtMillis: 1, title: '笔记原文', textContent: '记录' }], hasMore: false, queryGuard: { state: 'complete' } } as never
    throw new Error(`unexpected operation ${operation}`)
  })
})
afterEach(async () => {
  arkmeUi.dismissMiniAppLaunch()
  await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks()
})

it('launches the official statistics miniapp from the self-conversation header and closes open search panels', async () => {
  await act(async () => root.render(<Harness/>))
  await click('搜索发给自己')
  expect(host.querySelector('[aria-label="聊天记录搜索"]')).not.toBeNull()
  await click('发给自己统计')
  expect(host.querySelector('[aria-label="聊天记录搜索"]')).toBeNull()
  expect(arkmeUi.getViewSnapshot().miniAppLaunchRequest).toMatchObject({
    extensionId: 'mp-9988b4abbde24a98abe4bf97c6403b73',
    launchSource: 'statistics',
    launchParams: { scope: 'all' },
  })
})

it('opens selection search within the current topic and locates the original record', async () => {
  const locate = vi.spyOn(arkmeUi, 'showConversationTarget').mockImplementation(() => {})
  await act(async () => root.render(<Harness/>))
  await act(async () => { expect(findSelectedMessageText(topic.sourceRef, '记录')).toBe(true) })
  await act(async () => vi.advanceTimersByTimeAsync(400))
  expect(callArkme).toHaveBeenCalledWith('search.records', expect.objectContaining({ sourceRef: topic.sourceRef, query: '记录' }), expect.anything())
  const result = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="聊天搜索结果"] button')].find(b => b.textContent?.includes('笔记原文'))!
  expect(result).toBeDefined()
  await act(async () => result.click())
  expect(locate).toHaveBeenCalledWith(topic, 'record', 1, 7)
  expect(host.querySelector('[aria-label="聊天记录搜索"]')).toBeNull()
})
