// PARITY_SPEC: docs/feature-parity/wechat-import-sidebar-entry.md (跨端对齐必读：微信导入消息 XML 安全解析与只读渲染规范)

export interface FormattedWechatImportMessage {
  kind: 'text' | 'quote' | 'image' | 'emoji' | 'voice' | 'video' | 'call' | 'location' | 'chat_record' | 'money_flow' | 'card' | 'unsupported'
  text: string
  quoteSender?: string
  quoteText?: string
  cardTitle?: string
  cardSubtitle?: string
}

const MAX_XML_INPUT_LENGTH = 16_000

function decodeXmlEntities(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number(dec)
      return Number.isSafeInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16)
      return Number.isSafeInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&amp;/g, '&')
}

function extractXmlTag(xml: string, tag: string): string | undefined {
  const regex = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i')
  const match = regex.exec(xml)
  if (!match?.[1]) return undefined
  const value = decodeXmlEntities(match[1]).trim()
  return value === '' ? undefined : value
}

function stripTagsSafe(input: string): string {
  return decodeXmlEntities(input.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
}

export function formatWechatDuration(durationRaw?: number): string | undefined {
  if (durationRaw === undefined || !Number.isFinite(durationRaw) || durationRaw <= 0) return undefined
  // Backend stores seconds for voice/video; guard against millisecond values.
  const seconds = durationRaw > 10_000 ? Math.round(durationRaw / 1000) : Math.round(durationRaw)
  if (seconds < 60) return `${String(seconds)}″`
  const mins = Math.floor(seconds / 60)
  const rem = seconds % 60
  return `${String(mins)}:${String(rem).padStart(2, '0')}`
}

export function formatWechatImportMessage(input: {
  content: string
  msgTypeCode: number
  messageType: string
  mediaDuration?: number
}): FormattedWechatImportMessage {
  const raw = (input.content ?? '').slice(0, MAX_XML_INPUT_LENGTH).trim()
  const code = input.msgTypeCode

  if (code === 1 || input.messageType === 'image') {
    return { kind: 'image', text: raw && !raw.startsWith('<') ? raw : '[图片]' }
  }
  if (code === 5 || input.messageType === 'emoji') {
    return { kind: 'emoji', text: raw && !raw.startsWith('<') ? raw : '[表情]' }
  }
  if (code === 2 || input.messageType === 'voice') {
    const dur = formatWechatDuration(input.mediaDuration)
    const fallback = dur ? `[语音 ${dur}]` : '[语音]'
    return { kind: 'voice', text: raw && !raw.startsWith('<') ? raw : fallback }
  }
  if (code === 3 || input.messageType === 'video') {
    const dur = formatWechatDuration(input.mediaDuration)
    const fallback = dur ? `[视频 ${dur}]` : '[视频]'
    return { kind: 'video', text: raw && !raw.startsWith('<') ? raw : fallback }
  }
  if (code === 23 || input.messageType === 'call') {
    return { kind: 'call', text: raw && !raw.startsWith('<') ? raw : '[通话记录]' }
  }
  if (code === 8 || code === 81 || input.messageType === 'location' || input.messageType === 'location_share') {
    if (raw.startsWith('<')) {
      const label = /label="([^"]+)"/i.exec(raw)?.[1]
      const poiname = /poiname="([^"]+)"/i.exec(raw)?.[1]
      const title = decodeXmlEntities(poiname || label || '').trim()
      if (title !== '') {
        const subtitle = label && poiname && label !== poiname ? decodeXmlEntities(label).trim() : ''
        return { kind: 'location', text: title, cardTitle: title, ...(subtitle ? { cardSubtitle: subtitle } : {}) }
      }
    }
    return {
      kind: 'location',
      text: raw && !raw.startsWith('<') ? raw : (code === 81 ? '[位置共享]' : '[位置]'),
      cardTitle: raw && !raw.startsWith('<') ? raw : (code === 81 ? '位置共享' : '位置信息'),
    }
  }
  if (code === 99 || input.messageType === 'money_flow') {
    const title = extractXmlTag(raw, 'feedesc') || extractXmlTag(raw, 'title') || (raw && !raw.startsWith('<') ? raw : '[转账/红包]')
    const des = extractXmlTag(raw, 'pay_memo') || extractXmlTag(raw, 'des')
    return {
      kind: 'money_flow',
      text: title,
      cardTitle: title,
      ...(des ? { cardSubtitle: des } : {}),
    }
  }

  // Handle WeChat <appmsg> / <refermsg> XML payloads safely without executing HTML
  if (raw.includes('<appmsg') || raw.includes('<refermsg') || code === 25 || code === 49) {
    const appType = Number(extractXmlTag(raw, 'type') ?? '')
    const title = extractXmlTag(raw, 'title')
    const des = extractXmlTag(raw, 'des')
    const referBlock = /<refermsg>([\s\S]*?)<\/refermsg>/i.exec(raw)?.[1]
    if (referBlock !== undefined || code === 25) {
      const quoteSender = referBlock ? extractXmlTag(referBlock, 'displayname') : undefined
      const quoteRaw = referBlock ? extractXmlTag(referBlock, 'content') : undefined
      const quoteText = quoteRaw
        ? (quoteRaw.includes('<') ? stripTagsSafe(quoteRaw) || '[引用消息]' : quoteRaw)
        : undefined
      const bodyText = title || (raw.startsWith('<') ? stripTagsSafe(raw) : raw) || '[引用回复]'
      return {
        kind: 'quote',
        text: bodyText,
        ...(quoteSender ? { quoteSender } : {}),
        ...(quoteText ? { quoteText } : {}),
      }
    }
    if (appType === 19) {
      return {
        kind: 'chat_record',
        text: title ? `[聊天记录] ${title}` : '[聊天记录]',
        cardTitle: title || '聊天记录',
        ...(des ? { cardSubtitle: des } : {}),
      }
    }
    if (appType === 2000) {
      const fee = extractXmlTag(raw, 'feedesc')
      return {
        kind: 'money_flow',
        text: fee ? `[转账] ${fee}` : (title || '[转账]'),
        cardTitle: fee ? `转账 ${fee}` : (title || '微信转账'),
        ...(des ? { cardSubtitle: des } : {}),
      }
    }
    if (appType === 6) {
      return { kind: 'card', text: title ? `[文件] ${title}` : '[文件]', cardTitle: title || '文件', ...(des ? { cardSubtitle: des } : {}) }
    }
    if (appType === 33 || appType === 36) {
      return { kind: 'card', text: title ? `[小程序] ${title}` : '[小程序]', cardTitle: title || '小程序', ...(des ? { cardSubtitle: des } : {}) }
    }
    if (appType === 17) {
      return { kind: 'location', text: title || '[位置共享]', cardTitle: title || '位置共享' }
    }
    if (appType === 87) {
      return { kind: 'text', text: title ? `[群公告] ${title}` : '[群公告]' }
    }
    if (appType === 5 || title) {
      return { kind: 'card', text: title ? `[链接] ${title}` : '[链接]', cardTitle: title || '链接', ...(des ? { cardSubtitle: des } : {}) }
    }
    if (code === 49) {
      return {
        kind: 'chat_record',
        text: '[聊天记录]',
        cardTitle: '聊天记录',
        ...(des ? { cardSubtitle: des } : {}),
      }
    }
  }

  if (raw === '') {
    return { kind: 'unsupported', text: '[暂不支持的消息类型]' }
  }
  if (raw.startsWith('<?xml') || raw.startsWith('<msg>') || raw.startsWith('<sysmsg')) {
    const stripped = stripTagsSafe(raw)
    return { kind: 'text', text: stripped || '[系统/富媒体消息]' }
  }
  return { kind: 'text', text: raw }
}

export function formatWechatTimeLabel(millis: number | undefined): string {
  if (millis === undefined || !Number.isFinite(millis) || millis <= 0) return ''
  const date = new Date(millis)
  if (Number.isNaN(date.getTime())) return ''
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const sameYear = date.getFullYear() === now.getFullYear()
  const sameDay = sameYear && date.getMonth() === now.getMonth() && date.getDate() === now.getDate()
  if (sameDay) return `${pad(date.getHours())}:${pad(date.getMinutes())}`
  if (sameYear) return `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function formatWechatFullDateTime(millis: number | undefined): string {
  if (millis === undefined || !Number.isFinite(millis) || millis <= 0) return ''
  const date = new Date(millis)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}
