import { afterEach, describe, expect, it } from 'vitest'
import type { ArkmeSessionStore } from '../../src/keychain-store.js'
import { GroupAiPolishService } from '../../src/services/group-ai-polish-service.js'
import { ProfileService } from '../../src/services/profile-service.js'
import { ServiceRuntime, type ArkmeServiceConfig, type StateStore } from '../../src/services/service.js'
import { SourceService } from '../../src/services/source-service.js'

const config: ArkmeServiceConfig = {
  environment: 'test', authBaseUrl: 'https://auth.test', subjectBaseUrl: 'https://subject.test',
  recordBaseUrl: 'https://record.test', chatBaseUrl: 'https://chat.test', botBaseUrl: 'https://bot.test',
  imBaseUrl: 'https://im.test', webrtcBaseUrl: 'https://webrtc.test', worldBaseUrl: 'https://world.test',
  relationBaseUrl: 'https://relation.test', intelligentBaseUrl: 'https://intelligent.test',
  routePath: '/arkme-self/api', audioBaseUrl: 'https://audio.test', requestTimeoutMs: 5_000,
  maxTextLength: 20_000, geetestCaptchaId: 'captcha-test-id-1234567890', interwovenMomentsEnabled: true,
}

describe('GroupAiPolishService', () => {
  const cleanups: Array<() => void> = []
  afterEach(() => { cleanups.splice(0).forEach(cleanup => cleanup()) })

  async function fixture(delegated = false) {
    const frame = { accessRef: 'current-team-frame', teamId: '7', membershipKind: 'member' as const, membershipRevision: 2, groupMembershipUid: 'admission', groupMembershipRevision: 1, visibleFromSeq: 1 }
    const state = {
      canManage: true, enabled: false, activeRuleUid: '', viewerRole: 3,
      rules: [{
        rule_uid: 'saved-1', name: '友好', rule_text: '保留事实，表达友好。', rule_version: 1,
        extra: undefined as Record<string, unknown> | undefined,
      }],
      failEnable: false, ignoreEnable: false, failReadback: false, updated: false,
      settingsCode: 200, revoked: false, revokeAfterSettings: false,
    }
    const requests: Array<{ path: string; body: Record<string, unknown> }> = []
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const runtime = new ServiceRuntime(config, sessions, {
      async uniqueCode() { return 'device-secret' },
    } as StateStore, async (input, init) => {
      const path = new URL(String(input)).pathname
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      requests.push({ path, body })
      const json = (data: unknown) => new Response(JSON.stringify({ code: 200, data }))
      if (path.endsWith('/team-group/access')) return state.revoked
        ? new Response(JSON.stringify({ code: 1004, message: '无操作权限' }))
        : json({ state: 'ready', access_kind: 'team_delegation', membership_policy: 'independent', representation: { team_id: frame.teamId, membership_kind: frame.membershipKind, membership_revision: frame.membershipRevision, group_membership_uid: frame.groupMembershipUid, group_membership_revision: frame.groupMembershipRevision } })
      if (path.endsWith('/settings/query')) {
        if (state.revokeAfterSettings) state.revoked = true
        if (state.settingsCode !== 200) return new Response(JSON.stringify({ code: state.settingsCode, message: '读取失败' }))
        if (state.updated && state.failReadback) throw new Error('offline')
        return json({ can_manage: state.canManage, viewer_role: state.viewerRole,
          config: { enabled: state.enabled, active_rule_uid: state.activeRuleUid }, rules: state.rules })
      }
      if (path.endsWith('/rules/generate')) return json({ candidate: {
        name: '简洁', rule_text: '保留事实，表达简洁。',
      } })
      if (path.endsWith('/rules/upsert')) {
        const rule = { rule_uid: String(body.rule_uid || 'generated-1'), name: String(body.name),
          rule_text: String(body.rule_text), rule_version: 1,
          extra: body.extra as Record<string, unknown> | undefined }
        const existingIndex = state.rules.findIndex(item => item.rule_uid === rule.rule_uid)
        if (existingIndex < 0) state.rules.push(rule)
        else state.rules[existingIndex] = rule
        return json({ rule })
      }
      if (path.endsWith('/settings/update')) {
        if (state.failEnable) throw new Error('offline')
        state.updated = true
        if (!state.ignoreEnable) {
          state.enabled = body.enabled === true
          state.activeRuleUid = String(body.active_rule_uid)
        }
        return json({ config: { enabled: body.enabled, active_rule_uid: body.active_rule_uid } })
      }
      throw new Error(`unexpected request ${path}`)
    })
    const source = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } }, recordItem() { return undefined },
    })
    const ref = await source.sealSourceRef(42, 'group_chat', 'group-1', '产品群', delegated ? { groupDelegation: frame } : {})
    const service = new GroupAiPolishService(runtime, source, {
      async sendChatSourceTextRaw() { throw new Error('must not send') },
    })
    cleanups.push(() => { service.dispose(); runtime.dispose() })
    return { service, state, requests, ref }
  }

  it('reports unavailable personal AI settings for a valid team-only viewer without returning fabricated configuration', async () => {
    const { service, state, ref, requests } = await fixture(true)
    state.settingsCode = 2001
    await expect(service.inspectGroupAiPolish(ref)).rejects.toMatchObject({ code: 'group-ai-polish-membership-required', retryable: false })
    expect(requests[0]?.path).toBe('/api/v1/chats/team-group/access')
  })

  it('retains the actual configuration and permissions for a team viewer who is also a human group member', async () => {
    const { service, state, ref, requests } = await fixture(true)
    state.enabled = true; state.activeRuleUid = 'saved-1'
    await expect(service.inspectGroupAiPolish(ref)).resolves.toMatchObject({ enabled: true, canManage: true, viewerRole: 3, activeRuleName: '友好' })
    expect(requests.filter(request => request.path.endsWith('/team-group/access'))).toHaveLength(2)
  })

  it.each([false, true])('does not mask a revoked team source as unavailable, including revocation during the read (%s)', async duringRead => {
    const { service, state, ref } = await fixture(true)
    state.revoked = !duringRead; state.revokeAfterSettings = duringRead
    await expect(service.inspectGroupAiPolish(ref)).rejects.toMatchObject({ code: 'arkme-code-1004' })
  })

  it('preserves personal-source and other upstream errors', async () => {
    const personal = await fixture(); personal.state.settingsCode = 2001
    await expect(personal.service.inspectGroupAiPolish(personal.ref)).rejects.toMatchObject({ code: 'arkme-code-2001' })
    const delegated = await fixture(true); delegated.state.settingsCode = 1002
    await expect(delegated.service.inspectGroupAiPolish(delegated.ref)).rejects.toMatchObject({ code: 'arkme-code-1002' })
  })

  it('does not classify a missing group or concurrent admission revocation as missing human membership', async () => {
    const { service, state, ref } = await fixture(true)
    state.settingsCode = 2001; state.revokeAfterSettings = true
    await expect(service.inspectGroupAiPolish(ref)).rejects.toMatchObject({ code: 'arkme-code-1004' })
  })

  it('lets an ordinary member enable the sole saved rule without generating or saving it', async () => {
    const { service, requests, ref } = await fixture()
    const preview = await service.prepareEnableGroupAiPolishForSource(ref)
    expect(preview).toMatchObject({ groupName: '产品群', ruleName: '友好', ruleText: '保留事实，表达友好。' })
    expect(requests.every(request => request.path.endsWith('/settings/query'))).toBe(true)
    await expect(service.confirmEnableGroupAiPolish(preview.confirmationRef)).resolves.toMatchObject({ enabled: true })
    expect(requests.filter(request => request.path.includes('/rules/'))).toHaveLength(0)
    expect(requests.at(-1)?.path).toContain('/settings/query')
    expect(requests.filter(request => request.path.endsWith('/settings/query'))).toHaveLength(3)
  })

  it('requires an explicit rule selection when there is no active rule and several saved rules', async () => {
    const { service, state, ref } = await fixture()
    state.rules.push({ rule_uid: 'saved-2', name: '简洁', rule_text: '简洁。', rule_version: 1, extra: undefined })
    await expect(service.prepareEnableGroupAiPolishForSource(ref)).rejects.toMatchObject({ code: 'group-ai-polish-rule-ambiguous' })
    await expect(service.prepareEnableGroupAiPolishForSource(ref, '简洁')).resolves.toMatchObject({ ruleName: '简洁' })
  })

  it('lets the desktop and SDK select an exact saved rule by opaque rule reference', async () => {
    const { service, state, ref } = await fixture()
    state.rules.push({ rule_uid: 'saved-2', name: '友好', rule_text: '表达友好，但更简洁。', rule_version: 1, extra: undefined })

    await expect(service.prepareEnableGroupAiPolishRuleForSource(ref, 'saved-2')).resolves.toMatchObject({
      groupName: '产品群', ruleName: '友好', ruleText: '表达友好，但更简洁。',
    })
    await expect(service.prepareEnableGroupAiPolishRuleForSource(ref, 'missing'))
      .rejects.toMatchObject({ code: 'group-ai-polish-rule-not-found' })
  })

  it('persists the desktop rule conversation in the mobile-compatible rule extra', async () => {
    const { service, requests, ref } = await fixture()
    const preview = await service.generateGroupAiPolishRuleForSource(ref, '更简洁', {
      threadMessages: [
        { id: 'r0', role: 'ai', text: '告诉我这群快记的润色要求，我会整理成规则。' },
        { id: 'r1', role: 'user', text: '更简洁' },
      ],
    })
    expect(preview.threadMessages).toMatchObject([
      { id: 'r0', role: 'ai' }, { id: 'r1', role: 'user' }, { role: 'ai', isRule: true },
    ])
    await service.confirmEnableGroupAiPolish(preview.confirmationRef)
    const upsert = requests.find(request => request.path.endsWith('/rules/upsert'))
    expect(upsert?.body.extra).toMatchObject({
      rule_thread_messages: [
        { id: 'r0', role: 'ai' }, { id: 'r1', role: 'user' }, { role: 'ai', is_rule: true },
      ],
    })
  })

  it('updates the selected existing rule and rejects a concurrent member edit before overwrite', async () => {
    const first = await fixture()
    const preview = await first.service.generateGroupAiPolishRuleForSource(first.ref, '更简洁', { targetRuleRef: 'saved-1' })
    const result = await first.service.confirmEnableGroupAiPolish(preview.confirmationRef)
    expect(result.changed).toBe(true)
    expect(first.requests.find(request => request.path.endsWith('/rules/upsert'))?.body.rule_uid).toBe('saved-1')

    const concurrent = await fixture()
    const stalePreview = await concurrent.service.generateGroupAiPolishRuleForSource(
      concurrent.ref, '更简洁', { targetRuleRef: 'saved-1' },
    )
    concurrent.state.rules[0]!.rule_version = 2
    await expect(concurrent.service.confirmEnableGroupAiPolish(stalePreview.confirmationRef))
      .rejects.toMatchObject({ code: 'group-ai-polish-preview-stale' })
    expect(concurrent.requests.some(request => request.path.endsWith('/rules/upsert'))).toBe(false)
  })

  it('uses the active saved rule and refuses duplicate names or missing rules', async () => {
    const { service, state, ref } = await fixture()
    state.rules.push({ ...state.rules[0]!, rule_uid: 'saved-2' })
    state.activeRuleUid = 'saved-2'
    await expect(service.prepareEnableGroupAiPolishForSource(ref)).resolves.toMatchObject({ ruleName: '友好' })
    await expect(service.prepareEnableGroupAiPolishForSource(ref, '友好')).rejects.toMatchObject({ code: 'group-ai-polish-rule-ambiguous' })
    await expect(service.prepareEnableGroupAiPolishForSource(ref, '不存在')).rejects.toMatchObject({ code: 'group-ai-polish-rule-not-found' })
  })

  it('rechecks fresh permission and never uses owner role to override denial', async () => {
    const { service, state, requests, ref } = await fixture()
    const preview = await service.prepareEnableGroupAiPolishForSource(ref)
    state.canManage = false
    state.viewerRole = 1
    await expect(service.confirmEnableGroupAiPolish(preview.confirmationRef)).rejects.toMatchObject({
      code: 'group-ai-polish-forbidden', message: expect.stringContaining('服务端未授予'),
    })
    expect(requests.some(request => request.path.endsWith('/settings/update'))).toBe(false)
  })

  it('rejects a saved rule changed after its preview without overwriting it', async () => {
    const { service, state, requests, ref } = await fixture()
    const preview = await service.prepareEnableGroupAiPolishForSource(ref)
    state.rules[0]!.rule_text = '其他成员的新规则'
    await expect(service.confirmEnableGroupAiPolish(preview.confirmationRef)).rejects.toMatchObject({ code: 'group-ai-polish-preview-stale' })
    expect(requests.some(request => request.path.endsWith('/settings/update'))).toBe(false)
  })

  it('does not report success when a write response is positive but fresh state disagrees', async () => {
    const { service, state, ref } = await fixture()
    const preview = await service.prepareEnableGroupAiPolishForSource(ref)
    state.ignoreEnable = true
    await expect(service.confirmEnableGroupAiPolish(preview.confirmationRef)).rejects.toMatchObject({ code: 'group-ai-polish-enable-unverified' })
  })

  it('reuses a successfully saved rule when enabling fails and the user retries', async () => {
    const { service, state, requests, ref } = await fixture()
    const preview = await service.generateGroupAiPolishRuleForSource(ref, '简洁')
    state.failEnable = true
    await expect(service.confirmEnableGroupAiPolish(preview.confirmationRef)).rejects.toMatchObject({
      code: 'group-ai-polish-enable-unverified', message: expect.stringContaining('规则已保存'),
    })
    state.failEnable = false
    await expect(service.confirmEnableGroupAiPolish(preview.confirmationRef)).resolves.toMatchObject({ enabled: true })
    expect(requests.filter(request => request.path.endsWith('/rules/upsert'))).toHaveLength(1)
  })

  it('reports verification failure without undoing an already accepted write', async () => {
    const { service, state, requests, ref } = await fixture()
    const preview = await service.prepareEnableGroupAiPolishForSource(ref)
    state.failReadback = true
    await expect(service.confirmEnableGroupAiPolish(preview.confirmationRef)).rejects.toMatchObject({ code: 'group-ai-polish-enable-unverified' })
    expect(state.enabled).toBe(true)
    expect(requests.filter(request => request.path.endsWith('/settings/update'))).toHaveLength(1)
  })

  it('rejects a non-group source before reading polish configuration', async () => {
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const runtime = new ServiceRuntime(config, sessions, { async uniqueCode() { return 'device-secret' } } as StateStore)
    const profile = new ProfileService(runtime)
    const source = new SourceService(runtime, profile, {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } }, recordItem() { return undefined },
    })
    const sourceRef = await source.sealSourceRef(42, 'private_chat', 'chat-1', '同事')
    const service = new GroupAiPolishService(runtime, source, {
      async sendChatSourceTextRaw() { throw new Error('must not send') },
    })

    await expect(service.inspectGroupAiPolish(sourceRef))
      .rejects.toMatchObject({ code: 'group-ai-polish-source-invalid' })
  })

  it('V2 send-first never calls blocking /text/polish and supports owner models, owner options, delete, preview, disabled re-enable and disabled notice', async () => {
    const rawSends: Array<{
      sourceRef: string
      chatSessionUid: string
      text: string
      recordUid: string
      relationUid: string
      userId: number
    }> = []
    const requests: Array<{ path: string; body: Record<string, unknown> }> = []
    const mockState = { enabled: true, activeRuleUid: 'r-1', canManage: true, canManageModel: true }
    const sessions: ArkmeSessionStore = {
      async read() { return { userId: 42, accessToken: 'access', refreshToken: 'refresh' } },
      async write() {}, async delete() {},
    }
    const runtime = new ServiceRuntime(config, sessions, {
      async uniqueCode() { return 'device-secret' },
    } as StateStore, async (input, init) => {
      const path = new URL(String(input)).pathname
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      requests.push({ path, body })
      const json = (data: unknown) => new Response(JSON.stringify({ code: 200, data }))
      if (path.endsWith('/settings/query')) {
        return json({
          can_manage: mockState.canManage,
          can_manage_model: mockState.canManageModel,
          viewer_role: mockState.canManageModel ? 1 : 3,
          config: {
            enabled: mockState.enabled,
            active_rule_uid: mockState.activeRuleUid,
            allow_member_manage: true,
            model_route: 'managed-ai/deepseek-v4-flash',
            model_display_name_snapshot: 'DeepSeek V4.1 Flash',
            default_model_route: 'managed-ai/deepseek-v4-flash',
            extra: { owner_billing_alert: { reason: 'insufficient_points', message: '积分不足', occurred_at: 1700000001000 } },
          },
          rules: [
            { rule_uid: 'r-1', name: '古风', rule_text: '文言润色', rule_version: 1 },
            { rule_uid: 'r-2', name: '旧风格', rule_text: '测试旧规则', rule_version: 1 },
          ],
        })
      }
      if (path.endsWith('/models/query')) {
        return json({
          default_route_key: 'managed-ai/deepseek-v4-flash',
          items: [{ route_key: 'managed-ai/deepseek-v4-flash', display_name: 'DeepSeek V4.1 Flash', provider: 'official', is_official: true, is_default: true }],
        })
      }
      if (path.endsWith('/settings/update')) {
        mockState.enabled = body.enabled === true
        if (typeof body.active_rule_uid === 'string') mockState.activeRuleUid = body.active_rule_uid
        return json({ config: { enabled: mockState.enabled, active_rule_uid: mockState.activeRuleUid, allow_member_manage: body.allow_member_manage ?? false } })
      }
      if (path.endsWith('/rules/upsert')) {
        return json({ rule: { rule_uid: body.rule_uid ?? 'r-2', name: body.name ?? '旧', rule_text: body.rule_text ?? '旧', status: body.status ?? 1 } })
      }
      if (path.endsWith('/text/preview')) {
        return json({ action: 1, polished_text: '明日申时议事。', model_version: 'deepseek-v4-flash', prompt_version: 'v13' })
      }
      if (path.endsWith('/notices/query')) {
        return json({ notices: [{ notice_uid: 'n-3', chat_session_uid: 'group-1', notice_kind: 3, status: 1, created_at: 1700000005000, actor_display_name_snapshot: '', extra: { actor_display_name: '群主A' } }] })
      }
      throw new Error(`unexpected request ${path}`)
    })
    const source = new SourceService(runtime, new ProfileService(runtime), {
      async summary() { return { recordCount: 0, wordsCount: 0, totalSec: 0 } }, recordItem() { return undefined },
    })
    const ref = await source.sealSourceRef(42, 'group_chat', 'group-1', '测试群')
    const service = new GroupAiPolishService(runtime, source, {
      async sendChatSourceTextRaw(srcRef, chatUid, text, recordUid, relationUid, sess) {
        rawSends.push({ sourceRef: srcRef, chatSessionUid: chatUid, text, recordUid, relationUid, userId: sess.userId })
        return { message: { id: 'm-1', text, kind: 'text', createdAt: '1700000000000' } } as never
      },
    })
    cleanups.push(() => { service.dispose(); runtime.dispose() })

    const creds = { userId: 42, accessToken: 'access', refreshToken: 'refresh' }
    await service.sendGroupSourceTextWithAiPolish(ref, 'group-1', '明天下午3点开会', 'rec-1', 'rel-1', creds)
    expect(rawSends).toEqual([{ sourceRef: ref, chatSessionUid: 'group-1', text: '明天下午3点开会', recordUid: 'rec-1', relationUid: 'rel-1', userId: 42 }])
    expect(requests.some(r => r.path.endsWith('/text/polish'))).toBe(false)

    const models = await service.listGroupAiPolishModels(ref)
    expect(models.defaultRouteKey).toBe('managed-ai/deepseek-v4-flash')
    expect(models.items[0]?.routeKey).toBe('managed-ai/deepseek-v4-flash')

    const preview = await service.previewGroupAiPolishText(ref, { sampleText: '明天下午3点开会', ruleText: '古风' })
    expect(preview.polishedText).toBe('明日申时议事。')

    await service.updateGroupAiPolishOwnerOptions(ref, { allowMemberManage: false, modelRoute: 'managed-ai/deepseek-v4-flash' })
    expect(requests.some(r => r.path.endsWith('/settings/update') && r.body.allow_member_manage === false)).toBe(true)

    await expect(service.deleteGroupAiPolishRule(ref, 'r-1')).rejects.toMatchObject({ code: 'group-ai-polish-rule-active' })
    await service.deleteGroupAiPolishRule(ref, 'r-2')
    expect(requests.some(r => r.path.endsWith('/rules/upsert') && r.body.status === 2)).toBe(true)

    // Disable preserves active_rule_uid but snapshot marks rule isActive=false so UI can re-enable it.
    const disablePrep = await service.prepareDisableGroupAiPolishForSource(ref)
    await service.confirmDisableGroupAiPolish(disablePrep.confirmationRef)
    expect(mockState.enabled).toBe(false)
    expect(mockState.activeRuleUid).toBe('r-1')
    const afterDisable = await service.inspectGroupAiPolish(ref)
    expect(afterDisable.enabled).toBe(false)
    expect(afterDisable.rules.find(r => r.ruleRef === 'r-1')?.isActive).toBe(false)

    // Empty actor_display_name_snapshot falls back to extra.actor_display_name.
    const notices = await service.queryGroupAiPolishNotices('group-1', creds)
    expect(notices[0]?.message).toBe('群主A关闭了 AI 润色')

    // Non-manager cannot preview or delete; non-owner cannot update owner options.
    mockState.canManage = false
    mockState.canManageModel = false
    await expect(service.previewGroupAiPolishText(ref, { sampleText: '测试', ruleText: '古风' })).rejects.toMatchObject({ code: 'group-ai-polish-forbidden' })
    await expect(service.updateGroupAiPolishOwnerOptions(ref, { allowMemberManage: true })).rejects.toMatchObject({ code: 'group-ai-polish-owner-only' })
  })
})
