// PARITY_SPEC: docs/feature-parity/team-scene-templates-and-shortcuts.md
import { useState } from 'react'
import { House } from '@phosphor-icons/react/dist/icons/House'
import { Buildings } from '@phosphor-icons/react/dist/icons/Buildings'
import { GraduationCap } from '@phosphor-icons/react/dist/icons/GraduationCap'
import { Compass } from '@phosphor-icons/react/dist/icons/Compass'
import { LockSimple } from '@phosphor-icons/react/dist/icons/LockSimple'
import { Sparkle } from '@phosphor-icons/react/dist/icons/Sparkle'
import { ArrowRight } from '@phosphor-icons/react/dist/icons/ArrowRight'
import { UsersThree } from '@phosphor-icons/react/dist/icons/UsersThree'
import {
  BUILTIN_TEAM_TEMPLATES_CATALOG,
  resolveSceneThemeTokens,
  type TeamScene,
  type TeamTemplatesCatalog,
} from '../../team-phase1-contract.js'
import { arkmeTheme as theme } from '../arkme-theme.js'
import { tr, useArkmeLocale } from '../locale.js'

function sceneIcon(scene: TeamScene, size = 18) {
  switch (scene) {
    case 'family': return <House size={size} weight="duotone" aria-hidden />
    case 'company': return <Buildings size={size} weight="duotone" aria-hidden />
    case 'class': return <GraduationCap size={size} weight="duotone" aria-hidden />
    case 'circle': return <Compass size={size} weight="duotone" aria-hidden />
  }
}

export function TeamShowcaseView({
  catalog = BUILTIN_TEAM_TEMPLATES_CATALOG,
  onCreateWithScene,
  onJoinTeam,
}: {
  catalog?: TeamTemplatesCatalog | undefined
  onCreateWithScene(scene: TeamScene): void
  onJoinTeam(): void
}) {
  useArkmeLocale()
  const [selectedScene, setSelectedScene] = useState<TeamScene>('family')
  const templates = catalog.templates.length > 0 ? catalog.templates : BUILTIN_TEAM_TEMPLATES_CATALOG.templates
  const activeTemplate = templates.find(t => t.scene === selectedScene) ?? templates[0]!
  const sample = catalog.showcase_samples.find(s => s.scene === activeTemplate.scene)
  const tokens = resolveSceneThemeTokens(activeTemplate.scene)

  return (
    <section
      data-team-showcase="true"
      data-team-showcase-readonly="true"
      data-team-showcase-system="true"
      aria-label={tr('团队场景价值橱窗')}
      style={{
        height: '100%',
        overflowY: 'auto',
        padding: '28px 32px 48px',
        boxSizing: 'border-box',
        background: theme.base,
        color: theme.text,
      }}
    >
      <div style={{ maxWidth: 920, margin: '0 auto', display: 'grid', gap: 20 }}>
        <header style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16 }}>
          <div style={{ display: 'grid', gap: 6 }}>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
              <span
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: 5,
                  padding: '3px 10px', borderRadius: 999,
                  background: tokens.badgeBg, color: tokens.badgeText,
                  fontSize: 11.5, fontWeight: 600,
                }}
              >
                <Sparkle size={13} weight="fill" aria-hidden />
                {tr('团队 — 和家人、班级、朋友或同事共建共享空间')}
              </span>
            </div>
            <h1 style={{ margin: 0, fontSize: 24, lineHeight: '32px', fontWeight: 700 }}>
              {tr('不只属于公司：装在个人 AI 里的轻量共同体')}
            </h1>
            <p style={{ margin: 0, fontSize: 13.5, lineHeight: '21px', color: theme.secondary, maxWidth: 640 }}>
              {tr('无需拉人即可先体验官方只读样板；建队后自动预装对应模板小程序与推荐网格，个人快记与隐私始终完全隔离。')}
            </p>
          </div>
          <button
            type="button"
            data-team-showcase-join="true"
            onClick={onJoinTeam}
            style={{
              height: 36, padding: '0 14px', borderRadius: 10,
              border: `1px solid ${theme.borderSoft}`,
              background: theme.layer1, color: theme.text,
              display: 'inline-flex', alignItems: 'center', gap: 6,
              font: 'inherit', fontSize: 13, fontWeight: 550, cursor: 'pointer',
            }}
          >
            <UsersThree size={16} aria-hidden />
            {tr('通过即我号加入团队')}
          </button>
        </header>

        <div
          role="tablist"
          aria-label={tr('团队场景模板')}
          style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 10 }}
        >
          {templates.map(tpl => {
            const active = tpl.scene === activeTemplate.scene
            const t = resolveSceneThemeTokens(tpl.scene)
            return (
              <button
                key={tpl.scene}
                type="button"
                role="tab"
                aria-selected={active}
                data-team-showcase-tab={tpl.scene}
                onClick={() => setSelectedScene(tpl.scene)}
                style={{
                  textAlign: 'left',
                  padding: '12px 14px',
                  borderRadius: 14,
                  border: active ? `1.5px solid ${t.accentHex}` : `1px solid ${theme.borderSoft}`,
                  background: active ? t.surfaceHex : theme.layer1,
                  color: theme.text,
                  cursor: 'pointer',
                  display: 'grid',
                  gap: 6,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: t.accentHex, fontWeight: 650, fontSize: 14 }}>
                    {sceneIcon(tpl.scene, 18)}
                    <span style={{ color: '#111827' }}>{tpl.label}</span>
                  </span>
                  {tpl.status === 'coming_soon' && (
                    <span style={{ fontSize: 10.5, padding: '1px 6px', borderRadius: 999, background: theme.layer2, color: theme.secondary }}>
                      {tr('即将推出')}
                    </span>
                  )}
                </div>
                <span style={{ fontSize: 12, lineHeight: '17px', color: active ? '#374151' : theme.secondary }}>
                  {tpl.tagline}
                </span>
              </button>
            )
          })}
        </div>

        <article
          data-team-showcase-sample={sample?.sample_id ?? `preview-${activeTemplate.scene}`}
          style={{
            borderRadius: 18,
            border: `1.5px solid ${tokens.borderHex}`,
            background: tokens.surfaceHex,
            color: '#111827',
            padding: '20px 22px',
            display: 'grid',
            gap: 16,
          }}
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <div style={{ display: 'grid', gap: 4 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 18, fontWeight: 700, color: '#111827' }}>
                  {sample?.team_name ?? `${activeTemplate.label}（模板预告）`}
                </span>
                <span
                  data-team-showcase-badge="readonly"
                  style={{
                    display: 'inline-flex', alignItems: 'center', gap: 4,
                    fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 999,
                    background: '#ffffff', border: `1px solid ${tokens.borderHex}`, color: tokens.badgeText,
                  }}
                >
                  <LockSimple size={11} weight="bold" aria-hidden />
                  {tr('官方样板 · 只读体验')}
                </span>
              </div>
              <span style={{ fontSize: 12.5, color: '#4B5563' }}>
                {sample?.tagline ?? activeTemplate.template_manifest?.subtitle ?? ''}
              </span>
            </div>
            {sample && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                {(sample.member_preview ?? []).map(name => (
                  <span
                    key={name}
                    style={{
                      fontSize: 11.5, padding: '3px 9px', borderRadius: 999,
                      background: 'rgba(255,255,255,0.85)', border: `1px solid ${tokens.borderHex}`,
                      color: '#374151',
                    }}
                  >
                    {name}
                  </span>
                ))}
              </div>
            )}
          </div>

          {sample ? (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
                {(sample.recommended_entries ?? []).map(entry => (
                  <div
                    key={entry.id}
                    style={{
                      padding: '12px 13px', borderRadius: 12,
                      background: '#ffffff', border: `1px solid ${tokens.borderHex}`,
                      display: 'grid', gap: 3,
                    }}
                  >
                    <strong style={{ fontSize: 13.5, color: '#111827' }}>{entry.title}</strong>
                    {entry.subtitle && <span style={{ fontSize: 11.5, color: '#6B7280' }}>{entry.subtitle}</span>}
                    <span style={{ fontSize: 10.5, color: tokens.accentHex, fontWeight: 600, marginTop: 2 }}>
                      {tr('样板演示 · 不写入账号数据')}
                    </span>
                  </div>
                ))}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
                {(sample.docs ?? []).map(doc => (
                  <div
                    key={doc.slug}
                    style={{
                      padding: '10px 12px', borderRadius: 10,
                      background: 'rgba(255,255,255,0.75)', border: `1px dashed ${tokens.borderHex}`,
                      display: 'grid', gap: 2,
                    }}
                  >
                    <span style={{ fontSize: 12.5, fontWeight: 600, color: '#111827' }}>{doc.title}</span>
                    <span style={{ fontSize: 11.5, color: '#6B7280' }}>{doc.summary}</span>
                  </div>
                ))}
              </div>
              <ul style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 4, fontSize: 12.5, color: '#374151' }}>
                {(sample.highlights ?? []).map(item => <li key={item}>{item}</li>)}
              </ul>
            </>
          ) : (
            <div style={{ display: 'grid', gap: 10 }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10 }}>
                {(activeTemplate.template_manifest?.preinstalled_miniapps ?? []).map(app => (
                  <div
                    key={app.slug}
                    style={{
                      padding: '12px 13px', borderRadius: 12,
                      background: '#ffffff', border: `1px solid ${tokens.borderHex}`,
                      display: 'grid', gap: 3,
                    }}
                  >
                    <strong style={{ fontSize: 13.5 }}>{app.name}</strong>
                    <span style={{ fontSize: 12, color: '#6B7280' }}>{app.description}</span>
                  </div>
                ))}
              </div>
              <p style={{ margin: 0, fontSize: 12.5, color: '#4B5563' }}>
                {tr('该场景完整模板将在下一阶段随共享记忆与专属权限开放；现在可先体验并创建「一家人」或「工作团队」。')}
              </p>
            </div>
          )}

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, paddingTop: 4 }}>
            <span style={{ fontSize: 11.5, color: '#6B7280' }}>
              {tr('只读样板不计入团队数量上限，不可写入消息、不可举报。')}
            </span>
            <button
              type="button"
              data-team-showcase-create={activeTemplate.creatable ? activeTemplate.scene : 'family'}
              onClick={() => onCreateWithScene(activeTemplate.creatable ? activeTemplate.scene : 'family')}
              style={{
                height: 38, padding: '0 18px', borderRadius: 10, border: 0,
                background: activeTemplate.creatable ? tokens.accentHex : '#D97706',
                color: '#ffffff',
                display: 'inline-flex', alignItems: 'center', gap: 8,
                font: 'inherit', fontSize: 13.5, fontWeight: 650, cursor: 'pointer',
              }}
            >
              <span>
                {activeTemplate.creatable
                  ? tr('用「{v0}」模板 10 秒建队', { v0: activeTemplate.label })
                  : tr('先用「一家人」模板 10 秒建队')}
              </span>
              <ArrowRight size={15} weight="bold" aria-hidden />
            </button>
          </div>
        </article>
      </div>
    </section>
  )
}
