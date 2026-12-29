// PARITY_SPEC: docs/feature-parity/unified-market-desktop.md (跨端对齐必读：市集与团队内外部 Agent/Arko 快捷开发即我小程序与团队内部发布闭环)
import type { MiniAppCompliancePolicy } from '../miniapps/compliance-policy.js'

export type ExternalAgentMiniAppScenario =
  | { kind: 'market'; isGame: boolean }
  | { kind: 'team'; scene?: string | undefined }

export interface ExternalAgentMiniAppIdea {
  title: string
  painPoint: string
  prompt: string
}

export const EXTERNAL_AGENT_SKILL_INSTALL_CMD = 'npx -y @senguoyun/jotmo-miniapp skill install --target all'
export const EXTERNAL_AGENT_CLI_WHOAMI_CMD = 'npx -y @senguoyun/jotmo-miniapp whoami'
export const EXTERNAL_AGENT_CLI_LOGIN_CMD = 'npx -y @senguoyun/jotmo-miniapp login'

export const MARKET_APP_IDEAS: readonly ExternalAgentMiniAppIdea[] = [
  {
    title: '极简番茄钟与专注看板',
    painPoint: '碎片时间容易被打断，需要一个打开即用、记录今日专注时长的轻工具',
    prompt: '做一个「极简番茄钟与专注看板」即我小程序：支持自定义专注与休息时长、轻动效计时环，并自动统计今日与本周专注次数与趋势图表。',
  },
  {
    title: '习惯打卡与连胜热力图',
    painPoint: '日常习惯缺少可视化的连续反馈，希望一键打卡并回顾月度热力分布',
    prompt: '做一个「习惯打卡与连胜热力图」即我小程序：支持添加多项日常习惯，一键打卡并展示当前连胜天数、完成率与月度热力图。',
  },
  {
    title: '随手记账与月度预算表',
    painPoint: '需要离线私密、无需登录第三方服务器的轻量化收支与预算追踪器',
    prompt: '做一个「随手记账与月度预算表」即我小程序：支持快速录入收支分类与备注，自动汇总本月结余、预算进度与分类占比。',
  },
]

export const MARKET_GAME_IDEAS: readonly ExternalAgentMiniAppIdea[] = [
  {
    title: '双人联机四子棋对战',
    painPoint: '私聊或群里想快速来一局轻松益智对战，打开就能匹配好友开局',
    prompt: '做一个支持单人 AI 与私聊/群聊双人联机对战的四子棋小游戏（声明 miniapp_kind=game 与 room 联机能力），支持落子动画、胜负判定与再来一局。',
  },
  {
    title: '群聊你画我猜派对房间',
    painPoint: '群聊活跃气氛缺少即开即玩的轻量互动游戏，希望 3-6 人同局轮流画猜',
    prompt: '做一个支持 3-6 人同局联机的你画我猜小游戏（声明 miniapp_kind=game 与 room 能力），含内置词库、流畅画板、实时抢答与积分榜。',
  },
  {
    title: '极简合成 2048 挑战',
    painPoint: '碎片时间想玩一款零广告、手感顺滑且保存最高分的单人益智小游戏',
    prompt: '做一个手感丝滑的 2048 益智小游戏（声明 miniapp_kind=game，全屏沉浸体验），支持键盘与手势滑动、撤回一步与本机最高分记录。',
  },
]

export const TEAM_WORK_IDEAS: readonly ExternalAgentMiniAppIdea[] = [
  {
    title: '团队待办与分工认领板',
    painPoint: '群聊里派发的任务容易被刷走，团队成员需要共享进度、认领与勾选完成',
    prompt: '做一个「团队待办与分工认领板」即我团队小程序：使用团队共享集合存储任务，支持按状态筛选、认领负责人、截止日期提醒与完成统计。',
  },
  {
    title: '采购报销与费用台账',
    painPoint: '团队日常采购与报销单分散在聊天和表格里，汇总对账耗时易漏',
    prompt: '做一个「采购报销与费用台账」即我团队小程序：支持团队成员提交报销/采购明细、分类汇总、审批状态流转与按月统计。',
  },
  {
    title: '值班排班与交接记录',
    painPoint: '轮班、值日或客户跟进交接信息容易遗漏，成员点开即看当日值班与交接要点',
    prompt: '做一个「值班排班与交接记录」即我团队小程序：展示本周排班表、支持成员填写交接班备忘与一键接班确认。',
  },
]

export const TEAM_FAMILY_IDEAS: readonly ExternalAgentMiniAppIdea[] = [
  {
    title: '家庭采购与补货清单',
    painPoint: '家里缺什么日用品或生鲜总忘记买，家人随时添加、去超市勾选已买',
    prompt: '做一个「家庭采购与补货清单」家庭团队小程序：使用团队共享集合，支持家人按生鲜/日用/常备分类添加物品，买完一键勾选并记录购买人。',
  },
  {
    title: '家庭账本与共同开销',
    painPoint: '日常买菜、水电与出游开销分散在不同人手机里，汇总查看更清晰',
    prompt: '做一个「家庭账本与共同开销」家庭团队小程序：支持家人随手记账、分类统计与月度趋势对比，数据仅家人团队可见。',
  },
  {
    title: '家庭日程与重要纪念日',
    painPoint: '家人生日、体检、学校活动或缴费日期容易遗忘，一屏提醒全家同步',
    prompt: '做一个「家庭日程与重要纪念日」家庭团队小程序：支持记录家庭重要日程与倒数日，按时间线展示即将到来的提醒。',
  },
]

export function getExternalAgentMiniAppIdeas(scenario: ExternalAgentMiniAppScenario): readonly ExternalAgentMiniAppIdea[] {
  if (scenario.kind === 'market') {
    return scenario.isGame ? MARKET_GAME_IDEAS : MARKET_APP_IDEAS
  }
  return scenario.scene?.trim().toLowerCase() === 'family' ? TEAM_FAMILY_IDEAS : TEAM_WORK_IDEAS
}

export function resolveOpenApiMcpUrl(environment?: string): string {
  const env = (environment ?? '').trim().toLowerCase()
  if (env === 'test' || env === 'dev' || env === 'staging') {
    return 'https://jotmo-openapi.senguo.me/mcp'
  }
  return 'https://openapi.jotmo.cc/mcp'
}

export function isExternalAgentMiniAppGuideEnabled(
  policy: Pick<MiniAppCompliancePolicy, 'mode' | 'effectiveForUser' | 'marketMiniAppEntryEnabled' | 'gameEntryEnabled' | 'includeTeamMiniApps'>,
  scope: { kind: 'market'; isGame: boolean } | { kind: 'team' },
  featureEnabled = true,
): boolean {
  if (!featureEnabled) return false
  if (scope.kind === 'market') {
    if (!policy.marketMiniAppEntryEnabled) return false
    if (policy.effectiveForUser && policy.mode === 'market_off') return false
    if (scope.isGame) {
      if (!policy.gameEntryEnabled) return false
      if (policy.effectiveForUser && policy.mode !== 'normal') return false
    }
    return true
  }
  if (policy.effectiveForUser && policy.mode === 'market_off' && policy.includeTeamMiniApps) {
    return false
  }
  return true
}

/**
 * Builds a zero-PII prompt for external AI coding agents (Claude Code, Cursor, Codex, Antigravity, OpenClaw, etc.).
 * Security invariant: NEVER embeds `team_id`, `user_id`, `chat_session_uid`, session tokens, API keys, or raw business records.
 */
export function buildExternalAgentMiniAppPrompt(input: {
  requirement: string
  scenario: ExternalAgentMiniAppScenario
  mcpUrl?: string
}): string {
  const cleanReq = input.requirement.trim()
  const mcpUrl = (input.mcpUrl ?? 'https://openapi.jotmo.cc/mcp').trim()

  if (input.scenario.kind === 'team') {
    const isFamily = input.scenario.scene?.trim().toLowerCase() === 'family'
    const effectiveReq = cleanReq !== ''
      ? cleanReq
      : (isFamily
        ? '做一个家庭成员共享的采购补货与日常开销清单小程序，数据仅本家庭团队可见。'
        : '做一个团队内部共享的待办认领与日常台账小程序，团队成员打开即可协作更新，数据仅本团队可见。')
    return [
      '我想开发一个「即我（Jotmo）」团队内部小程序，供团队成员在即我「团队 → 团队小程序」中直接打开协作（仅本团队成员可见，不上架公开市集）。请按以下需求与即我开放平台规范完成编码、体检并推送到我的私有作品（或团队预览草稿）：',
      '',
      '## 1. 团队小程序需求描述',
      `- 使用场景：${isFamily ? '家庭团队共享工具（仅家人团队内部使用）' : '团队内部协作工具（仅本团队活跃成员使用）'}`,
      `- 功能需求：${effectiveReq}`,
      '',
      '## 2. 快速接入与 CLI / MCP 开发流程',
      `1. 先运行 \`npx -y @senguoyun/jotmo-miniapp skill print\` 阅读最新规范（推荐运行 \`${EXTERNAL_AGENT_SKILL_INSTALL_CMD}\` 安装本地 Agent Skill；或连接远程 MCP \`${mcpUrl}\` 并调用 \`get_miniapp_development_contract\`）。`,
      `2. 运行 \`${EXTERNAL_AGENT_CLI_WHOAMI_CMD}\` 检查登录态；未登录时执行 \`${EXTERNAL_AGENT_CLI_LOGIN_CMD}\` 完成最小权限 OAuth 授权。`,
      '3. 如需发现我的团队或团队已配对的局域网硬件能力，请通过已授权 MCP 工具 `list_my_teams` / `resolve_my_teams` / `list_team_hardware_devices` 动态查询，严禁在代码中硬编码个人隐私、token 或私网 IP。',
      '4. 本地编写离线纯前端产物（无外网 CDN、适配手机与桌面安全区及深浅色模式），并通过 `npx -y @senguoyun/jotmo-miniapp verify <distDir> --fix`（可选 `audit <distDir>`）检查。',
      '',
      '## 3. 团队能力最小权限与数据契约',
      '1. 团队共享结构化数据推荐使用 `storage:team`（`default_range: "selected_teams"` 最小授权）并声明 `team_storage.collections`：',
      '```json',
      '{',
      '  "permissions": [',
      '    { "scope": "storage:team", "required": true, "default_range": "selected_teams", "reason": "在授权团队成员间共享并同步业务数据" },',
      '    { "scope": "activity:write", "required": false, "default_range": "all", "reason": "记录非隐私核心操作复盘" }',
      '  ],',
      '  "team_storage": {',
      '    "collections": {',
      '      "items": {',
      '        "write_policy": "any_member",',
      '        "delete_policy": "creator_or_admin"',
      '      }',
      '    }',
      '  }',
      '}',
      '```',
      '- **按需最小授权**：除非需求明确涉及，请勿申请 `team_agent:*`、`team_intake:*`、`hardware:team` 或 `hardware:control`；`storage:team` 严禁与 `room:*` 或 `conversation:state` 混用。',
      '- **运行期容错**：通过 `window.mp.teamCollection.{query,upsert,delete,sync}` 读写团队集合；未授权团队或独立预览态下须正常渲染完整 UI 并提示授权，绝不白屏报错。',
      '',
      '## 4. 团队内部发布与协作迭代安全边界（重要）',
      '- **首次新建团队小程序**：先执行 `npx -y @senguoyun/jotmo-miniapp publish <distDir> --visibility private` 发布为我的私有小程序；完成后把名称和 `extension_id` 告诉我，我回到即我「团队 → 团队小程序 → 发布已有作品」（或在「市集 → 我的作品 → 小程序 → 发布」中选择「仅本团队内部可见」）确认发布，即刻对全团队成员开放且不上架公开市集。',
      '- **迭代已有团队内部小程序**：先用 `npx -y @senguoyun/jotmo-miniapp list --scope mine` 核对最新版本，再执行 `npx -y @senguoyun/jotmo-miniapp publish <distDir> --id mp-... --visibility team --channel draft` 推送团队预览草稿；我回到即我手机端小程序详情页预览并一键确认升级为团队正式版。',
    ].join('\n')
  }

  const { isGame } = input.scenario
  const kindTitle = isGame ? '即我小游戏' : '即我小程序'
  const effectiveReq = cleanReq !== ''
    ? cleanReq
    : (isGame
      ? '做一个手感流畅、支持全屏沉浸体验（可选单人或房间联机）的休闲益智小游戏。'
      : '做一个离线私密、打开即用的个人效率工具小程序，支持清晰的状态记录与深浅色主题。')
  const kindRule = isGame
    ? '- **小游戏契约**：`manifest.json` 声明 `"miniapp_kind": "game"`（默认沉浸全屏体验）；若需双人或群聊联机，按契约声明 `room:*` 权限与 `room` 配置块（`room:*` 严禁与 `conversation:state` / `storage:team` 混用）。'
    : '- **按需最小权限**：通用个人工具优先声明 `storage:private`（通过 `window.mp.storage` / `window.mp.collection` 持久化），仅在功能必需时声明 `record:read` / `ai:complete` 等额外权限。'

  return [
    `我想用外部 AI Agent 开发一个「${kindTitle}（\`arkme-miniapp\`）」。请按以下需求与即我开放平台最新规范，直接完成编码、静态体检与私有发布：`,
    '',
    '## 1. 作品需求描述',
    `- 目标类型：${kindTitle}（可在即我手机端与桌面端运行，测试后可选择保持私有、发布到团队内部或公开上架市集）`,
    `- 功能需求：${effectiveReq}`,
    '',
    '## 2. 快速接入与 CLI / MCP 发布闭环',
    `1. 先运行 \`npx -y @senguoyun/jotmo-miniapp skill print\` 获取最新开发契约（推荐运行 \`${EXTERNAL_AGENT_SKILL_INSTALL_CMD}\` 持久化为本地 Agent Skill；远程无终端环境可连接 MCP \`${mcpUrl}\` 并调用 \`get_miniapp_development_contract\`）。`,
    `2. 运行 \`${EXTERNAL_AGENT_CLI_WHOAMI_CMD}\` 检查登录态；未登录时运行 \`${EXTERNAL_AGENT_CLI_LOGIN_CMD}\` 完成最小权限 OAuth 授权（也可使用 \`npx -y @senguoyun/jotmo-miniapp init ./my-miniapp\` 初始化脚手架）。`,
    '3. 产物为纯前端静态目录（含 `manifest.json`、`index.html` 与相对路径资源），严禁外部 CDN 请求；兼容手机端与桌面端布局及深浅色主题；非 `strict_isolated` 小程序默认接入 `activity_semantic_v1`（`activity:write` + `activity_spec` + 真实业务节点 `window.mp?.activity?.emit?.(...)`，零 PII）。',
    kindRule,
    '4. 开发完成后执行 `npx -y @senguoyun/jotmo-miniapp verify <distDir> --fix`（可选 `audit <distDir>`）确认零阻断项，再执行：',
    '   - 首次新建：`npx -y @senguoyun/jotmo-miniapp publish <distDir> --visibility private`（或 MCP `publish_miniapp_inline`）；',
    '   - 迭代已有已公开作品：`npx -y @senguoyun/jotmo-miniapp publish <distDir> --id mp-... --channel draft`（推作者预览草稿，不影响线上公开版）。',
    '',
    '## 3. 安全发布边界与下一步',
    '- 外部通道仅支持发布本人私有版或作者预览草稿，不会自动公开上架市集。',
    '- 发布完成后请告诉我小程序名称与 `extension_id`。我回到即我「市集 → 我的作品 → 小程序」先独立预览体验，满意后在桌面端或手机端一键选择公开上架市集或发布到团队内部。',
  ].join('\n')
}

export function buildArkoMiniAppPrompt(input: {
  requirement: string
  scenario: ExternalAgentMiniAppScenario
}): string {
  const cleanReq = input.requirement.trim()
  if (input.scenario.kind === 'team') {
    const isFamily = input.scenario.scene?.trim().toLowerCase() === 'family'
    const spaceDesc = isFamily ? '家庭团队空间' : '团队空间'
    const effectiveReq = cleanReq !== '' ? cleanReq : '做一个团队共享待办与台账工具小程序'
    return [
      `请帮我用小程序工坊创建一个供${spaceDesc}成员共同使用的即我团队小程序：`,
      effectiveReq,
      '',
      '技术与权限要求：',
      '1. 团队共享数据优先声明 `storage:team`（`default_range`: `"selected_teams"` 最小授权）并使用 `window.mp.teamCollection.*` 读写，严禁与 `room:*` / `conversation:state` 混用；常规功能默认接入 `activity:write` + `activity_spec`。',
      '2. 首屏做好未授权/独立预览兜底，适配手机与桌面安全区及深浅色模式；先发布为私有版本，完成后我会在即我内一键发布到团队内部（仅本团队可见）。',
    ].join('\n')
  }
  if (input.scenario.isGame) {
    return `帮我创作一款好玩的即我小游戏（声明 miniapp_kind=game，按需声明 room 联机并接入 activity_semantic_v1）：${cleanReq || '轻松益智或好友对战小游戏'}`
  }
  return `帮我做一个实用的即我小程序（接入 activity_semantic_v1，离线隐私沙箱）：${cleanReq || '日常效率小工具'}`
}
