import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'

const arkoSource = readFileSync(new URL('../src/client/ArkmeArkoSurface.tsx', import.meta.url), 'utf8')
const sidebarSource = readFileSync(new URL('../src/client/ArkmeSidebar.tsx', import.meta.url), 'utf8')
const composerSource = readFileSync(new URL('../src/client/ArkmeConversationComposer.tsx', import.meta.url), 'utf8')
const conversationSource = `${sidebarSource}\n${composerSource}`
const emojiPickerSource = readFileSync(new URL('../src/client/ArkmeEmojiPicker.tsx', import.meta.url), 'utf8')
const toolButtonSource = readFileSync(new URL('../src/client/ArkmeComposerToolButton.tsx', import.meta.url), 'utf8')
const toolIconSource = readFileSync(new URL('../src/client/ArkmeComposerToolIcon.tsx', import.meta.url), 'utf8')
const presentationModuleUrl = new URL('../src/client/conversation-composer-presentation.ts', import.meta.url)
const locationCaptureModuleUrl = new URL('../src/client/record-capture-location.ts', import.meta.url)
const inputCaptureModuleUrl = new URL('../src/client/record-input-capture.ts', import.meta.url)

describe('Arkme conversation composer presentation', () => {
  it('owns a stable input card so skins never reparent the rich editor', () => {
    const redesignCss = readFileSync(new URL('../src/client/redesign/arkme-redesign.css', import.meta.url), 'utf8')
    expect(composerSource).toContain('<div className="arkme-conversation-input-card">')
    expect(redesignCss).toContain('.arkme-conversation-input-card { display: contents; }')
    expect(redesignCss).toContain('.arkme-conversation-input-card.arkme-conversation-input-card.arkme-conversation-tools')
    expect(redesignCss).toContain('display: flex !important;')
  })

  it('keeps file selection in the existing menu instead of exposing the internal cache', () => {
    const menu = composerSource.slice(composerSource.indexOf('{addMenuOpen &&'), composerSource.indexOf('<input ref={fileInputRef}'))
    expect(menu).toContain('<ArkmeActionMenu')
    expect(menu.match(/id: '/gu)).toHaveLength(5)
    expect([...menu.matchAll(/label: '([^']+)'/gu)].map(match => match[1])).toEqual(['本地文件', '云端文件', '即我文档', '视图库', '邮件'])
    expect(menu).not.toContain('采集本次位置')
    expect(conversationSource).not.toContain('开启位置记录')
    expect(menu).not.toContain('本地附件')
    expect(conversationSource).not.toContain('files.local.list')
    expect(conversationSource).not.toContain('添加到草稿')
    expect(conversationSource).not.toContain('移除本地任务')
  })

  it('supports default location capture without rendering a composer control', async () => {
    const locationCapture = await import(locationCaptureModuleUrl.href) as {
      arkmeSourceSupportsLocationCapture: (kind: string | undefined) => boolean
    }
    for (const kind of ['private_chat', 'group_chat', 'send_to_self', 'default_category', 'topic']) {
      expect(locationCapture.arkmeSourceSupportsLocationCapture(kind)).toBe(true)
    }
    expect(locationCapture.arkmeSourceSupportsLocationCapture('bot')).toBe(false)
    expect(sidebarSource).toContain('const locationCaptureRequested = arkmeSourceSupportsLocationCapture(targetSource.kind)')
    expect(sidebarSource).not.toContain('locationCaptureEnabled')
    expect(sidebarSource).not.toContain('composerLocationRequesting')
    expect(sidebarSource).not.toContain('⌖ 自动记录位置')
  })

  it('requests permission on the first supported send and captures later sends directly', async () => {
    const locationCapture = await import(locationCaptureModuleUrl.href) as typeof import('../src/client/record-capture-location.js')
    const selected = { latitude: 30.52, longitude: 114.31, capturedAtMillis: 100 }
    const permissionState = vi.fn(async () => 'prompt' as const)
    const requestPermissionAndLocation = vi.fn(async () => ({ ...selected, capturedAtMillis: 200 }))
    const captureGrantedLocation = vi.fn(async () => ({ ...selected, capturedAtMillis: 300 }))

    await expect(locationCapture.captureArkmeRecordLocationForSend({
      permissionState,
      requestPermissionAndLocation,
      captureGrantedLocation,
    })).resolves.toEqual({ state: 'captured', location: { ...selected, capturedAtMillis: 200 } })
    expect(permissionState).toHaveBeenCalledOnce()
    expect(requestPermissionAndLocation).toHaveBeenCalledOnce()
    expect(captureGrantedLocation).not.toHaveBeenCalled()

    permissionState.mockResolvedValueOnce('granted')
    await expect(locationCapture.captureArkmeRecordLocationForSend({
      permissionState,
      requestPermissionAndLocation,
      captureGrantedLocation,
    })).resolves.toEqual({ state: 'captured', location: { ...selected, capturedAtMillis: 300 } })
    expect(requestPermissionAndLocation).toHaveBeenCalledOnce()
    expect(captureGrantedLocation).toHaveBeenCalledOnce()

    permissionState.mockResolvedValueOnce('denied')
    await expect(locationCapture.captureArkmeRecordLocationForSend({ permissionState })).resolves.toEqual({
      state: 'permission-required', permission: 'denied',
    })
    expect(sidebarSource).not.toContain('captureArkmeRecordLocationForSend(')
    expect(sidebarSource).toContain('location: finishedCapture.location')
    expect(sidebarSource).not.toContain('⌖ 自动记录位置')
  })

  it('routes every quick-note source through the shared input capture owner', async () => {
    const inputCapture = await import(inputCaptureModuleUrl.href) as {
      arkmeSourceSupportsRecordInputCapture: (kind: string | undefined) => boolean
    }
    for (const kind of ['private_chat', 'group_chat', 'send_to_self', 'default_category', 'topic']) {
      expect(inputCapture.arkmeSourceSupportsRecordInputCapture(kind)).toBe(true)
    }
    expect(inputCapture.arkmeSourceSupportsRecordInputCapture('bot')).toBe(false)
    expect(sidebarSource).toContain('new ArkmeRecordInputCaptureOwner')
    expect(composerSource).toContain('recordInputCaptureOwner.sync({')
    expect(sidebarSource).toContain('recordInputCaptureOwner.finishForSubmit(targetDraftKey)')
    expect(composerSource).toContain('<ArkmeBackgroundSoundWaveform')
    expect(sidebarSource).toContain('backgroundSound: { fileRefs: backgroundSoundFileRefs, amplitudes: backgroundSoundAmplitudes }')
    expect(conversationSource).not.toContain('function arkmeComposerCaptureContext')
  })

  it('defines the private and group chat sizing contract once', async () => {
    expect(existsSync(fileURLToPath(presentationModuleUrl))).toBe(true)
    const presentation = await import(presentationModuleUrl.href) as {
      arkmeConversationComposerHeight: (scrollHeight: number) => number
      arkmeConversationComposerLayout: Record<string, Record<string, unknown>>
    }
    const { arkmeConversationComposerHeight, arkmeConversationComposerLayout } = presentation

    expect(arkmeConversationComposerLayout.composer).toMatchObject({
      justifyContent: 'stretch',
      padding: '0 24px 20px',
    })
    expect(arkmeConversationComposerLayout.composerInner).toMatchObject({
      position: 'relative',
      width: '100%',
      gap: 8,
      padding: '12px 13px 9px',
      borderRadius: 15,
    })
    expect(arkmeConversationComposerLayout.textarea).toMatchObject({
      minHeight: 38,
      maxHeight: 336,
      padding: 0,
      fontSize: 13,
      lineHeight: '21px',
    })
    expect(arkmeConversationComposerLayout.tools).toMatchObject({
      justifyContent: 'space-between',
      gap: 4,
      padding: 0,
    })
    expect(arkmeConversationComposerHeight(28)).toBe(28)
    expect(arkmeConversationComposerHeight(630)).toBe(336)
  })

  it('keeps Agent behavior in the Arko surface while both surfaces consume shared presentation', () => {
    for (const source of [composerSource, arkoSource]) {
      expect(source).toContain("from './conversation-composer-presentation.js'")
      expect(source).toContain('...arkmeConversationComposerLayout.composer')
      expect(source).toContain('...arkmeConversationComposerLayout.composerInner')
      expect(source).toContain('...arkmeConversationComposerLayout.textarea')
      expect(source).toContain('arkmeConversationComposerLayout.tools')
      expect(source).not.toMatch(/Math\.min\(textarea\.scrollHeight,\s*(180|336)\)/)
    }
    expect(arkoSource).toContain('<ArkmeDocumentComposerInput')
    expect(composerSource).toContain('<ArkmeRichComposerInput')
    expect(composerSource).toContain('onSelectionChange={updateComposerRichTrigger}')
    expect(composerSource).toContain("callArkme<ArkmeRecordTagList>('records.tags.list'")
    expect(conversationSource).not.toContain('<ArkmeMentionTextarea')

    expect(arkoSource).toContain("callArkme<ArkmeArkoAskResult>('arko.ask'")
    expect(arkoSource).toContain("callArkme<ArkmeArkoCancelResult>('arko.cancel'")
    expect(arkoSource).toContain("callArkme<ArkmeArkoModelCatalog>('arko.model.activate'")
  })

  it('centers the composer tool icons in shared button geometry', () => {
    expect(composerSource).toContain('<ArkmeComposerToolButton ref={addMenuTriggerRef}')
    expect(composerSource).toContain('activeRecordReeditComposer !== undefined && preparingReeditFiles ? <ArkmeFilePreparingIndicator /> : <ArkmeComposerPlusIcon />')
    expect(conversationSource).not.toContain('aria-label={`前移')
    expect(conversationSource).not.toContain('aria-label={`后移')
    expect(conversationSource).not.toContain('正在保存 ${file.name}')
    expect(conversationSource).not.toContain('style={styles.plus}')
    expect(emojiPickerSource).toContain('<ArkmeComposerToolButton')
    expect(emojiPickerSource).toContain("triggerIcon: { width: 20, height: 20, display: 'block' }")
    expect(emojiPickerSource).toContain('<span style={styles.triggerIcon}><ArkmeComposerEmojiIcon /></span>')
    expect(conversationSource).not.toContain('onBeforeToggle={() => { textareaRef.current?.focus({ preventScroll: true }) }}')
    expect(toolButtonSource).toContain("width: 34")
    expect(toolButtonSource).toContain("height: 34")
    expect(toolButtonSource).toContain('data-arkme-feedback="neutral"')
    expect(toolButtonSource).not.toContain('onMouseEnter')
    expect(toolButtonSource).not.toContain('onMouseLeave')
    expect(toolIconSource).toContain('viewBox="0 0 20 20"')
    expect(toolIconSource).toContain('export function ArkmeComposerPlusIcon()')
    expect(toolIconSource).toContain('M10 4.25v11.5M4.25 10h11.5')
    expect(toolIconSource.match(/strokeWidth="1\.5"/gu)).toHaveLength(2)
  })
})
