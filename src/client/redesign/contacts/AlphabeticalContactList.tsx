import { useCallback, useEffect, useMemo, type RefObject } from 'react'
import {ArkmeTeamAvatar} from '../../ArkmeTeamAvatar.js'
import { tr } from '../../locale.js'
import { arkmePresenceContactLabel, effectiveArkmeCounterpartPresence } from '../../../presence.js'
import type { ArkmeBotSummary, ArkmeDirectoryItem } from '../../../types.js'
import { groupContactDirectoryItems } from '../../../contact-directory-presentation.js'
import { ArkmeDefaultAvatarFrame, ArkmeSourceAvatar, ArkmeUserAvatar } from '../../ArkmeAvatar.js'
import { ArkmePresenceDot } from '../../ArkmePresenceDot.js'
import { useWindowedList } from '../../use-windowed-list.js'
import type { ArkmeDirectorySelection } from './contact-directory-state.js'
import { UnmarkedSpeakerTokenAvatar } from './UnmarkedSpeakerVisuals.js'
import { ManualSpeakerAvatar } from './ManualSpeakerAvatar.js'

export interface DirectoryItemRowProps {
  item: ArkmeDirectoryItem
  selected: boolean
  onOpenGroup(sourceRef: string): void
  onOpenBot(bot: ArkmeBotSummary): void
  onSelect(selection: ArkmeDirectorySelection): void
}

export function ArkmeDirectoryBotGlyph({ size = 38 }: { size?: number }) {
  return <svg
    width={size * .68}
    height={size * .68}
    viewBox="0 0 24 24"
    fill="none"
    aria-hidden
  >
    <line x1="12" y1="3.5" x2="12" y2="6.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    <rect x="6.5" y="6.5" width="11" height="11" rx="0.75" stroke="currentColor" strokeWidth="1.7" />
    <line x1="4.5" y1="9.5" x2="4.5" y2="14.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    <line x1="19.5" y1="9.5" x2="19.5" y2="14.5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
    <circle cx="10" cy="11" r="0.85" fill="currentColor" />
    <circle cx="14" cy="11" r="0.85" fill="currentColor" />
    <line x1="10" y1="14.25" x2="14" y2="14.25" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
  </svg>
}

function itemSubtitle(item: ArkmeDirectoryItem): string {
  switch (item.kind) {
    case 'group': return ''
    case 'bot': return ''
    case 'unmarked-speaker': return item.subtitle
    case 'manual-speaker': return ''
    case 'team': return item.publicId ?? ''
    case 'contact': return ''
  }
}

function itemTitle(item: ArkmeDirectoryItem): string {
  if (item.kind === 'bot') return item.bot.name
  if (item.kind !== 'contact') return item.displayName
  return item.remark.trim() || item.nickname.trim() || item.displayName
}

function rowContent(item: ArkmeDirectoryItem) {
  const subtitle = itemSubtitle(item)
  const title = itemTitle(item)
  const avatarRef = 'avatarRef' in item ? item.avatarRef : undefined
  const visiblePresence = item.kind === 'contact'
    ? effectiveArkmeCounterpartPresence(item.counterpartPresence, item.presenceObservedAtMillis)
    : undefined
  const presenceLabel = arkmePresenceContactLabel(visiblePresence, tr)
  return <>
    {item.kind === 'group'
      ? <span className="arkme-contact-directory-avatar" role="img" aria-label={tr("{v0}的群聊头像", { v0: item.displayName })}>
          <ArkmeSourceAvatar
            kind="group"
            {...(item.groupAvatar === undefined ? {} : { groupAvatar: item.groupAvatar })}
            size={38}
          />
        </span>
      : item.kind === 'bot'
        ? <span className="arkme-contact-directory-avatar is-bot" role="img" aria-label={tr("{v0}的机器人头像", { v0: item.bot.name })}>
            <ArkmeDefaultAvatarFrame>
              <ArkmeDirectoryBotGlyph />
            </ArkmeDefaultAvatarFrame>
          </span>
        : item.kind === 'unmarked-speaker'
          ? <span className="arkme-contact-directory-avatar">
              <UnmarkedSpeakerTokenAvatar token={item.speakerToken} label={tr("{v0}的说话人头像", { v0: item.displayName })} />
            </span>
        : item.kind === 'manual-speaker'
          ? <span className="arkme-contact-directory-avatar"><ManualSpeakerAvatar name={item.displayName}/></span>
        : item.kind === 'team'
          ? <span className="arkme-contact-directory-avatar is-team" role="img" aria-label={tr("{v0}的团队头像", { v0: item.displayName })}>
              <ArkmeTeamAvatar avatar={item.avatar} name={item.displayName} size={38}/>
            </span>
          : <span className="arkme-contact-directory-avatar-wrap">
              <span className="arkme-contact-directory-avatar">
                <ArkmeUserAvatar
                  {...(avatarRef === undefined ? {} : { avatarRef })}
                  {...(!('avatarFallback' in item) || item.avatarFallback === undefined ? {} : { fallback: item.avatarFallback })}
                  size={38}
                  label={tr("{v0}的头像", { v0: item.displayName })}
                />
              </span>
              <ArkmePresenceDot presence={visiblePresence} ringColor="var(--dsw-alias-bg-base, #fff)" />
            </span>}
    <span className="arkme-contact-directory-row-copy">
      <strong>{title}</strong>
      {subtitle !== '' && <small>{subtitle}</small>}
    </span>
    {presenceLabel !== undefined && <span
      className={`arkme-contact-directory-presence${presenceLabel.tone === 'online' ? ' is-online' : ''}`}
      data-arkme-contact-presence-label={visiblePresence?.tier}
    >{presenceLabel.text}</span>}
  </>
}

export function DirectoryItemRow({
  item,
  selected,
  onSelect,
}: DirectoryItemRowProps) {
  const selection = item.kind === 'contact'
    ? { kind: 'contact', contactRef: item.contactRef } as const
    : item.kind === 'unmarked-speaker'
      ? { kind: 'unmarked-speaker', candidateRef: item.candidateRef } as const
      : item.kind === 'team'
        ? { kind: 'team', teamRef: item.teamRef } as const
      : item
  return <button
    type="button"
    className={`arkme-contact-directory-row${selected ? ' is-selected' : ''}`}
    data-directory-row-kind={item.kind}
    data-directory-row-ref={item.kind === 'group' ? item.sourceRef : item.kind === 'bot' ? item.bot.botRef : item.kind === 'manual-speaker' ? item.speakerKey : selection === undefined ? '' : item.kind === 'contact' ? item.contactRef : item.kind === 'team' ? item.teamRef : item.candidateRef}
    {...(selection === undefined ? {} : { 'aria-current': selected as true | false })}
    onClick={() => {
      onSelect(selection)
    }}
  >{rowContent(item)}</button>
}

type ContactItem = Extract<ArkmeDirectoryItem, { kind: 'contact' }>
type AlphabeticalEntry =
  | { kind: 'letter'; letter: string; key: string }
  | { kind: 'item'; letter: string; item: ContactItem; key: string }

export function AlphabeticalContactList({
  items,
  selection,
  onSelect,
  onOpenGroup,
  onOpenBot,
  scrollRef,
  onJumpToLetterReady,
}: {
  items: ContactItem[]
  selection: ArkmeDirectorySelection
  onSelect(selection: ArkmeDirectorySelection): void
  onOpenGroup(sourceRef: string): void
  onOpenBot(bot: ArkmeBotSummary): void
  scrollRef?: RefObject<HTMLElement> | undefined
  onJumpToLetterReady?: ((jump: (letter: string) => boolean) => void) | undefined
}) {
  const { groups, entries, letterIndex } = useMemo(() => {
    const grouped = groupContactDirectoryItems(items)
    const flat: AlphabeticalEntry[] = []
    const offsets = new Map<string, number>()
    for (const group of grouped) {
      offsets.set(group.letter, flat.length)
      flat.push({ kind: 'letter', letter: group.letter, key: `letter:${group.letter}` })
      for (const item of group.items) {
        flat.push({ kind: 'item', letter: group.letter, item, key: `item:${item.contactRef}` })
      }
    }
    return { groups: grouped, entries: flat, letterIndex: offsets }
  }, [items])

  const getItemHeight = useCallback(
    (index: number) => (entries[index]?.kind === 'letter' ? 26 : 54),
    [entries],
  )

  const windowed = useWindowedList({
    scrollRef,
    count: entries.length,
    estimateRowHeight: 54,
    getItemHeight,
    overscan: 10,
    threshold: 40,
  })

  const jumpToLetter = useCallback((letter: string) => {
    const index = letterIndex.get(letter)
    if (index === undefined) return false
    windowed.scrollToIndex(index)
    return true
  }, [letterIndex, windowed.scrollToIndex])

  useEffect(() => {
    onJumpToLetterReady?.(jumpToLetter)
  }, [jumpToLetter, onJumpToLetterReady])

  if (!windowed.enabled) {
    return <div className="arkme-contact-directory-alphabetical" role="list">
      {groups.map(group => <div key={group.letter} className="arkme-contact-directory-letter-group">
        <div className="arkme-contact-directory-letter" data-directory-letter={group.letter}>{group.letter}</div>
        {group.items.map(item => <DirectoryItemRow
          key={item.contactRef}
          item={item}
          selected={selection.kind === 'contact' && selection.contactRef === item.contactRef}
          onSelect={onSelect}
          onOpenGroup={onOpenGroup}
          onOpenBot={onOpenBot}
        />)}
      </div>)}
    </div>
  }

  const visibleEntries = entries.slice(windowed.startIndex, windowed.endIndex)
  return <div className="arkme-contact-directory-alphabetical" role="list" data-arkme-windowed-list="contacts">
    {groups.length > 1 && <div className="arkme-contact-directory-letter-index" aria-label={tr('字母索引')}>
      {groups.map(group => <button key={group.letter} type="button" data-directory-letter-jump={group.letter}
        onClick={() => { jumpToLetter(group.letter) }}
      >{group.letter}</button>)}
    </div>}
    <div ref={windowed.containerRef}>
      {windowed.topSpacer > 0 && <div aria-hidden style={{ height: windowed.topSpacer }} />}
      {visibleEntries.map(entry => entry.kind === 'letter'
        ? <div key={entry.key} className="arkme-contact-directory-letter" data-directory-letter={entry.letter}>{entry.letter}</div>
        : <DirectoryItemRow
          key={entry.key}
          item={entry.item}
          selected={selection.kind === 'contact' && selection.contactRef === entry.item.contactRef}
          onSelect={onSelect}
          onOpenGroup={onOpenGroup}
          onOpenBot={onOpenBot}
        />)}
      {windowed.bottomSpacer > 0 && <div aria-hidden style={{ height: windowed.bottomSpacer }} />}
    </div>
  </div>
}
