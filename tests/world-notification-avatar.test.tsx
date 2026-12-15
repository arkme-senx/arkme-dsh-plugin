// @vitest-environment jsdom
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ArkmeNotificationMessage } from '../src/client/ArkmeNotificationMessage.js'
import type { ArkmeNotificationItem } from '../src/client/ArkmeNotificationCenter.js'

describe('World notification commenter avatar presentation', () => {
  it('renders phone_avatar color badge with world source corner icon for phone-tail users', () => {
    const item: ArkmeNotificationItem = {
      id: 'world:ref-1',
      kind: 'world',
      title: '即我用户8938 回复了你的世界',
      preview: '好听',
      atMillis: 1797319381333,
      unread: false,
      worldInteractionRef: 'ref-1',
      worldAuthorName: '即我用户8938',
      worldAvatarFallback: { kind: 'phone_default', colorIndex: 4, label: '38' },
    }
    const html = renderToStaticMarkup(
      <ArkmeNotificationMessage item={item} scope="prod:11" category="世界互动" timeLabel="15:23" onOpen={() => {}} busy={false} />,
    )
    expect(html).toContain('data-notification-world-avatar="phone-default"')
    expect(html).toContain('>38<')
    expect(html).toContain('data-notification-icon="world"')
    expect(html).toContain('即我用户8938 回复了你的世界')
  })

  it('falls back to static world icon when world notification has no personal avatar info (unavailable)', () => {
    const item: ArkmeNotificationItem = {
      id: 'world:ref-2',
      kind: 'world',
      title: '世界回复已不可访问',
      preview: '这条回复已不可访问',
      atMillis: 1797319381333,
      unread: false,
    }
    const html = renderToStaticMarkup(
      <ArkmeNotificationMessage item={item} scope="prod:11" category="世界互动" timeLabel="15:23" onOpen={() => {}} busy={false} />,
    )
    expect(html).not.toContain('data-notification-world-avatar')
    expect(html).toContain('data-notification-icon="world"')
  })

  it('keeps static world icon when worldInteractionRef is missing even if author metadata exists', () => {
    const item: ArkmeNotificationItem = {
      id: 'world:ref-3',
      kind: 'world',
      title: '无法跳转的世界通知',
      preview: '预览',
      atMillis: 1797319381333,
      unread: false,
      worldAuthorName: '即我用户8938',
    }
    const html = renderToStaticMarkup(
      <ArkmeNotificationMessage item={item} scope="prod:11" category="世界互动" timeLabel="15:23" onOpen={() => {}} busy={false} />,
    )
    expect(html).not.toContain('data-notification-world-avatar')
    expect(html).toContain('data-notification-icon="world"')
  })
})
