// PARITY_SPEC: docs/feature-parity/canonical-entity-hub.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { tr, useArkmeLocale } from './locale.js'
import { createContext, Fragment, useContext, useState, type ClipboardEvent, type CSSProperties, type ReactNode } from 'react'
import { arkmeEmojiById, type ArkmeEmoji } from './arkme-emoji.js'
import { arkmeEmojiTextRuns } from '../arkme-emoji-text.js'
import type { ArkmeTimelineMentionTarget } from '../types.js'
import type { RecordEntityMentionItem } from '../explore-contract.js'
import type { VerifiedRecordEntitySpan } from './entity-highlight-matcher.js'
import { ArkmeLinkText, type ArkmeLinkLabelMode, type ArkmeLinkRenderer } from './ArkmeLinkText.js'
import { arkmeHashTagRanges } from '../hashtag.js'
import { arkmeUi } from './ui-controller.js'
import { ArkmeReadReceiptIcon, ARKME_READ_RECEIPT_ICON_SIZE } from './ArkmeReadReceiptIcon.js'
import { parseAppearanceThemeShareLink } from '../appearance-theme.js'
import { arkmeAppearanceThemeStore } from './appearance-theme-store.js'
import { ArkmeThemeShareCard } from './ArkmeThemePreviewCard.js'

const emojiInlineStyle: CSSProperties = { display: 'inline-block', width: 22, height: 22, objectFit: 'contain', verticalAlign: '-6px' }

export interface ArkmeVisibleTextRun {
  kind: 'text' | 'mention' | 'tag'
  text: string
  mentionTarget?: ArkmeTimelineMentionTarget
}

const visibleMentionPattern = /@[^\s@,，.。;；:：!！?？、]+/gmu
const emailLocalPartPattern = /[A-Za-z0-9._%+-]/u
const asciiEmailPartPattern = /^[A-Za-z0-9._%+-]+$/u
const asciiDomainPartPattern = /^[A-Za-z0-9-]+$/u

function arkmeLooksLikeEmailAddress(text: string, start: number, end: number): boolean {
  const previous = start > 0 ? text.charAt(start - 1) : ''
  const next = end < text.length ? text.charAt(end) : ''
  if (previous === '' || next !== '.' || !emailLocalPartPattern.test(previous)) return false
  let localStart = start - 1
  while (localStart > 0 && emailLocalPartPattern.test(text.charAt(localStart - 1))) localStart -= 1
  const localPart = text.slice(localStart, start)
  const domainPart = text.slice(start + 1, end)
  return asciiEmailPartPattern.test(localPart) && asciiDomainPartPattern.test(domainPart)
}

function normalizedVisibleMentionTargets(
  text: string,
  mentionTargets?: readonly ArkmeTimelineMentionTarget[],
): ArkmeTimelineMentionTarget[] {
  const targets = (mentionTargets ?? []).flatMap(target => {
    const startIndex = Math.trunc(target.startIndex)
    const length = Math.trunc(target.length)
    if (startIndex < 0 || length < 2 || startIndex + length > text.length) return []
    const mentionText = text.slice(startIndex, startIndex + length)
    if (!mentionText.startsWith('@')) return []
    return [{ ...target, startIndex, length }]
  }).sort((left, right) => left.startIndex - right.startIndex)
  const normalized: ArkmeTimelineMentionTarget[] = []
  for (const target of targets) {
    const previous = normalized.at(-1)
    if (previous !== undefined && previous.startIndex + previous.length > target.startIndex) continue
    normalized.push(target)
  }
  return normalized
}

function shiftedVisibleMentionTargets(
  mentionTargets: readonly ArkmeTimelineMentionTarget[] | undefined,
  offset: number,
  length: number,
): ArkmeTimelineMentionTarget[] | undefined {
  if (mentionTargets === undefined || mentionTargets.length === 0) return undefined
  const end = offset + length
  const shifted = mentionTargets.flatMap(target => {
    const startIndex = Math.trunc(target.startIndex)
    const targetEnd = startIndex + Math.trunc(target.length)
    return startIndex >= offset && targetEnd <= end
      ? [{ ...target, startIndex: startIndex - offset }]
      : []
  })
  return shifted.length === 0 ? undefined : shifted
}

export function arkmeVisibleMentionRuns(
  text: string,
  highlightTags = true,
  mentionTargets?: readonly ArkmeTimelineMentionTarget[],
): ArkmeVisibleTextRun[] {
  const runs: ArkmeVisibleTextRun[] = []
  let cursor = 0
  const explicitMentions = normalizedVisibleMentionTargets(text, mentionTargets)
  if (explicitMentions.length > 0) {
    for (const mention of explicitMentions) {
      const start = mention.startIndex
      const end = start + mention.length
      if (start > cursor) runs.push({ kind: 'text', text: text.slice(cursor, start) })
      runs.push({ kind: 'mention', text: text.slice(start, end), mentionTarget: mention })
      cursor = end
    }
  } else {
    for (const match of text.matchAll(visibleMentionPattern)) {
      const value = match[0] ?? ''
      const start = match.index ?? 0
      const end = start + value.length
      if (arkmeLooksLikeEmailAddress(text, start, end)) continue
      if (start > cursor) runs.push({ kind: 'text', text: text.slice(cursor, start) })
      runs.push({ kind: 'mention', text: value })
      cursor = end
    }
  }
  if (cursor < text.length) runs.push({ kind: 'text', text: text.slice(cursor) })
  const mentionRuns = runs.length === 0 && text !== '' ? [{ kind: 'text' as const, text }] : runs
  return mentionRuns.flatMap(run => {
    if (run.kind !== 'text' || !highlightTags) return [run]
    const tagRuns: ArkmeVisibleTextRun[] = []
    let tagCursor = 0
    for (const tag of arkmeHashTagRanges(run.text)) {
      if (tag.startIndex > tagCursor) tagRuns.push({ kind: 'text', text: run.text.slice(tagCursor, tag.startIndex) })
      tagRuns.push({ kind: 'tag', text: run.text.slice(tag.startIndex, tag.startIndex + tag.length) })
      tagCursor = tag.startIndex + tag.length
    }
    if (tagCursor < run.text.length) tagRuns.push({ kind: 'text', text: run.text.slice(tagCursor) })
    return tagRuns.length === 0 ? [run] : tagRuns
  })
}

const mentionStyle: CSSProperties = { color: 'var(--dsw-alias-state-business-primary, #3964fe)' }
const clickableMentionStyle: CSSProperties = { ...mentionStyle, cursor: 'pointer' }
const tagStyle: CSSProperties = { ...mentionStyle, fontWeight: 500 }
const clickableTagStyle: CSSProperties = { ...tagStyle, cursor: 'pointer' }
const readMentionStyle: CSSProperties = {
  position: 'relative', whiteSpace: 'nowrap', paddingRight: ARKME_READ_RECEIPT_ICON_SIZE + 2,
}
const mentionReadBadgeStyle: CSSProperties = {
  position: 'absolute', right: 0, bottom: 0, width: ARKME_READ_RECEIPT_ICON_SIZE,
  height: ARKME_READ_RECEIPT_ICON_SIZE, lineHeight: 0, userSelect: 'none', pointerEvents: 'none',
}

export type ArkmeMentionClickHandler = (mentionText: string, mentionTarget?: ArkmeTimelineMentionTarget) => void
export type ArkmeMentionClickPredicate = (mentionText: string, mentionTarget?: ArkmeTimelineMentionTarget) => boolean
export type ArkmeEntityMentionClickHandler = (mention: RecordEntityMentionItem) => void

const entityActiveUnderlineStyle: CSSProperties = {
  color: 'inherit',
  textDecorationLine: 'underline',
  textDecorationStyle: 'dotted',
  textDecorationThickness: '1px',
  textUnderlineOffset: '3px',
  textDecorationColor: 'color-mix(in srgb, var(--dsw-alias-state-business-primary, #5b74a8) 62%, transparent)',
  cursor: 'pointer',
}
const entityCandidateUnderlineStyle: CSSProperties = {
  color: 'inherit',
  textDecorationLine: 'underline',
  textDecorationStyle: 'dotted',
  textDecorationThickness: '1px',
  textUnderlineOffset: '3px',
  textDecorationColor: 'color-mix(in srgb, var(--dsw-alias-label-tertiary, #9097a1) 52%, transparent)',
  cursor: 'pointer',
}

function renderEntityHighlightedPlainText(
  text: string,
  globalStart: number,
  entitySpans: readonly VerifiedRecordEntitySpan[] | undefined,
  onEntityMentionClick: ArkmeEntityMentionClickHandler | undefined,
  interactive: boolean,
): ReactNode {
  if (!interactive || !entitySpans || entitySpans.length === 0 || !onEntityMentionClick || text === '') return text
  const globalEnd = globalStart + text.length
  const localSpans = entitySpans.filter(span => span.start >= globalStart && span.end <= globalEnd)
  if (localSpans.length === 0) return text
  const parts: ReactNode[] = []
  let cursor = 0
  for (let i = 0; i < localSpans.length; i += 1) {
    const span = localSpans[i]!
    const localStart = span.start - globalStart
    const localEnd = span.end - globalStart
    if (localStart < cursor || localEnd <= localStart) continue
    if (localStart > cursor) parts.push(text.slice(cursor, localStart))
    const slice = text.slice(localStart, localEnd)
    const isCandidate = span.mention.lifecycleState === 'candidate'
    parts.push(<span
      key={`entity:${span.mention.mentionId}:${String(localStart)}`}
      role="button"
      tabIndex={0}
      data-arkme-entity-mention={span.mention.key}
      data-arkme-entity-state={span.mention.lifecycleState}
      aria-label={`${span.mention.category}：${span.mention.canonicalName}`}
      style={isCandidate ? entityCandidateUnderlineStyle : entityActiveUnderlineStyle}
      onClick={event => {
        const selection = event.currentTarget.ownerDocument.getSelection()
        if (selection !== null && !selection.isCollapsed) return
        event.preventDefault()
        event.stopPropagation()
        onEntityMentionClick(span.mention)
      }}
      onKeyDown={event => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        event.stopPropagation()
        onEntityMentionClick(span.mention)
      }}
    >{slice}</span>)
    cursor = localEnd
  }
  if (cursor < text.length) parts.push(text.slice(cursor))
  return parts
}

export const ArkmeTagClickContext = createContext<((tagText: string) => void) | undefined>(undefined)

export function ArkmeMentionText({
  text,
  mentionTargets,
  readMentionMembers,
  interactive = true,
  highlightTags = true,
  onTagClick,
  onMentionClick,
  isMentionClickable,
  globalStart = 0,
  entitySpans,
  onEntityMentionClick,
}: {
  text: string
  mentionTargets?: readonly ArkmeTimelineMentionTarget[]
  readMentionMembers?: ReadonlySet<string>
  interactive?: boolean
  highlightTags?: boolean
  onTagClick?: (tagText: string) => void
  onMentionClick?: ArkmeMentionClickHandler
  isMentionClickable?: ArkmeMentionClickPredicate
  globalStart?: number
  entitySpans?: readonly VerifiedRecordEntitySpan[]
  onEntityMentionClick?: ArkmeEntityMentionClickHandler
}) {
  const contextOnTagClick = useContext(ArkmeTagClickContext)
  const resolvedTagClick = onTagClick ?? contextOnTagClick ?? ((tagText: string) => {
    arkmeUi.showTagSearch(tagText)
  })
  let runCursor = 0
  return <>{arkmeVisibleMentionRuns(text, highlightTags, mentionTargets).map((run, index) => {
    const runGlobalStart = globalStart + runCursor
    runCursor += run.text.length
    const canClickMention = run.kind === 'mention' && interactive && onMentionClick !== undefined
      && (isMentionClickable?.(run.text, run.mentionTarget) ?? true)
    const mentionClick = canClickMention ? onMentionClick : undefined
    const memberRef = run.mentionTarget?.kind === 'member' ? run.mentionTarget.memberRef : undefined
    const readIndicator = interactive && memberRef !== undefined && readMentionMembers?.has(memberRef)
      ? <span role="img" title={tr("已读")}
        aria-label={`${run.text} 已读`} data-arkme-mention-read="true"
        style={mentionReadBadgeStyle}>
        <ArkmeReadReceiptIcon checked />
      </span> : null
    return run.kind === 'tag' && interactive
      ? <span
        key={`${String(index)}:${run.kind}:${run.text}`}
        role="link"
        tabIndex={0}
        style={clickableTagStyle}
        onClick={event => { event.preventDefault(); event.stopPropagation(); resolvedTagClick(run.text) }}
        onKeyDown={event => {
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault(); event.stopPropagation(); resolvedTagClick(run.text)
        }}
      >{run.text}</span>
      : mentionClick !== undefined
        ? <span
          key={`${String(index)}:${run.kind}:${run.text}`}
          role="link"
          tabIndex={0}
          aria-label={tr("查看 {v0}", { v0: run.text })}
          style={readIndicator === null ? clickableMentionStyle : { ...clickableMentionStyle, ...readMentionStyle }}
          onMouseDown={event => { if (event.button === 0) event.preventDefault() }}
          onClick={event => { event.preventDefault(); event.stopPropagation(); mentionClick(run.text, run.mentionTarget) }}
          onKeyDown={event => {
            if (event.key !== 'Enter' && event.key !== ' ') return
            event.preventDefault(); event.stopPropagation(); mentionClick(run.text, run.mentionTarget)
          }}
        >{run.text}{readIndicator}</span>
        : <span
          key={`${String(index)}:${run.kind}:${run.text}`}
          style={run.kind === 'mention' ? (readIndicator === null ? mentionStyle : { ...mentionStyle, ...readMentionStyle }) : run.kind === 'tag' ? tagStyle : undefined}
        >{run.kind === 'text' ? renderEntityHighlightedPlainText(run.text, runGlobalStart, entitySpans, onEntityMentionClick, interactive) : run.text}{readIndicator}</span>
  })}</>
}

function ArkmeInlineEmoji({ emoji, size }: { emoji: ArkmeEmoji; size: number | string }) {
  useArkmeLocale()
  const [failed, setFailed] = useState(false)
  return failed ? <span role="img" aria-label={emoji.label} title={emoji.label}>{emoji.unicode}</span> : <img
    src={emoji.assetUrl}
    alt={emoji.unicode}
    aria-label={emoji.label}
    title={emoji.label}
    style={{ ...emojiInlineStyle, width: size, height: size,
      verticalAlign: typeof size === 'number' ? `${Math.round(-size * 0.27)}px` : '-0.27em' }}
    draggable={false}
    onError={() => { setFailed(true) }}
    data-arkme-rich-emoji={emoji.id}
  />
}

export function copyArkmeRichText(event: ClipboardEvent<HTMLElement>) {
  if (event.defaultPrevented) return
  const selection = event.currentTarget.ownerDocument.getSelection()
  if (selection === null || selection.rangeCount !== 1 || selection.isCollapsed
    || !event.currentTarget.contains(selection.anchorNode) || !event.currentTarget.contains(selection.focusNode)) return
  const fragment = selection.getRangeAt(0).cloneContents()
  let converted = false
  for (const indicator of fragment.querySelectorAll('[data-arkme-mention-read]')) {
    indicator.remove()
    converted = true
  }
  for (const img of fragment.querySelectorAll('img[data-arkme-rich-emoji]')) {
    const emoji = arkmeEmojiById[img.getAttribute('data-arkme-rich-emoji') ?? '']
    if (emoji !== undefined) {
      img.replaceWith(emoji.unicode)
      converted = true
    }
  }
  if (!converted) return
  event.clipboardData.setData('text/plain', fragment.textContent ?? '')
  const html = event.currentTarget.ownerDocument.createElement('div')
  html.append(fragment)
  event.clipboardData.setData('text/html', html.innerHTML)
  event.preventDefault()
}

export function ArkmeRichText({
  text,
  presentation = 'body',
  highlightMentions = false,
  highlightTags = true,
  renderLink,
  emojiSize,
  linkLabelMode = 'resolved',
  mentionTargets,
  readMentionMembers,
  onTagClick,
  onMentionClick,
  isMentionClickable,
  entitySpans,
  onEntityMentionClick,
}: {
  text: string
  presentation?: 'body' | 'preview'
  highlightMentions?: boolean
  highlightTags?: boolean
  renderLink?: ArkmeLinkRenderer
  emojiSize?: number
  linkLabelMode?: ArkmeLinkLabelMode
  mentionTargets?: readonly ArkmeTimelineMentionTarget[]
  readMentionMembers?: ReadonlySet<string>
  onTagClick?: (tagText: string) => void
  onMentionClick?: ArkmeMentionClickHandler
  isMentionClickable?: ArkmeMentionClickPredicate
  entitySpans?: readonly VerifiedRecordEntitySpan[]
  onEntityMentionClick?: ArkmeEntityMentionClickHandler
}) {
  const renderText = (value: string, startIndex = 0) => {
    let cursor = 0
    return arkmeEmojiTextRuns(value).map((run, index) => {
      const runStart = cursor
      cursor += run.text.length
      const globalRunStart = startIndex + runStart
      const runMentionTargets = shiftedVisibleMentionTargets(mentionTargets, globalRunStart, run.text.length)
      return run.kind === 'emoji'
        ? <ArkmeInlineEmoji
          key={`${String(index)}:emoji:${run.emoji.id}`}
          emoji={arkmeEmojiById[run.emoji.id]!}
          size={emojiSize ?? (presentation === 'preview' ? '1.25em' : 22)}
        />
        : <Fragment key={`${String(index)}:text`}>{highlightMentions
          ? <ArkmeMentionText
            text={run.text}
            globalStart={globalRunStart}
            {...(runMentionTargets === undefined ? {} : { mentionTargets: runMentionTargets })}
            {...(readMentionMembers === undefined ? {} : { readMentionMembers })}
            highlightTags={highlightTags}
            interactive={presentation === 'body'}
            {...(onTagClick === undefined ? {} : { onTagClick })}
            {...(onMentionClick === undefined ? {} : { onMentionClick })}
            {...(isMentionClickable === undefined ? {} : { isMentionClickable })}
            {...(entitySpans === undefined ? {} : { entitySpans })}
            {...(onEntityMentionClick === undefined ? {} : { onEntityMentionClick })}
          />
          : renderEntityHighlightedPlainText(run.text, globalRunStart, entitySpans, onEntityMentionClick, presentation === 'body')}</Fragment>
    })
  }
  const themeShare = presentation === 'body' ? parseAppearanceThemeShareLink(text) : undefined
  if (themeShare !== undefined) {
    return <span onCopy={copyArkmeRichText} style={{ display: 'block' }}>
      {themeShare.caption !== '' && <span style={{ display: 'block', marginBottom: 4 }}>{renderText(themeShare.caption, 0)}</span>}
      <ArkmeThemeShareCard
        sid={themeShare.sid}
        onOpenSettingsEditor={theme => {
          arkmeAppearanceThemeStore.stageCustomizeTheme(theme)
          arkmeUi.openDshSettings('arkme-appearance')
        }}
      />
    </span>
  }
  return <span onCopy={copyArkmeRichText}><ArkmeLinkText
    text={text}
    linkLabelMode={linkLabelMode}
    renderText={renderText}
    {...(presentation === 'preview' ? { renderLink: link => link.text } : renderLink === undefined ? {} : { renderLink })}
  /></span>
}
