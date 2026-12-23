// PARITY_SPEC: docs/feature-parity/team-scene-templates-and-shortcuts.md
export type TeamScene = 'family' | 'class' | 'circle' | 'company'

export interface TeamTemplateMiniAppRef {
  slug: string
  name: string
  description: string
  icon_key: string
  default_page?: string
  required?: boolean
}

export interface TeamTemplateDocStarter {
  slug: string
  title: string
  summary: string
}

export interface TeamTemplateModuleFlags {
  enterprise_codex: boolean
  enterprise_ai_board: boolean
  enterprise_intake: boolean
  external_channel: boolean
  team_world: boolean
  team_docs: boolean
  team_groups: boolean
  team_hardware: boolean
  team_miniapps: boolean
  recommended_entries: boolean
}

export interface TeamTemplateManifest {
  schema_version: number
  scene: TeamScene
  display_name: string
  subtitle: string
  theme_token: string
  accent_hex: string
  surface_hex: string
  border_hex: string
  preinstalled_miniapps: TeamTemplateMiniAppRef[]
  enabled_modules: TeamTemplateModuleFlags
  starter_docs?: TeamTemplateDocStarter[]
}

export interface TeamSceneTemplate {
  scene: TeamScene
  label: string
  tagline: string
  status: 'ready' | 'coming_soon'
  creatable: boolean
  featured: boolean
  template_manifest: TeamTemplateManifest
}

export interface OfficialShowcaseEntry {
  id: string
  kind: string
  title: string
  subtitle?: string
  icon_key: string
  hint?: string
}

export interface OfficialShowcaseSample {
  sample_id: string
  scene: TeamScene
  team_name: string
  tagline: string
  system: true
  is_system_showcase: true
  read_only: true
  member_preview: string[]
  recommended_entries: OfficialShowcaseEntry[]
  miniapps: TeamTemplateMiniAppRef[]
  docs: TeamTemplateDocStarter[]
  highlights: string[]
  template_manifest: TeamTemplateManifest
}

export interface TeamTemplatesCatalog {
  schema_version: number
  templates: TeamSceneTemplate[]
  showcase_samples: OfficialShowcaseSample[]
}

export type TeamRecommendedEntryKind =
  | 'miniapp'
  | 'miniapp_page'
  | 'team_doc'
  | 'team_group'
  | 'team_channel'
  | 'external_url'

export interface TeamRecommendedEntry {
  id: string
  kind: TeamRecommendedEntryKind
  title: string
  subtitle?: string
  target: string
  page?: string
  team_jotmo_id?: string
  icon_ref?: string
  sort_order?: number
}

export interface TeamRecommendedEntriesSnapshot {
  schemaVersion: number
  revision: number
  canManage: boolean
  maxItems: number
  items: TeamRecommendedEntry[]
  degraded?: boolean
}

export type UserShortcutPinKind =
  | 'miniapp'
  | 'miniapp_page'
  | 'team_doc'
  | 'team_group'
  | 'team_channel'
  | 'system_module'
  | 'team_home'
  | 'external_url'

export interface UserShortcutPin {
  id: string
  kind: UserShortcutPinKind
  title: string
  target: string
  page?: string
  team_id?: number
  team_jotmo_id?: string
  team_name?: string
  team_scene?: TeamScene | ''
  icon_ref?: string
  sort_order?: number
}

export interface UserShortcutPinsSnapshot {
  schemaVersion: number
  revision: number
  maxItems: number
  items: UserShortcutPin[]
  degraded?: boolean
}

export interface TeamMiniAppCatalogItem {
  extension_id: string
  name: string
  description: string
  icon_ref?: string
  visibility: string
  status: string
  publisher_type: string
  publisher_team_id: number
  publisher_team_name?: string
  latest_version: string
  display_layout?: string
  updated_at?: number
  installers_count?: number
}

export interface RecentMiniAppItem {
  extension_id: string
  name: string
  description: string
  icon_ref?: string
  visibility: string
  publisher_type: string
  publisher_team_id?: number
  publisher_team_name?: string
  latest_version: string
  display_layout?: string
  last_opened_at: number
  open_count: number
  last_source?: string
  last_team_id?: number
  last_page?: string
}

export const MAX_TEAM_RECOMMENDED_ENTRIES = 30
export const MAX_USER_SHORTCUT_PINS = 24

const UUID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const SAFE_TARGET_RE = /^[a-zA-Z0-9._-]{3,128}$/
const SAFE_PAGE_RE = /^\/?[a-zA-Z0-9/_-]{1,128}(\?[a-zA-Z0-9_=&.%-]{1,128})?$/

export function normalizeTeamScene(raw: unknown): TeamScene | '' {
  if (typeof raw !== 'string') return ''
  const s = raw.trim().toLowerCase()
  if (s === 'family' || s === 'class' || s === 'circle' || s === 'company') return s
  return ''
}

export interface SceneThemeTokens {
  scene: TeamScene | 'default'
  label: string
  accentHex: string
  surfaceHex: string
  borderHex: string
  badgeBg: string
  badgeText: string
}

export function resolveSceneThemeTokens(rawScene?: string | null): SceneThemeTokens {
  const scene = normalizeTeamScene(rawScene)
  switch (scene) {
    case 'family':
      return {
        scene: 'family',
        label: '一家人',
        accentHex: '#D97706',
        surfaceHex: '#FFFBEB',
        borderHex: '#FDE68A',
        badgeBg: '#FEF3C7',
        badgeText: '#92400E',
      }
    case 'class':
      return {
        scene: 'class',
        label: '班级',
        accentHex: '#059669',
        surfaceHex: '#ECFDF5',
        borderHex: '#A7F3D0',
        badgeBg: '#D1FAE5',
        badgeText: '#065F46',
      }
    case 'circle':
      return {
        scene: 'circle',
        label: '兴趣圈',
        accentHex: '#7C3AED',
        surfaceHex: '#F5F3FF',
        borderHex: '#DDD6FE',
        badgeBg: '#EDE9FE',
        badgeText: '#5B21B6',
      }
    case 'company':
    default:
      return {
        scene: scene === 'company' ? 'company' : 'default',
        label: scene === 'company' ? '工作团队' : '团队',
        accentHex: '#2563EB',
        surfaceHex: '#EFF6FF',
        borderHex: '#BFDBFE',
        badgeBg: '#DBEAFE',
        badgeText: '#1E40AF',
      }
  }
}

export function isSafeRelativePage(raw: string): boolean {
  const s = raw.trim()
  if (s === '') return true
  if (s.length > 256 || s.includes('://') || s.startsWith('//') || s.includes('\\') || s.includes('..')) {
    return false
  }
  return SAFE_PAGE_RE.test(s)
}

export function extractExternalHostLabel(rawUrl: string): string {
  try {
    const u = new URL(rawUrl)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
    return u.hostname
  } catch {
    return ''
  }
}

function isValidRecommendedKind(raw: unknown): raw is TeamRecommendedEntryKind {
  return raw === 'miniapp'
    || raw === 'miniapp_page'
    || raw === 'team_doc'
    || raw === 'team_group'
    || raw === 'team_channel'
    || raw === 'external_url'
}

function isValidShortcutKind(raw: unknown): raw is UserShortcutPinKind {
  return isValidRecommendedKind(raw) || raw === 'system_module' || raw === 'team_home'
}

export function sanitizeRecommendedEntries(raw: unknown): TeamRecommendedEntry[] | undefined {
  if (!Array.isArray(raw) || raw.length > MAX_TEAM_RECOMMENDED_ENTRIES) return undefined
  const out: TeamRecommendedEntry[] = []
  const seen = new Set<string>()
  for (let i = 0; i < raw.length; i += 1) {
    const row = raw[i]
    if (!row || typeof row !== 'object') return undefined
    const r = row as Record<string, unknown>
    const id = typeof r.id === 'string' ? r.id.trim() : ''
    const kind = r.kind
    const title = typeof r.title === 'string' ? r.title.trim() : ''
    const subtitle = typeof r.subtitle === 'string' ? r.subtitle.trim() : ''
    const target = typeof r.target === 'string' ? r.target.trim() : ''
    const page = typeof r.page === 'string' ? r.page.trim() : ''
    if (!UUID_RE.test(id) || seen.has(id) || !isValidRecommendedKind(kind) || title === '' || Array.from(title).length > 40) {
      return undefined
    }
    if (Array.from(subtitle).length > 80) return undefined
    if (kind === 'external_url') {
      if (!extractExternalHostLabel(target)) return undefined
    } else if (kind === 'miniapp') {
      if (!SAFE_TARGET_RE.test(target)) return undefined
    } else if (kind === 'miniapp_page') {
      if (!SAFE_TARGET_RE.test(target) || page === '' || !isSafeRelativePage(page)) return undefined
    } else if (target === '' || target.length > 256 || !isSafeRelativePage(page)) {
      return undefined
    }
    seen.add(id)
    out.push({
      id,
      kind,
      title,
      ...(subtitle ? { subtitle } : {}),
      target,
      ...(page && kind !== 'external_url' && kind !== 'miniapp' ? { page } : {}),
      ...(typeof r.team_jotmo_id === 'string' && r.team_jotmo_id.trim() ? { team_jotmo_id: r.team_jotmo_id.trim().slice(0, 64) } : {}),
      ...(typeof r.icon_ref === 'string' && r.icon_ref.trim() ? { icon_ref: r.icon_ref.trim().slice(0, 256) } : {}),
      sort_order: typeof r.sort_order === 'number' && Number.isFinite(r.sort_order) ? Math.max(0, Math.min(10000, Math.trunc(r.sort_order))) : i,
    })
  }
  return out
}

export function sanitizeShortcutPins(raw: unknown): UserShortcutPin[] | undefined {
  if (!Array.isArray(raw) || raw.length > MAX_USER_SHORTCUT_PINS) return undefined
  const out: UserShortcutPin[] = []
  const seen = new Set<string>()
  for (let i = 0; i < raw.length; i += 1) {
    const row = raw[i]
    if (!row || typeof row !== 'object') return undefined
    const r = row as Record<string, unknown>
    const id = typeof r.id === 'string' ? r.id.trim() : ''
    const kind = r.kind
    const title = typeof r.title === 'string' ? r.title.trim() : ''
    const target = typeof r.target === 'string' ? r.target.trim() : ''
    const page = typeof r.page === 'string' ? r.page.trim() : ''
    if (!UUID_RE.test(id) || seen.has(id) || !isValidShortcutKind(kind) || title === '' || Array.from(title).length > 40) {
      return undefined
    }
    if (kind === 'external_url') {
      if (!extractExternalHostLabel(target)) return undefined
    } else if (kind === 'miniapp' || kind === 'system_module') {
      if (!SAFE_TARGET_RE.test(target)) return undefined
    } else if (kind === 'miniapp_page') {
      if (!SAFE_TARGET_RE.test(target) || page === '' || !isSafeRelativePage(page)) return undefined
    } else if (target === '' || target.length > 256 || !isSafeRelativePage(page)) {
      return undefined
    }
    const teamScene = normalizeTeamScene(r.team_scene)
    const teamId = typeof r.team_id === 'number' && Number.isSafeInteger(r.team_id) && r.team_id > 0 ? r.team_id : undefined
    seen.add(id)
    out.push({
      id,
      kind,
      title,
      target,
      ...(page && kind !== 'external_url' && kind !== 'miniapp' && kind !== 'system_module' ? { page } : {}),
      ...(teamId !== undefined ? { team_id: teamId } : {}),
      ...(typeof r.team_jotmo_id === 'string' && r.team_jotmo_id.trim() ? { team_jotmo_id: r.team_jotmo_id.trim().slice(0, 64) } : {}),
      ...(typeof r.team_name === 'string' && r.team_name.trim() ? { team_name: r.team_name.trim().slice(0, 64) } : {}),
      ...(teamScene ? { team_scene: teamScene } : {}),
      ...(typeof r.icon_ref === 'string' && r.icon_ref.trim() ? { icon_ref: r.icon_ref.trim().slice(0, 256) } : {}),
      sort_order: typeof r.sort_order === 'number' && Number.isFinite(r.sort_order) ? Math.max(0, Math.min(10000, Math.trunc(r.sort_order))) : i,
    })
  }
  return out
}

export function sanitizeTemplatesCatalog(raw: unknown): TeamTemplatesCatalog | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const data = raw as Record<string, unknown>
  if (!Array.isArray(data.templates) || !Array.isArray(data.showcase_samples)) return undefined
  const templates = data.templates.filter((item): item is TeamTemplatesCatalog['templates'][number] => {
    if (!item || typeof item !== 'object') return false
    const t = item as Record<string, unknown>
    if (!normalizeTeamScene(t.scene) || typeof t.label !== 'string' || typeof t.tagline !== 'string') return false
    const m = t.template_manifest
    if (!m || typeof m !== 'object') return false
    const manifest = m as Record<string, unknown>
    const validMiniApps = Array.isArray(manifest.preinstalled_miniapps)
      && manifest.preinstalled_miniapps.every(app => {
        if (!app || typeof app !== 'object') return false
        const a = app as Record<string, unknown>
        return typeof a.slug === 'string' && typeof a.name === 'string' && typeof a.description === 'string'
      })
    const validDocs = manifest.starter_docs === undefined
      || (Array.isArray(manifest.starter_docs) && manifest.starter_docs.every(doc => {
        if (!doc || typeof doc !== 'object') return false
        const d = doc as Record<string, unknown>
        return typeof d.slug === 'string' && typeof d.title === 'string' && typeof d.summary === 'string'
      }))
    return typeof manifest.subtitle === 'string' && validMiniApps && validDocs
  })
  if (templates.length === 0) return undefined
  const showcaseSamples = data.showcase_samples.filter((item): item is TeamTemplatesCatalog['showcase_samples'][number] => {
    if (!item || typeof item !== 'object') return false
    const s = item as Record<string, unknown>
    return typeof s.sample_id === 'string'
      && Boolean(normalizeTeamScene(s.scene))
      && typeof s.team_name === 'string'
      && typeof s.tagline === 'string'
      && Array.isArray(s.member_preview)
      && s.member_preview.every(v => typeof v === 'string')
      && Array.isArray(s.recommended_entries)
      && s.recommended_entries.every(entry => {
        if (!entry || typeof entry !== 'object') return false
        const e = entry as Record<string, unknown>
        return typeof e.id === 'string' && typeof e.title === 'string' && (e.subtitle === undefined || typeof e.subtitle === 'string')
      })
      && Array.isArray(s.docs)
      && s.docs.every(doc => {
        if (!doc || typeof doc !== 'object') return false
        const d = doc as Record<string, unknown>
        return typeof d.slug === 'string' && typeof d.title === 'string' && typeof d.summary === 'string'
      })
      && Array.isArray(s.highlights)
      && s.highlights.every(v => typeof v === 'string')
  })
  return {
    schema_version: 1,
    templates,
    showcase_samples: showcaseSamples,
  }
}

export const BUILTIN_TEAM_TEMPLATES_CATALOG: TeamTemplatesCatalog = {
  schema_version: 1,
  templates: [
    {
      scene: 'family',
      label: '一家人',
      tagline: '和家人共享日程、账本、旅行清单与温暖小世界',
      status: 'ready',
      creatable: true,
      featured: true,
      template_manifest: {
        schema_version: 1,
        scene: 'family',
        display_name: '一家人',
        subtitle: '温暖清爽的家庭共享空间，零企业管理负担',
        theme_token: 'family-warm',
        accent_hex: '#D97706',
        surface_hex: '#FFFBEB',
        border_hex: '#FDE68A',
        preinstalled_miniapps: [
          { slug: 'family-menu', name: '周末点菜', description: '全家投票选菜与采购清单', icon_key: 'utensils', default_page: 'menu' },
          { slug: 'family-ledger', name: '家庭账本', description: '日常开支透明记录与月度汇总', icon_key: 'wallet', default_page: 'overview' },
          { slug: 'family-checklist', name: '家庭共享清单', description: '装修尺寸、出行打包、常备药品', icon_key: 'check-square', default_page: 'lists' },
        ],
        enabled_modules: {
          enterprise_codex: false,
          enterprise_ai_board: false,
          enterprise_intake: false,
          external_channel: false,
          team_world: true,
          team_docs: true,
          team_groups: true,
          team_hardware: false,
          team_miniapps: true,
          recommended_entries: true,
        },
        starter_docs: [
          { slug: 'family-guide', title: '我们家重要信息索引', summary: '水电燃气卡号、宽带账号、常备药品与紧急联系人' },
          { slug: 'family-trip', title: '全家旅行计划模板', summary: '行程安排、证件清单与美食收藏' },
        ],
      },
    },
    {
      scene: 'company',
      label: '工作团队',
      tagline: '森果云标杆：内部小程序、文档、群聊与客户通道一站直达',
      status: 'ready',
      creatable: true,
      featured: true,
      template_manifest: {
        schema_version: 1,
        scene: 'company',
        display_name: '工作团队',
        subtitle: '清爽高效的团队应用与协作工作台',
        theme_token: 'company-blue',
        accent_hex: '#2563EB',
        surface_hex: '#EFF6FF',
        border_hex: '#BFDBFE',
        preinstalled_miniapps: [
          { slug: 'team-attendance', name: '考勤打卡', description: '团队日常考勤与排班查询', icon_key: 'clock', default_page: 'today' },
          { slug: 'team-intake', name: '团队需求中枢', description: '需求提报、分派与状态跟进', icon_key: 'inbox', default_page: 'board' },
          { slug: 'team-ai-board', name: 'AI 作战看板', description: '团队 AI 任务进度与协同概览', icon_key: 'chart', default_page: 'overview' },
        ],
        enabled_modules: {
          enterprise_codex: true,
          enterprise_ai_board: true,
          enterprise_intake: true,
          external_channel: true,
          team_world: true,
          team_docs: true,
          team_groups: true,
          team_hardware: true,
          team_miniapps: true,
          recommended_entries: true,
        },
        starter_docs: [
          { slug: 'company-handbook', title: '新人入职指南', summary: '常用工具入口、协作约定与值班联系人' },
          { slug: 'company-decisions', title: '团队决策记录', summary: '关键项目评审纪要与里程碑沉淀' },
        ],
      },
    },
    {
      scene: 'class',
      label: '一个班',
      tagline: '通知汇总与活动接龙报名（Phase 2 完整开放）',
      status: 'coming_soon',
      creatable: false,
      featured: false,
      template_manifest: {
        schema_version: 1,
        scene: 'class',
        display_name: '班级 / 家委会',
        subtitle: '通知不刷屏、活动接龙与高清相册（即将推出）',
        theme_token: 'class-emerald',
        accent_hex: '#059669',
        surface_hex: '#ECFDF5',
        border_hex: '#A7F3D0',
        preinstalled_miniapps: [
          { slug: 'class-signup', name: '活动接龙报名', description: '一键发通知与自动统计名单', icon_key: 'clipboard', default_page: 'events' },
        ],
        enabled_modules: {
          enterprise_codex: false,
          enterprise_ai_board: false,
          enterprise_intake: false,
          external_channel: false,
          team_world: false,
          team_docs: true,
          team_groups: true,
          team_hardware: false,
          team_miniapps: true,
          recommended_entries: true,
        },
      },
    },
    {
      scene: 'circle',
      label: '兴趣圈',
      tagline: '活动投票、AA 分账与共同作品主页（Phase 2 完整开放）',
      status: 'coming_soon',
      creatable: false,
      featured: false,
      template_manifest: {
        schema_version: 1,
        scene: 'circle',
        display_name: '兴趣圈 / 搭子',
        subtitle: '活动报名、AA 分账与共同作品主页（即将推出）',
        theme_token: 'circle-violet',
        accent_hex: '#7C3AED',
        surface_hex: '#F5F3FF',
        border_hex: '#DDD6FE',
        preinstalled_miniapps: [
          { slug: 'circle-aa', name: '活动 AA 账本', description: '露营/球局费用实时分摊', icon_key: 'users', default_page: 'split' },
        ],
        enabled_modules: {
          enterprise_codex: false,
          enterprise_ai_board: false,
          enterprise_intake: false,
          external_channel: false,
          team_world: true,
          team_docs: true,
          team_groups: true,
          team_hardware: false,
          team_miniapps: true,
          recommended_entries: true,
        },
      },
    },
  ],
  showcase_samples: [
    {
      sample_id: 'sample-family-v1',
      scene: 'family',
      team_name: '我们家（官方样板）',
      tagline: '只读体验：看看一个 4 口之家如何打理共同日常',
      system: true,
      is_system_showcase: true,
      read_only: true,
      member_preview: ['爸爸', '妈妈', '外婆', '乐乐'],
      recommended_entries: [
        { id: 'fam-menu', kind: 'miniapp', title: '周末点菜', subtitle: '本周六家庭聚餐投票中', icon_key: 'utensils' },
        { id: 'fam-ledger', kind: 'miniapp', title: '家庭账本', subtitle: '本月水电与采购一览', icon_key: 'wallet' },
        { id: 'fam-doc', kind: 'team_doc', title: '水电卡号与常备药', subtitle: '家庭重要资料索引', icon_key: 'file-text' },
        { id: 'fam-group', kind: 'team_group', title: '一家人群聊', subtitle: '只聊家事，资料不沉底', icon_key: 'message-circle' },
      ],
      miniapps: [
        { slug: 'family-menu', name: '周末点菜', description: '全家投票选菜与采购清单', icon_key: 'utensils', default_page: 'menu' },
        { slug: 'family-ledger', name: '家庭账本', description: '日常开支透明记录与月度汇总', icon_key: 'wallet', default_page: 'overview' },
        { slug: 'family-checklist', name: '家庭共享清单', description: '装修尺寸、出行打包、常备药品', icon_key: 'check-square', default_page: 'lists' },
      ],
      docs: [
        { slug: 'family-guide', title: '我们家重要信息索引', summary: '水电燃气卡号、宽带账号、常备药品与紧急联系人' },
        { slug: 'family-trip', title: '全家旅行计划模板', summary: '行程安排、证件清单与美食收藏' },
      ],
      highlights: [
        '暖色清爽界面，自动隐藏 Codex/客户通道等企业项',
        '支持把「周末点菜」「家庭账本」钉到桌面左栏',
        '仅家庭成员可见，与你的个人快记完全隔离',
      ],
      template_manifest: {
        schema_version: 1,
        scene: 'family',
        display_name: '一家人',
        subtitle: '温暖清爽的家庭共享空间，零企业管理负担',
        theme_token: 'family-warm',
        accent_hex: '#D97706',
        surface_hex: '#FFFBEB',
        border_hex: '#FDE68A',
        preinstalled_miniapps: [],
        enabled_modules: {
          enterprise_codex: false,
          enterprise_ai_board: false,
          enterprise_intake: false,
          external_channel: false,
          team_world: true,
          team_docs: true,
          team_groups: true,
          team_hardware: false,
          team_miniapps: true,
          recommended_entries: true,
        },
      },
    },
    {
      sample_id: 'sample-company-v1',
      scene: 'company',
      team_name: '森果云（官方样板）',
      tagline: '只读体验：团队小程序、文档、群聊与客户通道一体化',
      system: true,
      is_system_showcase: true,
      read_only: true,
      member_preview: ['负责人', '产品', '研发', '运营'],
      recommended_entries: [
        { id: 'co-att', kind: 'miniapp', title: '考勤打卡', subtitle: '今日签到与排班', icon_key: 'clock' },
        { id: 'co-intake', kind: 'miniapp', title: '团队需求中枢', subtitle: '3 条高优待跟进', icon_key: 'inbox' },
        { id: 'co-ai', kind: 'miniapp', title: 'AI 作战看板', subtitle: '自动化任务进度总览', icon_key: 'chart' },
        { id: 'co-doc', kind: 'team_doc', title: '新人入职指南', subtitle: '工具入口与协作规范', icon_key: 'file-text' },
      ],
      miniapps: [
        { slug: 'team-attendance', name: '考勤打卡', description: '团队日常考勤与排班查询', icon_key: 'clock', default_page: 'today' },
        { slug: 'team-intake', name: '团队需求中枢', description: '需求提报、分派与状态跟进', icon_key: 'inbox', default_page: 'board' },
        { slug: 'team-ai-board', name: 'AI 作战看板', description: '团队 AI 任务进度与协同概览', icon_key: 'chart', default_page: 'overview' },
      ],
      docs: [
        { slug: 'company-handbook', title: '新人入职指南', summary: '常用工具入口、协作约定与值班联系人' },
        { slug: 'company-decisions', title: '团队决策记录', summary: '关键项目评审纪要与里程碑沉淀' },
      ],
      highlights: [
        '管理员软推荐常用入口，不锁死个人左栏自由钉选',
        '团队小程序支持主区直开 + 36px 瘦顶栏独立多窗',
        '多团队场景下按团队硬隔离缓存与窗口，绝不串味',
      ],
      template_manifest: {
        schema_version: 1,
        scene: 'company',
        display_name: '工作团队',
        subtitle: '清爽高效的团队应用与协作工作台',
        theme_token: 'company-blue',
        accent_hex: '#2563EB',
        surface_hex: '#EFF6FF',
        border_hex: '#BFDBFE',
        preinstalled_miniapps: [],
        enabled_modules: {
          enterprise_codex: true,
          enterprise_ai_board: true,
          enterprise_intake: true,
          external_channel: true,
          team_world: true,
          team_docs: true,
          team_groups: true,
          team_hardware: true,
          team_miniapps: true,
          recommended_entries: true,
        },
      },
    },
  ],
}
