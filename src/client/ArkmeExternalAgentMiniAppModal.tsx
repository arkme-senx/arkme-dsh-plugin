// PARITY_SPEC: docs/feature-parity/unified-market-desktop.md (跨端对齐必读：市集与团队内外部 Agent/Arko 快捷开发即我小程序与团队内部发布闭环)
import { useEffect, useMemo, useState, useSyncExternalStore, type CSSProperties } from 'react'
import { CaretRight } from '@phosphor-icons/react/dist/icons/CaretRight'
import { CheckCircle } from '@phosphor-icons/react/dist/icons/CheckCircle'
import { GearSix } from '@phosphor-icons/react/dist/icons/GearSix'
import { PuzzlePiece } from '@phosphor-icons/react/dist/icons/PuzzlePiece'
import { Sparkle } from '@phosphor-icons/react/dist/icons/Sparkle'
import { X } from '@phosphor-icons/react/dist/icons/X'
import { arkmeTheme } from './arkme-theme.js'
import { arkmeAuthStore } from './auth-store.js'
import { arkmeArkoComposerDraftKey, arkmeComposerDraftStore } from './composer-draft-store.js'
import { ArkmeExternalAi } from './ArkmeExternalAi.js'
import {
  buildArkoMiniAppPrompt,
  buildExternalAgentMiniAppPrompt,
  EXTERNAL_AGENT_SKILL_INSTALL_CMD,
  getExternalAgentMiniAppIdeas,
  resolveOpenApiMcpUrl,
  type ExternalAgentMiniAppScenario,
} from './external-agent-miniapp-guide.js'
import { tr, useArkmeLocale } from './locale.js'
import { arkmeUi } from './ui-controller.js'

export interface ArkmeExternalAgentMiniAppModalProps {
  scenario: ExternalAgentMiniAppScenario
  teamContext?: {
    teamRef: string
    teamName: string
    teamJotmoId?: string
  } | undefined
  initialMode?: 'external' | 'arko' | undefined
  onOpenPublishExisting?: (() => void) | undefined
  onClose(): void
}

async function copyTextSafe(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Fallback below
  }
  try {
    if (typeof document !== 'undefined') {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      const ok = document.execCommand('copy')
      document.body.removeChild(ta)
      return ok
    }
  } catch {
    // Ignore
  }
  return false
}

export function ArkmeExternalAgentMiniAppModal({
  scenario,
  teamContext,
  initialMode = 'external',
  onOpenPublishExisting,
  onClose,
}: ArkmeExternalAgentMiniAppModalProps) {
  useArkmeLocale()
  const authState = useSyncExternalStore(
    arkmeAuthStore.subscribe,
    arkmeAuthStore.getSnapshot,
    arkmeAuthStore.getSnapshot,
  )
  const authenticatedAuth = authState.auth?.status === 'authenticated' ? authState.auth : undefined
  const accountScope = authenticatedAuth ? `${authenticatedAuth.environment}:${String(authenticatedAuth.userId)}` : undefined
  const mcpUrl = resolveOpenApiMcpUrl(authenticatedAuth?.environment)

  const [mode, setMode] = useState<'external' | 'arko'>(initialMode)
  const [requirement, setRequirement] = useState('')
  const [selectedIdeaTitle, setSelectedIdeaTitle] = useState<string>()
  const [copiedKey, setCopiedKey] = useState<'skill' | 'prompt' | undefined>()
  const [copyFeedback, setCopyFeedback] = useState('')
  const [showExternalAiConfig, setShowExternalAiConfig] = useState(false)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !showExternalAiConfig) {
        onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose, showExternalAiConfig])

  const ideas = useMemo(() => getExternalAgentMiniAppIdeas(scenario), [scenario])
  const externalPrompt = useMemo(
    () => buildExternalAgentMiniAppPrompt({ requirement, scenario, mcpUrl }),
    [requirement, scenario, mcpUrl],
  )

  const isTeam = scenario.kind === 'team'
  const isGame = scenario.kind === 'market' && scenario.isGame
  const titleText = isTeam
    ? tr('开发「{v0}」团队小程序', { v0: teamContext?.teamName || tr('团队') })
    : (isGame ? tr('用外部 Agent / Arko 开发即我小游戏') : tr('用外部 Agent / Arko 开发即我小程序'))

  const handleCopy = async (kind: 'skill' | 'prompt', value: string, successText: string) => {
    const ok = await copyTextSafe(value)
    if (ok) {
      setCopiedKey(kind)
      setCopyFeedback(successText)
      window.setTimeout(() => {
        setCopiedKey(curr => (curr === kind ? undefined : curr))
      }, 2400)
    } else {
      setCopyFeedback(tr('自动复制失败，请手动选中文本框内容复制'))
    }
  }

  const handleSendToArko = () => {
    const prompt = buildArkoMiniAppPrompt({ requirement, scenario })
    const userId = arkmeAuthStore.getSnapshot().auth?.status === 'authenticated'
      ? arkmeAuthStore.getSnapshot().auth?.userId
      : undefined
    const draftKey = arkmeArkoComposerDraftKey(userId)
    if (draftKey !== undefined) {
      arkmeComposerDraftStore.setRichText(draftKey, prompt, [])
    }
    arkmeUi.showArkoWithPrefill(prompt)
    onClose()
  }

  return (
    <div
      style={styles.backdrop}
      data-external-agent-miniapp-modal={scenario.kind}
      onMouseDown={event => {
        if (event.target === event.currentTarget && !showExternalAiConfig) onClose()
      }}
    >
      <section style={styles.dialog} role="dialog" aria-modal="true" aria-labelledby="arkme-external-agent-miniapp-title">
        <header style={styles.header}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 9, minWidth: 0 }}>
            <span style={styles.headerIcon}>
              <PuzzlePiece size={18} weight="bold" aria-hidden />
            </span>
            <div style={{ minWidth: 0 }}>
              <h3 id="arkme-external-agent-miniapp-title" style={styles.title}>{titleText}</h3>
              <p style={styles.subtitle}>
                {isTeam
                  ? tr('所有活跃团队成员均可开发团队内部工具，先私有发布自测，再一键设为「仅本团队内部可见」')
                  : tr('支持 Claude Code / Cursor / Codex / Antigravity / OpenClaw，无需即我源码即可开发与私有发布')}
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label={tr('关闭')}
            style={styles.closeBtn}
            onClick={onClose}
          >
            <X size={16} aria-hidden />
          </button>
        </header>

        <div style={styles.body}>
          {/* Mode Tabs */}
          <div role="tablist" aria-label={tr('开发方式')} style={styles.modeRow}>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'external'}
              data-external-agent-modal-tab="external"
              style={{ ...styles.modeBtn, ...(mode === 'external' ? styles.modeBtnActive : {}) }}
              onClick={() => setMode('external')}
            >
              <GearSix size={14} weight="bold" aria-hidden />
              <span>{tr('用外部 AI Agent（本机开发推荐）')}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'arko'}
              data-external-agent-modal-tab="arko"
              style={{ ...styles.modeBtn, ...(mode === 'arko' ? styles.modeBtnActive : {}) }}
              onClick={() => setMode('arko')}
            >
              <Sparkle size={14} weight="fill" aria-hidden />
              <span>{tr('找 Arko 立即制作')}</span>
            </button>
          </div>

          {/* Starter Ideas */}
          <div style={styles.section}>
            <div style={styles.sectionLabel}>
              {isTeam ? tr('常见团队小程序方向（点击一键填入）') : tr('参考方向（可选，也可自由输入需求）')}
            </div>
            <div style={styles.ideaGrid}>
              {ideas.map((idea, idx) => {
                const active = selectedIdeaTitle === idea.title
                return (
                  <button
                    key={idea.title}
                    type="button"
                    data-external-agent-idea={String(idx)}
                    style={{
                      ...styles.ideaCard,
                      ...(active ? { borderColor: arkmeTheme.accent, background: arkmeTheme.accentSoft } : {}),
                    }}
                    onClick={() => {
                      setSelectedIdeaTitle(idea.title)
                      setRequirement(idea.prompt)
                    }}
                  >
                    <strong style={{ fontSize: 12.5, color: arkmeTheme.text }}>{tr(idea.title)}</strong>
                    <span style={{ fontSize: 11.5, color: arkmeTheme.secondary, lineHeight: '16px' }}>{tr(idea.painPoint)}</span>
                  </button>
                )
              })}
            </div>
          </div>

          {/* Requirement Editor */}
          <label style={styles.section}>
            <span style={styles.sectionLabel}>{tr('小程序需求描述')}</span>
            <textarea
              data-external-agent-requirement-input="true"
              value={requirement}
              onChange={event => setRequirement(event.target.value)}
              placeholder={isTeam
                ? tr('例如：帮我们团队做一个采购与报销台账小程序，支持成员提交明细、按月汇总与审批状态流转…')
                : tr('例如：做一个极简番茄钟与专注看板小程序，支持离线记录和深浅色模式…')}
              style={styles.textarea}
            />
          </label>

          {mode === 'external' ? (
            <>
              {/* Quick Local Setup Strip */}
              <div style={styles.setupBox}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 12, fontWeight: 650, color: arkmeTheme.text }}>
                    {tr('首次在本机使用？两选一快速接入外部 Agent')}
                  </span>
                  {accountScope && (
                    <button
                      type="button"
                      data-external-agent-open-config="true"
                      style={styles.linkBtn}
                      onClick={() => setShowExternalAiConfig(true)}
                    >
                      <span>{tr('一键配置 Claude / Codex / Antigravity（MCP）')}</span>
                      <CaretRight size={12} aria-hidden />
                    </button>
                  )}
                </div>
                <div style={styles.cmdRow}>
                  <code style={styles.cmdCode}>{EXTERNAL_AGENT_SKILL_INSTALL_CMD}</code>
                  <button
                    type="button"
                    data-external-agent-copy-skill="true"
                    style={styles.smallBtn}
                    onClick={() => {
                      void handleCopy('skill', EXTERNAL_AGENT_SKILL_INSTALL_CMD, tr('已复制 Agent Skill 安装命令，在终端运行即可让 Claude / Cursor / Codex / Antigravity 掌握即我小程序规范'))
                    }}
                  >
                    {copiedKey === 'skill' ? <CheckCircle size={13} weight="fill" aria-hidden /> : null}
                    <span>{copiedKey === 'skill' ? tr('已复制') : tr('复制安装命令')}</span>
                  </button>
                </div>
              </div>

              {/* Prompt Preview + Copy */}
              <div style={styles.section}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={styles.sectionLabel}>{tr('完整开发提示词（零隐私泄露 · 内置 CLI 与远程 MCP 契约）')}</span>
                  <span style={styles.safeBadge}>{tr('零敏感信息')}</span>
                </div>
                <pre data-external-agent-prompt-preview="true" style={styles.promptPreview}>{externalPrompt}</pre>
                <div style={styles.actionRow}>
                  <button
                    type="button"
                    data-arkme-feedback="primary"
                    data-external-agent-copy-prompt="true"
                    style={styles.primaryBtn}
                    onClick={() => {
                      void handleCopy('prompt', externalPrompt, tr('已复制完整开发提示词，直接粘贴到 Claude Code / Cursor / Codex / Antigravity 即可开发并私有发布'))
                    }}
                  >
                    {copiedKey === 'prompt' ? <CheckCircle size={15} weight="fill" aria-hidden /> : null}
                    <span>{copiedKey === 'prompt' ? tr('已复制开发提示词') : tr('复制开发提示词')}</span>
                  </button>
                </div>
                {copyFeedback !== '' && (
                  <div role="status" style={styles.feedbackText}>{copyFeedback}</div>
                )}
                <div style={styles.hintText}>
                  {isTeam
                    ? tr('安全边界：外部 Agent 仅发布本人私有版或团队预览草稿（--visibility team --channel draft），不会自动公开上架；完成后回到此处一键确认发布到团队内部。')
                    : tr('安全边界：外部 Agent 仅发布本人私有版或作者预览草稿，不会自动公开上架；完成后回到「市集 → 我的作品 → 小程序」实测并上架。')}
                </div>
              </div>
            </>
          ) : (
            <div style={styles.section}>
              <div style={styles.actionRow}>
                <button
                  type="button"
                  data-arkme-feedback="primary"
                  data-external-agent-send-arko="true"
                  style={styles.primaryBtn}
                  onClick={handleSendToArko}
                >
                  <Sparkle size={15} weight="fill" aria-hidden />
                  <span>{tr('发给 Arko 开始制作')}</span>
                </button>
              </div>
              <div style={styles.hintText}>
                {isTeam
                  ? tr('将在 Arko 对话中为你生成团队小程序私有版本，测试满意后回到本团队「发布已有作品」即可设为仅团队内部可见。')
                  : tr('将在 Arko 对话中为你生成小程序并收录至「市集 → 我的作品」，随时可预览、发布到团队或公开上架。')}
              </div>
            </div>
          )}

          {isTeam && onOpenPublishExisting && (
            <button
              type="button"
              data-external-agent-publish-existing="true"
              style={styles.publishExistingBar}
              onClick={() => {
                onClose()
                onOpenPublishExisting()
              }}
            >
              <div style={{ display: 'grid', gap: 2, textAlign: 'left' }}>
                <strong style={{ fontSize: 13, color: arkmeTheme.text }}>
                  {tr('已有私有小程序？直接发布到「{v0}」内部', { v0: teamContext?.teamName || tr('本团队') })}
                </strong>
                <span style={{ fontSize: 11.5, color: arkmeTheme.secondary }}>
                  {tr('从我的小程序列表中勾选并确认，仅本团队成员可见可用，不上架公开市集')}
                </span>
              </div>
              <CaretRight size={15} color={arkmeTheme.tertiary} aria-hidden />
            </button>
          )}
        </div>
      </section>

      {showExternalAiConfig && accountScope && (
        <ArkmeExternalAi
          key={accountScope}
          accountScope={accountScope}
          displayName=""
          onClose={() => setShowExternalAiConfig(false)}
        />
      )}
    </div>
  )
}

const styles: Record<string, CSSProperties> = {
  backdrop: {
    position: 'fixed',
    inset: 0,
    zIndex: 90,
    display: 'grid',
    placeItems: 'center',
    background: 'rgba(15, 23, 42, .42)',
    padding: 20,
    boxSizing: 'border-box',
  },
  dialog: {
    width: 'min(680px, 100%)',
    maxHeight: 'calc(100vh - 48px)',
    display: 'flex',
    flexDirection: 'column',
    borderRadius: 16,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.base,
    color: arkmeTheme.text,
    boxShadow: '0 24px 64px rgba(15, 23, 42, .24)',
    overflow: 'hidden',
  },
  header: {
    padding: '16px 20px 14px',
    borderBottom: `1px solid ${arkmeTheme.borderSoft}`,
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
  },
  headerIcon: {
    width: 34,
    height: 34,
    borderRadius: 10,
    background: arkmeTheme.accentSoft,
    color: arkmeTheme.accent,
    display: 'grid',
    placeItems: 'center',
    flex: 'none',
  },
  title: { margin: 0, fontSize: 16, fontWeight: 700, color: arkmeTheme.text },
  subtitle: { margin: '3px 0 0', fontSize: 12, color: arkmeTheme.secondary, lineHeight: '17px' },
  closeBtn: {
    width: 30,
    height: 30,
    borderRadius: 8,
    border: 0,
    background: 'transparent',
    color: arkmeTheme.secondary,
    display: 'grid',
    placeItems: 'center',
    cursor: 'pointer',
    flex: 'none',
  },
  body: {
    padding: '16px 20px 20px',
    overflowY: 'auto',
    display: 'grid',
    gap: 14,
  },
  modeRow: {
    display: 'grid',
    gridTemplateColumns: '1fr 1fr',
    gap: 6,
    padding: 4,
    borderRadius: 11,
    background: arkmeTheme.layer2,
  },
  modeBtn: {
    height: 34,
    borderRadius: 8,
    border: 0,
    background: 'transparent',
    color: arkmeTheme.secondary,
    font: 'inherit',
    fontSize: 12.5,
    fontWeight: 600,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    cursor: 'pointer',
  },
  modeBtnActive: {
    background: arkmeTheme.base,
    color: arkmeTheme.accent,
    boxShadow: '0 1px 3px rgba(15, 23, 42, .08)',
  },
  section: { display: 'grid', gap: 7 },
  sectionLabel: { fontSize: 12, fontWeight: 600, color: arkmeTheme.secondary },
  ideaGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(185px, 1fr))',
    gap: 8,
  },
  ideaCard: {
    padding: '9px 11px',
    borderRadius: 10,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer1,
    textAlign: 'left',
    display: 'grid',
    gap: 3,
    cursor: 'pointer',
    font: 'inherit',
  },
  textarea: {
    width: '100%',
    minHeight: 74,
    padding: '9px 11px',
    borderRadius: 10,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer1,
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 13,
    lineHeight: '19px',
    resize: 'vertical',
    boxSizing: 'border-box',
  },
  setupBox: {
    padding: '11px 13px',
    borderRadius: 11,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer1,
    display: 'grid',
    gap: 8,
  },
  cmdRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
  },
  cmdCode: {
    flex: 1,
    minWidth: 200,
    padding: '6px 9px',
    borderRadius: 7,
    background: arkmeTheme.layer2,
    color: arkmeTheme.text,
    fontSize: 11.5,
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
    overflowX: 'auto',
    whiteSpace: 'nowrap',
  },
  smallBtn: {
    height: 30,
    padding: '0 11px',
    borderRadius: 8,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.base,
    color: arkmeTheme.text,
    font: 'inherit',
    fontSize: 12,
    fontWeight: 600,
    display: 'inline-flex',
    alignItems: 'center',
    gap: 5,
    cursor: 'pointer',
    flex: 'none',
  },
  linkBtn: {
    border: 0,
    padding: 0,
    background: 'transparent',
    color: arkmeTheme.accent,
    font: 'inherit',
    fontSize: 12,
    fontWeight: 600,
    display: 'inline-flex',
    alignItems: 'center',
    gap: 3,
    cursor: 'pointer',
  },
  safeBadge: {
    fontSize: 10.5,
    fontWeight: 650,
    color: '#16A34A',
    background: 'rgba(22, 163, 74, .12)',
    padding: '2px 7px',
    borderRadius: 999,
  },
  promptPreview: {
    margin: 0,
    maxHeight: 150,
    overflowY: 'auto',
    padding: '10px 12px',
    borderRadius: 10,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer1,
    color: arkmeTheme.secondary,
    fontSize: 11.5,
    lineHeight: '17px',
    whiteSpace: 'pre-wrap',
    wordBreak: 'break-word',
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
  },
  actionRow: { display: 'flex', alignItems: 'center', gap: 10 },
  primaryBtn: {
    flex: 1,
    height: 38,
    padding: '0 16px',
    borderRadius: 10,
    border: 0,
    background: arkmeTheme.accent,
    color: '#FFFFFF',
    font: 'inherit',
    fontSize: 13.5,
    fontWeight: 650,
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    cursor: 'pointer',
  },
  feedbackText: {
    fontSize: 12,
    color: '#16A34A',
    fontWeight: 550,
  },
  hintText: {
    fontSize: 11.5,
    color: arkmeTheme.tertiary,
    lineHeight: '17px',
  },
  publishExistingBar: {
    width: '100%',
    padding: '11px 13px',
    borderRadius: 11,
    border: `1px solid ${arkmeTheme.borderSoft}`,
    background: arkmeTheme.layer1,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    cursor: 'pointer',
    font: 'inherit',
  },
}
