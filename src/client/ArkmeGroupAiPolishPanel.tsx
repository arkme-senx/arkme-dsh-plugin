import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft } from '@phosphor-icons/react/dist/icons/ArrowLeft'
import { ArrowUp } from '@phosphor-icons/react/dist/icons/ArrowUp'
import { CaretRight } from '@phosphor-icons/react/dist/icons/CaretRight'
import { Plus } from '@phosphor-icons/react/dist/icons/Plus'
import { Sparkle } from '@phosphor-icons/react/dist/icons/Sparkle'
import type {
  ArkmeGroupAiPolishModelsResult,
  ArkmeGroupAiPolishMutationResult,
  ArkmeGroupAiPolishPreviewResult,
  ArkmeGroupAiPolishRule,
  ArkmeGroupAiPolishRuleCandidate,
  ArkmeGroupAiPolishSnapshot,
  ArkmeGroupAiPolishThreadMessage,
  ArkmeSourceItem,
} from '../types.js'
import { callArkme } from './api.js'
import { ArkmeCloseButton } from './ArkmeCloseButton.js'
import { arkmeTheme } from './arkme-theme.js'
import { ConversationSettingSwitch } from './ConversationSettingSwitch.js'
import {
  errorMessage,
  groupControlColors as colors,
  groupControlStyles as styles,
} from './group-chat-controls-shared.js'
import { tr, useArkmeLocale } from './locale.js'
import { isArkmeRequestAbort, retryArkmeRead } from './read-retry.js'

const initialAiPolishMessage: ArkmeGroupAiPolishThreadMessage = {
  id: 'intro', role: 'ai', text: '告诉我这群快记的润色要求，我会整理成规则。',
}

export function GroupAiPolishPanel(props: {
  source: ArkmeSourceItem
  open: boolean
  initialSettings?: ArkmeGroupAiPolishSnapshot | undefined
  onClose: () => void
  onSettingsChanged: (settings: ArkmeGroupAiPolishSnapshot) => void
  onError: (message: string) => void
}) {
  useArkmeLocale()
  const [settings, setSettings] = useState<ArkmeGroupAiPolishSnapshot | undefined>(props.initialSettings)
  const [models, setModels] = useState<ArkmeGroupAiPolishModelsResult>()
  const [view, setView] = useState<'rules' | 'editor'>('rules')
  const [editingRule, setEditingRule] = useState<ArkmeGroupAiPolishRule>()
  const [messages, setMessages] = useState<ArkmeGroupAiPolishThreadMessage[]>([initialAiPolishMessage])
  const [input, setInput] = useState('')
  const [candidate, setCandidate] = useState<ArkmeGroupAiPolishRuleCandidate>()
  const [previewInput, setPreviewInput] = useState('')
  const [previewOutput, setPreviewOutput] = useState('')
  const [previewBusy, setPreviewBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const messageSequence = useRef(1)
  const previewSeqRef = useRef(0)

  const refreshSettings = useCallback(async (signal?: AbortSignal) => {
    const next = await retryArkmeRead(() => callArkme<ArkmeGroupAiPolishSnapshot>('source.ai-polish.settings', {
      sourceRef: props.source.sourceRef,
    }, signal), signal === undefined ? {} : { signal })
    setSettings(next)
    props.onSettingsChanged(next)
    if (next.canManageModel === true) {
      void callArkme<ArkmeGroupAiPolishModelsResult>('source.ai-polish.models', {
        sourceRef: props.source.sourceRef,
      }, signal).then(res => { if (!signal?.aborted) setModels(res) }).catch(() => {})
    } else {
      setModels(undefined)
    }
    return next
  }, [props.onSettingsChanged, props.source.sourceRef])

  useEffect(() => {
    if (!props.open) return
    const controller = new AbortController()
    previewSeqRef.current += 1
    setSettings(props.initialSettings)
    setModels(undefined)
    setView('rules')
    setEditingRule(undefined)
    setMessages([initialAiPolishMessage])
    setCandidate(undefined)
    setInput('')
    setPreviewInput('')
    setPreviewOutput('')
    setPreviewBusy(false)
    setError('')
    setLoading(true)
    void refreshSettings(controller.signal)
      .catch(caught => { if (!isArkmeRequestAbort(caught, controller.signal)) setError(errorMessage(caught)) })
      .finally(() => { setLoading(false) })
    return () => { controller.abort() }
  }, [props.open, props.source.sourceRef])

  useEffect(() => {
    if (!props.open) return
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape' && !busy) props.onClose() }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [busy, props.onClose, props.open])

  const openEditor = (rule?: ArkmeGroupAiPolishRule) => {
    previewSeqRef.current += 1
    setEditingRule(rule)
    setCandidate(undefined)
    setInput('')
    setPreviewInput('')
    setPreviewOutput('')
    setPreviewBusy(false)
    setError('')
    setMessages(rule === undefined ? [initialAiPolishMessage]
      : rule.threadMessages !== undefined && rule.threadMessages.length > 0 ? rule.threadMessages : [
        initialAiPolishMessage,
        { id: `saved-${rule.ruleRef}`, role: 'ai', text: rule.ruleText, isRule: true, ruleRef: rule.ruleRef },
      ])
    setView('editor')
  }

  const generateRule = async () => {
    const requirement = input.trim()
    if (requirement === '' || busy || settings?.canManage !== true) return
    const currentRuleText = candidate?.ruleText.trim() || editingRule?.ruleText.trim() || ''
    const instruction = currentRuleText === ''
      ? requirement
      : `基于当前规则继续修改。\n当前规则：${currentRuleText}\n本次要求：${requirement}`
    const userMessage: ArkmeGroupAiPolishThreadMessage = {
      id: `user-${String(messageSequence.current++)}`, role: 'user', text: requirement,
    }
    setMessages(current => [...current, userMessage])
    setInput('')
    setBusy(true)
    setError('')
    try {
      const threadMessages = [...messages, userMessage]
      const generated = await callArkme<ArkmeGroupAiPolishRuleCandidate>('source.ai-polish.generate-rule', {
        sourceRef: props.source.sourceRef,
        requirement: instruction,
        threadMessages,
        ...(editingRule === undefined ? {} : { targetRuleRef: editingRule.ruleRef }),
      })
      previewSeqRef.current += 1
      setPreviewOutput('')
      setCandidate(generated)
      setMessages(generated.threadMessages ?? [...threadMessages, {
        id: `candidate-${String(messageSequence.current++)}`, role: 'ai', text: generated.ruleText, isRule: true,
      }])
    } catch (caught) {
      const message = errorMessage(caught)
      setError(message)
      props.onError(message)
    } finally {
      setBusy(false)
    }
  }

  const applyRule = async () => {
    if (busy || settings?.canManage !== true) return
    setBusy(true)
    setError('')
    try {
      let preview = candidate
      if (preview === undefined && editingRule !== undefined) {
        preview = await callArkme<ArkmeGroupAiPolishRuleCandidate>('source.ai-polish.prepare-enable', {
          sourceRef: props.source.sourceRef,
          ruleRef: editingRule.ruleRef,
        })
      }
      if (preview === undefined) return
      await callArkme<ArkmeGroupAiPolishMutationResult>('source.ai-polish.confirm-enable', {
        confirmationRef: preview.confirmationRef,
      })
      await refreshSettings()
      props.onClose()
    } catch (caught) {
      const message = errorMessage(caught)
      setError(message)
      props.onError(message)
    } finally {
      setBusy(false)
    }
  }

  const disablePolish = async () => {
    if (busy || settings?.canManage !== true) return
    if (settings.enabled !== true) { props.onClose(); return }
    setBusy(true)
    setError('')
    try {
      const preview = await callArkme<ArkmeGroupAiPolishRuleCandidate>('source.ai-polish.prepare-disable', {
        sourceRef: props.source.sourceRef,
      })
      await callArkme<ArkmeGroupAiPolishMutationResult>('source.ai-polish.confirm-disable', {
        confirmationRef: preview.confirmationRef,
      })
      await refreshSettings()
      props.onClose()
    } catch (caught) {
      const message = errorMessage(caught)
      setError(message)
      props.onError(message)
    } finally {
      setBusy(false)
    }
  }

  const updateOwnerOptions = async (patch: { allowMemberManage?: boolean; modelRoute?: string }) => {
    if (busy || settings?.canManageModel !== true) return
    setBusy(true)
    setError('')
    try {
      const next = await callArkme<ArkmeGroupAiPolishSnapshot>('source.ai-polish.update-owner-options', {
        sourceRef: props.source.sourceRef,
        ...patch,
      })
      setSettings(next)
      props.onSettingsChanged(next)
    } catch (caught) {
      const message = errorMessage(caught)
      setError(message)
      props.onError(message)
    } finally {
      setBusy(false)
    }
  }

  const deleteRule = async (rule: ArkmeGroupAiPolishRule) => {
    if (busy || settings?.canManage !== true) return
    setBusy(true)
    setError('')
    try {
      const next = await callArkme<ArkmeGroupAiPolishSnapshot>('source.ai-polish.delete-rule', {
        sourceRef: props.source.sourceRef,
        ruleRef: rule.ruleRef,
      })
      setSettings(next)
      props.onSettingsChanged(next)
    } catch (caught) {
      const message = errorMessage(caught)
      setError(message)
      props.onError(message)
    } finally {
      setBusy(false)
    }
  }

  const runSandboxPreview = async () => {
    const sampleText = previewInput.trim()
    const ruleText = candidate?.ruleText.trim() || editingRule?.ruleText.trim() || ''
    if (sampleText === '' || ruleText === '' || previewBusy || settings?.canManage !== true) return
    const seq = ++previewSeqRef.current
    setPreviewBusy(true)
    setError('')
    try {
      const res = await callArkme<ArkmeGroupAiPolishPreviewResult>('source.ai-polish.preview', {
        sourceRef: props.source.sourceRef,
        sampleText,
        ruleText,
      })
      if (previewSeqRef.current === seq) {
        if (res.action === 2) {
          setPreviewOutput(`（建议保持原文）${res.polishedText || sampleText}`)
        } else if (res.polishedText.trim() === '') {
          setPreviewOutput('')
          setError('本次未生成润色结果，请重试')
        } else {
          setPreviewOutput(res.polishedText)
        }
      }
    } catch (caught) {
      if (previewSeqRef.current === seq) {
        const message = errorMessage(caught)
        setError(message)
        props.onError(message)
      }
    } finally {
      if (previewSeqRef.current === seq) {
        setPreviewBusy(false)
      }
    }
  }

  if (!props.open) return null
  const canManage = settings?.canManage === true
  const canManageModel = settings?.canManageModel === true
  const canApply = canManage && !busy && (candidate !== undefined || (editingRule !== undefined && (!editingRule.isActive || settings?.enabled !== true)))
  const currentRuleTextForPreview = candidate?.ruleText.trim() || editingRule?.ruleText.trim() || ''
  const selectedModelRoute = settings?.modelRoute || settings?.defaultModelRoute || 'managed-ai/deepseek-v4-flash'
  const title = editingRule?.name ?? '新建规则'
  return <div style={styles.aiModalScrim} role="presentation" data-arkme-ai-polish-modal-scrim="true" onMouseDown={event => {
    if (event.target === event.currentTarget && !busy) props.onClose()
  }}>
    <section
      style={styles.aiPopover}
      role="dialog"
      aria-label={tr("AI 表达润色")}
      onMouseDown={event => { event.stopPropagation() }}
      aria-modal="true"
    >
      <div style={styles.aiHeader}>
        {view === 'editor' ? <button data-arkme-feedback="neutral" type="button" aria-label={tr("返回规则列表")} style={styles.aiHeaderButton} disabled={busy} onClick={() => { previewSeqRef.current += 1; setView('rules'); setError(''); setPreviewOutput(''); setPreviewBusy(false) }}><ArrowLeft size={18} /></button> : <span />}
        <div style={styles.aiHeaderTitle}>{view === 'rules' ? tr("AI 表达润色") : title}</div>
        {view === 'editor' ? <button data-arkme-feedback="primary"
          type="button"
          data-arkme-ai-polish-apply="true"
          style={{ ...styles.aiApplyButton, opacity: canApply ? 1 : .32, cursor: canApply ? 'pointer' : 'default' }}
          disabled={!canApply}
          onClick={() => { void applyRule() }}
        >{busy ? tr("处理中") : '应用规则'}</button> : <ArkmeCloseButton data-arkme-feedback="neutral" type="button" aria-label={tr("关闭 AI 润色设置")} style={{ ...styles.aiHeaderButton, justifySelf: 'end' }} onClick={props.onClose} />}
      </div>
      {view === 'rules' ? <div style={styles.aiBody}>
        {loading && settings === undefined ? <div style={styles.loading}>{tr("正在读取 AI 润色设置…")}</div> : null}
        {settings?.ownerBillingAlert !== undefined ? <div role="status" style={{
          marginBottom: 10, padding: '8px 10px', borderRadius: 8,
          background: arkmeTheme.dangerSoft, color: arkmeTheme.danger, fontSize: 12, lineHeight: '18px',
        }}>{settings.ownerBillingAlert.message}</div> : null}
        {!loading && settings !== undefined ? <>
          <button data-arkme-feedback="neutral"
            type="button"
            style={{ ...styles.aiRuleRow, opacity: canManage ? 1 : .5 }}
            disabled={!canManage || busy}
            onClick={() => { void disablePolish() }}
          ><span style={{ ...styles.aiRadio, ...(!settings.enabled ? { border: `4px solid ${colors.primary}` } : {}) }} /><span style={styles.aiRuleName}>{tr("不润色")}</span></button>
          {settings.rules.map(rule => <div key={rule.ruleRef} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <button data-arkme-feedback="neutral"
              type="button"
              data-arkme-ai-polish-rule-ref={rule.ruleRef}
              style={{ ...styles.aiRuleRow, flex: 1, opacity: canManage ? 1 : .5 }}
              disabled={!canManage || busy}
              onClick={() => { openEditor(rule) }}
            ><span style={{ ...styles.aiRadio, ...(rule.isActive && settings.enabled ? { border: `4px solid ${colors.primary}` } : {}) }} /><span style={styles.aiRuleName}>{rule.name}</span><span style={styles.aiRuleStatus}>{rule.isActive && settings.enabled ? '当前应用' : '›'}</span></button>
            {canManage && !(rule.isActive && settings.enabled) ? <button
              type="button"
              aria-label={tr("删除规则")}
              disabled={busy}
              onClick={() => { void deleteRule(rule) }}
              style={{ border: 0, background: 'transparent', color: colors.secondary, fontSize: 11, padding: '4px 6px', cursor: 'pointer', flex: 'none' }}
            >{tr("删除")}</button> : null}
          </div>)}
          <button data-arkme-feedback="neutral"
            type="button"
            data-arkme-ai-polish-new-rule="true"
            style={{ ...styles.aiRuleRow, opacity: canManage ? 1 : .5 }}
            disabled={!canManage || busy}
            onClick={() => { openEditor() }}
          ><Plus size={16} /><span style={styles.aiRuleName}>{tr("新建规则")}</span><CaretRight size={15} color={colors.secondary} /></button>

          {canManageModel ? <div style={{ marginTop: 12, paddingTop: 10, borderTop: `1px solid ${colors.border}` }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '4px 6px', gap: 8 }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 500, color: colors.text }}>{tr("润色模型")}</div>
                <div style={{ fontSize: 11, color: colors.secondary }}>{tr("仅群主可配置，费用由群主账户承担")}</div>
              </div>
              <select
                aria-label={tr("群聊润色模型")}
                data-arkme-ai-polish-model-select="true"
                disabled={busy}
                value={selectedModelRoute}
                onChange={event => { void updateOwnerOptions({ modelRoute: event.target.value }) }}
                style={{
                  maxWidth: 180, height: 30, borderRadius: 8, border: `1px solid ${colors.border}`,
                  background: colors.panel, color: colors.text, fontSize: 12, padding: '0 8px',
                }}
              >
                {(() => {
                  const baseItems = models?.items && models.items.length > 0 ? models.items : [{
                    routeKey: settings.defaultModelRoute || 'managed-ai/deepseek-v4-flash',
                    displayName: 'DeepSeek V4.1 Flash（推荐）',
                    provider: 'managed-ai',
                    providerLabel: '官方模型',
                    isOfficial: true,
                    recommended: true,
                    isDefault: true,
                  }]
                  const hasSelected = baseItems.some(item => item.routeKey === selectedModelRoute)
                  const allItems = hasSelected ? baseItems : [{
                    routeKey: selectedModelRoute,
                    displayName: settings.modelDisplayName || '当前自定义模型',
                    provider: 'custom',
                    providerLabel: '当前配置',
                    isOfficial: false,
                    recommended: false,
                    isDefault: false,
                  }, ...baseItems]
                  return allItems.map(option => <option key={option.routeKey} value={option.routeKey}>
                    {option.displayName}{option.recommended ? ' · 推荐' : ''}{option.isOfficial ? '' : ` (${option.providerLabel})`}
                  </option>)
                })()}
              </select>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 6px 2px', gap: 8 }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 500, color: colors.text }}>{tr("允许群成员修改润色规则")}</div>
                <div style={{ fontSize: 11, color: colors.secondary }}>{tr("开启后群成员可调整规则与开关，模型仍仅群主可改")}</div>
              </div>
              <ConversationSettingSwitch
                label={tr("允许群成员修改润色规则")}
                checked={settings.allowMemberManage === true}
                busy={busy}
                onChange={checked => { void updateOwnerOptions({ allowMemberManage: checked }) }}
              />
            </div>
          </div> : null}
        </> : null}
        {settings !== undefined && !canManage ? <div style={styles.aiError}>{tr("当前仅群主可修改本群的 AI 润色设置")}</div> : null}
      </div> : <>
        <div style={styles.aiThread} aria-live="polite" data-arkme-ai-polish-thread="true">
          {messages.map(message => message.role === 'ai' && message.isRule !== true ? <div key={message.id} style={styles.aiAssistantMessage}>
            <span style={styles.aiAssistantIcon}><Sparkle size={14} weight="fill" /></span>
            <span style={{ paddingTop: 3 }}>{message.text}</span>
          </div> : <div key={message.id} style={{
            ...styles.aiMessage,
            ...(message.isRule ? {
              width: '100%', maxWidth: '100%', padding: '11px 12px', border: `1px solid ${colors.border}`, borderRadius: 10,
              background: arkmeTheme.subtle, boxSizing: 'border-box',
            } : {}),
            ...(message.role === 'user' ? {
              marginLeft: 'auto', padding: '8px 11px', borderRadius: 10, background: arkmeTheme.infoSoft,
            } : {}),
          }}>
            {message.isRule ? <div style={{ marginBottom: 3, color: colors.secondary, fontSize: 10 }}>{editingRule?.isActive === true && candidate === undefined ? '当前规则' : '规则候选'}</div> : null}
            {message.text}
          </div>)}
          {busy && candidate === undefined ? <div style={{ color: colors.secondary, fontSize: 12 }}>{tr("正在整理规则…")}</div> : null}
        </div>
        {currentRuleTextForPreview !== '' && canManage ? <div style={{ padding: '6px 14px', borderTop: `1px solid ${colors.border}`, background: arkmeTheme.subtle }}>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <input
              type="text"
              value={previewInput}
              placeholder={tr("输入一句话试润色效果（不发送）")}
              disabled={previewBusy || busy}
              onChange={event => { setPreviewInput(event.target.value) }}
              onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); void runSandboxPreview() } }}
              style={{ flex: 1, height: 30, borderRadius: 8, border: `1px solid ${colors.border}`, background: colors.panel, color: colors.text, fontSize: 12, padding: '0 8px', outline: 0 }}
            />
            <button
              type="button"
              disabled={previewInput.trim() === '' || previewBusy || busy}
              onClick={() => { void runSandboxPreview() }}
              style={{ height: 30, padding: '0 10px', border: 0, borderRadius: 8, background: colors.text, color: arkmeTheme.foreground, fontSize: 12, cursor: 'pointer', opacity: previewInput.trim() === '' || previewBusy ? .35 : 1 }}
            >{previewBusy ? tr("试润色中…") : tr("试润色")}</button>
          </div>
          {previewOutput !== '' ? <div style={{ marginTop: 6, fontSize: 12, lineHeight: '18px', color: colors.text }}>✨ {previewOutput}</div> : null}
        </div> : null}
        <div style={styles.aiComposer}>
          <div style={styles.aiInputShell}>
            <textarea
              style={styles.aiTextarea}
              value={input}
              maxLength={2_000}
              aria-label={tr("润色规则描述")}
              placeholder={tr("例如：语气更轻松，保留原意，不要使用网络热梗")}
              disabled={!canManage || busy}
              onChange={event => { setInput(event.target.value) }}
              onKeyDown={event => {
                if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void generateRule() }
              }}
            />
            <button data-arkme-feedback="primary"
              type="button"
              aria-label={tr("发送规则描述")}
              title={tr("发送")}
              data-arkme-ai-polish-send="true"
              style={{ ...styles.aiSendButton, opacity: input.trim() === '' || busy ? .28 : 1 }}
              disabled={input.trim() === '' || busy || !canManage}
              onClick={() => { void generateRule() }}
            ><ArrowUp size={16} weight="bold" /></button>
          </div>
        </div>
      </>}
      {error !== '' ? <div role="alert" style={styles.aiError}>{error}</div> : null}
    </section>
  </div>
}
