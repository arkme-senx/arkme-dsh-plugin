// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoot } from 'react-dom/client'
import { ARKME_SDK_PUBLIC_METHODS, ARKME_SDK_UNPUBLISHED_METHODS } from '../src/sdk/public-methods.js'
import { ArkmeSdkTeamsContacts } from '../src/sdk/domains/teams-contacts.js'
import { ArkmeClientError } from '../src/sdk/core.js'
import { teamMemberTools } from '../src/tools/business/contacts/team-members.js'
import type { ArkmeCoreToolPorts } from '../src/tools/ports/index.js'
import { TeamAppService } from '../src/services/team-app-service.js'
import { ArkmePluginError, type ServiceRuntime } from '../src/services/service.js'

const mocks = vi.hoisted(() => ({
  callArkme: vi.fn(),
}))
vi.mock('../src/client/api.js', async () => {
  const actual = await vi.importActual<typeof import('../src/sdk/core.js')>('../src/sdk/core.js')
  return {
    ArkmeClientError: actual.ArkmeClientError,
    callArkme: mocks.callArkme,
  }
})

import {
  clearPendingDoorOutcomesForTest,
  TeamHardwareAccessDialog,
} from '../src/client/redesign/contacts/TeamHardwareAccessDialog.js'
import { TeamInviteShareDialog } from '../src/client/redesign/contacts/TeamInviteShareDialog.js'

const tick = async () => {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await Promise.resolve()
      await new Promise(resolve => setTimeout(resolve, 0))
    })
  }
}

function createServiceFixture() {
  const teamCalls: Array<{ path: string; body: Record<string, unknown> }> = []
  const extCalls: Array<{ path: string; body: Record<string, unknown>; expectedUserId?: number }> = []
  let teamHandler: (path: string, body: Record<string, unknown>) => unknown = () => ({})
  let extHandler: (path: string, body: Record<string, unknown>) => unknown = () => ({})

  const runtime = {
    get config() { return { environment: 'prod' as const, routePath: '/arkme', teamBaseUrl: 'https://team.example.com' } },
    requireSession: vi.fn(async () => ({ userId: 11, refreshToken: 'rt-11', accessToken: 'at-11' })),
    accountScopedSession: vi.fn(async () => ({ userId: 11, refreshToken: 'rt-11', accessToken: 'at-11' })),
    stateStore: {
      uniqueCode: vi.fn(async () => '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'),
    },
    authenticatedTeamPost: vi.fn(async (path: string, body: Record<string, unknown>) => {
      teamCalls.push({ path, body })
      return await teamHandler(path, body)
    }),
    extensionPost: vi.fn(async (path: string, body: Record<string, unknown>, _signal?: AbortSignal, opts?: { expectedUserId?: number; lane?: string }) => {
      extCalls.push({ path, body, expectedUserId: opts?.expectedUserId })
      return await extHandler(path, body)
    }),
  } as unknown as ServiceRuntime
  const avatars = { publicAvatarPresentationsByArkmeIds: vi.fn(async () => new Map()) }
  const service = new TeamAppService(runtime, avatars)

  const makeTeamRef = async () => {
    teamHandler = (path) => {
      if (path.endsWith('/list-mine')) {
        return { teams: [{ team_id: 24, name: '森果云', jotmo_id: 'senguoyun', role: 1 }] }
      }
      return {}
    }
    const teams = await service.execute('team.app.teams', {}) as Array<{ teamRef: string }>
    return teams[0]!.teamRef
  }

  return {
    service,
    teamCalls,
    extCalls,
    makeTeamRef,
    setTeamHandler(fn: (path: string, body: Record<string, unknown>) => unknown) { teamHandler = fn },
    setExtHandler(fn: (path: string, body: Record<string, unknown>) => unknown) { extHandler = fn },
  }
}

describe('Team external invite & hardware access Host/SDK/Tools/UI contract', () => {
  beforeEach(() => {
    mocks.callArkme.mockReset()
    clearPendingDoorOutcomesForTest()
  })

  afterEach(() => {
    clearPendingDoorOutcomesForTest()
    vi.restoreAllMocks()
  })

  it('Host TeamAppService handles canonical invite + 404 fallback, validates bounds/doorNo/timeoutMs, strips E2EE keys, and maps door-policy device response', async () => {
    const fx = createServiceFixture()
    const teamRef = await fx.makeTeamRef()

    // 1. Canonical /api/v1/team/invites/get returns 404 -> falls back cleanly to /api/v1/team-agent/invites/get
    fx.setTeamHandler((path) => {
      if (path === '/api/v1/team/invites/get') {
        throw new ArkmePluginError('NOT_FOUND', 'not found', false, 404, { upstreamStatus: 404 })
      }
      if (path === '/api/v1/team-agent/invites/get') {
        return {
          invite: {
            invite_id: 'inv_1',
            code: 'abc123',
            status: 'active',
            effective_status: 'active',
            inviter_name: '黄铁森',
            max_uses: 1000,
            used_count: 76,
          },
        }
      }
      return {}
    })
    const inv = await fx.service.execute('team.app.invite.get', { teamRef }) as { invite: { shareUrl: string; code: string } }
    expect(inv.invite.code).toBe('abc123')
    expect(inv.invite.shareUrl).toBe('https://jiwo.cc/team/join?invite=abc123')

    // Reject malformed invite responses (missing invite key or missing code) instead of degrading to empty invite
    fx.setTeamHandler(() => ({}))
    await expect(fx.service.execute('team.app.invite.get', { teamRef })).rejects.toThrow(/响应格式异常/)
    fx.setTeamHandler(() => ({ invite: { invite_id: 'bad', code: '' } }))
    await expect(fx.service.execute('team.app.invite.get', { teamRef })).rejects.toThrow(/邀请码/)
    fx.setTeamHandler(() => ({ invite: null }))
    expect(await fx.service.execute('team.app.invite.get', { teamRef })).toEqual({ invite: null })
    await expect(fx.service.execute('team.app.invite.manage', { teamRef, action: 'create', expiresDays: 7, maxUses: 100 })).rejects.toThrow(/缺少有效链接/)

    // Reject expiresDays > 30 & maxUses > 1000
    await expect(fx.service.execute('team.app.invite.manage', { teamRef, action: 'update', expiresDays: 31 })).rejects.toThrow()
    await expect(fx.service.execute('team.app.invite.manage', { teamRef, action: 'update', expiresDays: 0 })).rejects.toThrow()
    await expect(fx.service.execute('team.app.invite.manage', { teamRef, action: 'update', maxUses: 1001 })).rejects.toThrow()

    // 2. Hardware self-status strips e2ee_public_key_pem and returns canonical webFaceEnrollUrl
    fx.setExtHandler((path) => {
      if (path === '/api/v1/hardware/self-enroll/status') {
        return {
          is_admin: true,
          devices: [{
            device_id: 'hw_d11s',
            name: '海康考勤机',
            location: '门口',
            online: true,
            binding_epoch: 1,
            capabilities_version: 'v2:e1:abc',
            supports_self_enroll: true,
            supports_self_delete: true,
            supports_door_open: true,
            door_open_requires_door_no: true,
            can_open_door: true,
            door_open_policy: 'admin_only',
            face_status: 'not_enrolled',
            e2ee_public_key_pem: '-----BEGIN PUBLIC KEY-----\nSECRET\n-----END PUBLIC KEY-----',
          }],
        }
      }
      if (path === '/api/v1/hardware/door/open') {
        return { job: { job_id: 'hwj_open_1', device_id: 'hw_d11s', action: 'door.open', status: 'queued' } }
      }
      if (path === '/api/v1/hardware/devices/door-policy/set') {
        return {
          device: {
            device_id: 'hw_d11s',
            door_open_policy: 'whitelist',
            door_open_allowed_user_ids: [11, 22],
            e2ee_public_key_pem: 'MUST_NOT_LEAK',
          },
        }
      }
      return {}
    })
    const st = await fx.service.execute('team.app.hardware.self-status', { teamRef }) as {
      isAdmin: boolean
      webFaceEnrollUrl: string
      devices: Array<Record<string, unknown>>
    }
    expect(st.isAdmin).toBe(true)
    expect(st.webFaceEnrollUrl).toBe('https://jiwo.cc/team/face-enroll?team_id=24')
    expect(st.devices[0]?.e2ee_public_key_pem).toBeUndefined()
    expect(st.devices[0]?.doorOpenRequiresDoorNo).toBe(true)

    // 3. Door open strictly rejects invalid doorNo / timeoutMs and omitted doorNo on multi-door controllers
    await expect(fx.service.execute('team.app.hardware.door-open', {
      teamRef, deviceId: 'hw_d11s', idempotencyKey: 'k0', expectedCapabilitiesVersion: 'v2:e1:abc',
    })).rejects.toThrow(/门号/)
    await expect(fx.service.execute('team.app.hardware.door-open', {
      teamRef, deviceId: 'hw_d11s', idempotencyKey: 'k0b', expectedCapabilitiesVersion: 'v2:e1:stale',
    })).rejects.toThrow(/版本已过期|无法确认/)
    await expect(fx.service.execute('team.app.hardware.door-open', {
      teamRef, deviceId: 'hw_d11s', idempotencyKey: 'k1', expectedCapabilitiesVersion: 'v2:e1:abc', doorNo: 0,
    })).rejects.toThrow()
    await expect(fx.service.execute('team.app.hardware.door-open', {
      teamRef, deviceId: 'hw_d11s', idempotencyKey: 'k2', expectedCapabilitiesVersion: 'v2:e1:abc', doorNo: 65,
    })).rejects.toThrow()
    await expect(fx.service.execute('team.app.hardware.door-open', {
      teamRef, deviceId: 'hw_d11s', idempotencyKey: 'k3', expectedCapabilitiesVersion: 'v2:e1:abc', doorNo: 1.5,
    })).rejects.toThrow()
    await expect(fx.service.execute('team.app.hardware.door-open', {
      teamRef, deviceId: 'hw_d11s', idempotencyKey: 'k4', expectedCapabilitiesVersion: 'v2:e1:abc', timeoutMs: 500,
    })).rejects.toThrow()
    expect(fx.extCalls.filter(c => c.path === '/api/v1/hardware/door/open')).toHaveLength(0)

    await fx.service.execute('team.app.hardware.door-open', {
      teamRef, deviceId: 'hw_d11s', idempotencyKey: 'k5', expectedCapabilitiesVersion: 'v2:e1:abc', doorNo: 3, timeoutMs: 25_000,
    })
    const openCall = fx.extCalls.find(c => c.path === '/api/v1/hardware/door/open')
    expect(openCall?.body).toMatchObject({ door_no: 3, timeout_ms: 25_000 })

    // 4. Door policy unwraps raw.device and strips sensitive keys
    const policyRes = await fx.service.execute('team.app.hardware.door-policy', {
      teamRef,
      deviceId: 'hw_d11s',
      expectedBindingEpoch: 1,
      expectedCapabilitiesVersion: 'v2:e1:abc',
      policy: 'whitelist',
      allowedUserIds: [11, 22],
    }) as Record<string, unknown>
    expect(policyRes).toEqual({
      deviceId: 'hw_d11s',
      doorOpenPolicy: 'whitelist',
      doorOpenAllowedUserIds: [11, 22],
    })
    expect(policyRes.e2ee_public_key_pem).toBeUndefined()
  })

  it('SDK enforces required expectedCapabilitiesVersion and dispatches cleanly through real TeamAppService Host', async () => {
    const newMethods = [
      'getTeamExternalInvite',
      'manageTeamExternalInvite',
      'getTeamHardwareAccessStatus',
      'openTeamHardwareDoor',
      'getTeamHardwareDoorJob',
      'setTeamHardwareDoorPolicy',
    ] as const
    for (const m of newMethods) {
      expect(ARKME_SDK_PUBLIC_METHODS).toContain(m)
      expect(ARKME_SDK_UNPUBLISHED_METHODS.has(m)).toBe(true)
    }

    const fx = createServiceFixture()
    const teamRef = await fx.makeTeamRef()
    fx.setExtHandler((path) => {
      if (path === '/api/v1/hardware/door/open') {
        return { job: { job_id: 'hwj_sdk', device_id: 'hw_1', action: 'door.open', status: 'queued' } }
      }
      if (path === '/api/v1/hardware/devices/door-policy/set') {
        return { device: { device_id: 'hw_1', door_open_policy: 'all_members' } }
      }
      return { is_admin: true, devices: [] }
    })

    class HostBackedSdk extends ArkmeSdkTeamsContacts {
      protected override async call<T>(operation: string, params?: Record<string, unknown>): Promise<T> {
        return await fx.service.execute(operation as never, params ?? {}) as T
      }
    }
    const sdk = new HostBackedSdk({} as never)

    await expect(sdk.openTeamHardwareDoor({
      teamRef, deviceId: 'hw_1', idempotencyKey: 'idem_1', expectedCapabilitiesVersion: '  ',
    })).rejects.toThrow(TypeError)
    await expect(sdk.openTeamHardwareDoor({
      teamRef, deviceId: 'hw_1', idempotencyKey: 'idem_1', expectedCapabilitiesVersion: 'v2:e1:abc', doorNo: 99,
    })).rejects.toThrow(RangeError)
    await expect(sdk.manageTeamExternalInvite({
      teamRef, action: 'update', expiresDays: 90,
    })).rejects.toThrow(RangeError)

    const doorRes = await sdk.openTeamHardwareDoor({
      teamRef, deviceId: 'hw_1', idempotencyKey: 'idem_1', expectedCapabilitiesVersion: 'v2:e1:abc', doorNo: 2, timeoutMs: 20_000,
    })
    expect(doorRes.job.jobId).toBe('hwj_sdk')

    const polRes = await sdk.setTeamHardwareDoorPolicy({
      teamRef, deviceId: 'hw_1', expectedBindingEpoch: 1, expectedCapabilitiesVersion: 'v2:e1:abc', policy: 'all_members',
    })
    expect(polRes).toEqual({ deviceId: 'hw_1', doorOpenPolicy: 'all_members' })

    const doorOpenMod = teamMemberTools.find(t => t.meta.toolName === 'arkme_team_hardware_door_open')!
    expect(doorOpenMod.meta.effect).toBe('write')
    expect(doorOpenMod.meta.grant).toBe('explicit-user-write')
    const mockOpen = vi.fn(async () => ({ job: { jobId: 'hwj_1', deviceId: 'hw_1', action: 'door.open', status: 'queued', errorCode: '', errorMessage: '', deadlineAt: 0, createdAt: 0, updatedAt: 0 } }))
    const tool = doorOpenMod.create({ openTeamHardwareDoor: mockOpen } as unknown as ArkmeCoreToolPorts)
    await tool.execute(
      { team_ref: 'team-ref-1', device_id: 'hw_1', expected_capabilities_version: 'v2:e1:abc', door_no: 2 },
      { callId: 'call-99', signal: new AbortController().signal } as never,
    )
    expect(mockOpen).toHaveBeenCalledWith(
      expect.objectContaining({ teamRef: 'team-ref-1', deviceId: 'hw_1', expectedCapabilitiesVersion: 'v2:e1:abc', doorNo: 2 }),
      expect.anything(),
    )
  })

  it('TeamInviteShareDialog handles load failures without empty state, avoids auto-create, preserves short expiry on rotate, and sends only modified fields on update', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    try {
      // Case 0: Initial load error shows retry button, NOT empty-state create button
      mocks.callArkme.mockRejectedValueOnce(new Error('network timeout'))
      await act(async () => {
        root.render(<TeamInviteShareDialog accountKey="prod:11" teamRef="team-ref-err" teamName="异常团队" onClose={() => {}} />)
      })
      await tick()
      expect(document.body.textContent).toContain('重新加载')
      expect(document.body.textContent).not.toContain('当前团队尚未生成外部邀请链接')
      expect(document.body.textContent).not.toContain('生成团队邀请链接')

      // Case 1: Empty invite does NOT auto-create on open
      mocks.callArkme.mockReset()
      mocks.callArkme.mockImplementation(async (op: string) => {
        if (op === 'team.app.invite.get') return { invite: null }
        return { invite: null }
      })
      await act(async () => {
        root.render(<TeamInviteShareDialog accountKey="prod:11" teamRef="team-ref-empty" teamName="空团队" onClose={() => {}} />)
      })
      await tick()
      expect(mocks.callArkme.mock.calls.some(c => c[0] === 'team.app.invite.manage')).toBe(false)
      expect(document.body.textContent).toContain('生成团队邀请链接')

      // Case 2: Existing invite with 3 days remaining & default maxUses=100:
      // - changing only maxUses -> 200 omits expiresDays
      // - rotating with "保持原有效期" displays remaining 3 days in confirm prompt and submits expiresDays=3 (NOT 30)
      mocks.callArkme.mockReset()
      const threeDaysRemaining = Date.now() + 2.6 * 86_400_000
      mocks.callArkme.mockImplementation(async (op: string) => {
        if (op === 'team.app.invite.get' || op === 'team.app.invite.manage') {
          return {
            invite: {
              inviteId: 'inv_1',
              code: 'xyz789',
              shareUrl: 'https://jiwo.cc/team/join?invite=xyz789',
              status: 'active',
              effectiveStatus: 'active',
              inviterName: '黄铁森',
              expiresAt: threeDaysRemaining,
              maxUses: 100,
              usedCount: 5,
              createdAt: 0,
              updatedAt: 0,
            },
          }
        }
        return {}
      })
      await act(async () => {
        root.render(<TeamInviteShareDialog accountKey="prod:11" teamRef="team-ref-24" teamName="森果云" onClose={() => {}} />)
      })
      await tick()
      const expirySelect = document.body.querySelector('select[aria-label="有效期"]') as HTMLSelectElement
      const maxUsesSelect = document.body.querySelector('select[aria-label="人数上限"]') as HTMLSelectElement
      expect(Array.from(expirySelect.options).map(o => o.value)).not.toContain('90')
      expect(expirySelect.value).toBe('0')
      expect(maxUsesSelect.value).toBe('100')

      await act(async () => {
        maxUsesSelect.value = '200'
        maxUsesSelect.dispatchEvent(new Event('change', { bubbles: true }))
      })
      await tick()
      const saveBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('保存配置'))!
      await act(async () => { saveBtn.click() })
      await tick()
      const updateCall = mocks.callArkme.mock.calls.find(c => c[0] === 'team.app.invite.manage' && (c[1] as Record<string, unknown>).action === 'update')
      expect(updateCall?.[1]).toEqual({
        expectedAccountKey: 'prod:11',
        teamRef: 'team-ref-24',
        action: 'update',
        maxUses: 200,
      })
      expect((updateCall?.[1] as Record<string, unknown>).expiresDays).toBeUndefined()

      // Click rotate: confirm text shows explicit remaining 3 days, NOT silent 30 days
      const rotateBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.trim() === '重置链接')!
      await act(async () => { rotateBtn.click() })
      await tick()
      expect(document.body.textContent).toContain('新链接有效期 3 天')
      const confirmRotateBtn = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.trim() === '确认重置')!
      await act(async () => { confirmRotateBtn.click() })
      await tick()
      const rotateCall = mocks.callArkme.mock.calls.find(c => c[0] === 'team.app.invite.manage' && (c[1] as Record<string, unknown>).action === 'rotate')
      expect((rotateCall?.[1] as Record<string, unknown>).expiresDays).toBe(3)
    } finally {
      await act(async () => { root.unmount() })
      container.remove()
    }
  })

  it('TeamHardwareAccessDialog persists in-flight & unknown-outcome locks across random-IV teamRef rotation and preserves policy writes on reload failure', async () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    try {
      const devicesFixture = [
        {
          deviceId: 'hw_a',
          name: '大门 A',
          location: '一楼',
          online: true,
          bindingEpoch: 1,
          capabilitiesVersion: 'v2:e1:a',
          supportsSelfEnroll: true,
          supportsSelfDelete: true,
          supportsDoorOpen: true,
          doorOpenRequiresDoorNo: false,
          canOpenDoor: true,
          doorOpenPolicy: 'admin_only',
          faceStatus: 'active',
          displayName: '黄铁森',
          enrolledAt: 1,
          lastErrorCode: '',
          lastErrorMessage: '',
        },
        {
          deviceId: 'hw_b',
          name: '侧门 B',
          location: '二楼',
          online: true,
          bindingEpoch: 1,
          capabilitiesVersion: 'v2:e1:b',
          supportsSelfEnroll: true,
          supportsSelfDelete: true,
          supportsDoorOpen: true,
          doorOpenRequiresDoorNo: false,
          canOpenDoor: true,
          doorOpenPolicy: 'admin_only',
          faceStatus: 'not_enrolled',
          displayName: '',
          enrolledAt: 0,
          lastErrorCode: '',
          lastErrorMessage: '',
        },
      ]

      let resolveDeviceA!: (val: unknown) => void
      mocks.callArkme.mockImplementation((op: string, params?: Record<string, unknown>) => {
        if (op === 'team.app.hardware.self-status') {
          return Promise.resolve({
            isAdmin: true,
            webFaceEnrollUrl: 'https://jiwo.cc/team/face-enroll?team_id=24',
            devices: devicesFixture,
          })
        }
        if (op === 'team.app.hardware.door-open' && params?.deviceId === 'hw_a') {
          return new Promise(resolve => { resolveDeviceA = resolve })
        }
        if (op === 'team.app.hardware.door-open' && params?.deviceId === 'hw_b') {
          return Promise.reject(new Error('Failed to fetch'))
        }
        return Promise.resolve({})
      })

      await act(async () => {
        root.render(<TeamHardwareAccessDialog accountKey="prod:11" teamKey="stable-team-24" teamRef="team-ref-iv-1" teamName="森果云" onClose={() => {}} />)
      })
      await tick()

      // Start device A (stays in-flight)
      const openButtons1 = Array.from(document.body.querySelectorAll('button')).filter(b => b.textContent?.includes('远程开门'))
      await act(async () => { openButtons1[0]!.click() })
      await tick()
      const confirmA = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('立即开门'))!
      await act(async () => { confirmA.click() })
      await tick()

      // Unmount and remount with a NEW encrypted teamRef (team-ref-iv-2) while A is STILL in-flight!
      await act(async () => { root.render(<div />) })
      await tick()
      await act(async () => {
        root.render(<TeamHardwareAccessDialog accountKey="prod:11" teamKey="stable-team-24" teamRef="team-ref-iv-2" teamName="森果云" onClose={() => {}} />)
      })
      await tick()
      // Device A MUST STILL show busy ("执行中…") across remount with rotated teamRef!
      const busyAfterRemount = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('执行中…'))
      expect(busyAfterRemount).toBeTruthy()
      expect(busyAfterRemount?.disabled).toBe(true)

      // Start device B -> fails with lost response and locks ONLY B while A stays busy
      const openBtnB = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('远程开门'))!
      await act(async () => { openBtnB.click() })
      await tick()
      const confirmB = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('立即开门'))!
      await act(async () => { confirmB.click() })
      await tick()

      const busyBtnA = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('执行中…'))
      expect(busyBtnA?.disabled).toBe(true)
      expect(document.body.textContent).toContain('我已核实现场状态')

      // Resolve device A as job_outcome_unknown
      await act(async () => {
        resolveDeviceA({
          job: { jobId: 'hwj_a1', deviceId: 'hw_a', action: 'door.open', status: 'failed', errorCode: 'job_outcome_unknown', errorMessage: '', deadlineAt: 0, createdAt: 0, updatedAt: 0 },
        })
      })
      await tick()
      expect(document.body.textContent).toContain('查询上次开门结果（不重发指令）')

      // Close and reopen with a THIRD encrypted teamRef (team-ref-iv-3): BOTH locks persist!
      await act(async () => { root.render(<div />) })
      await tick()
      await act(async () => {
        root.render(<TeamHardwareAccessDialog accountKey="prod:11" teamKey="stable-team-24" teamRef="team-ref-iv-3" teamName="森果云" onClose={() => {}} />)
      })
      await tick()
      expect(document.body.textContent).toContain('查询上次开门结果（不重发指令）')
      const openBtnsAfterReopen = Array.from(document.body.querySelectorAll('button')).filter(b => b.textContent?.includes('远程开门'))
      expect(openBtnsAfterReopen.every(b => b.disabled)).toBe(true)

      // Policy update succeeds, subsequent reload fails -> dropdown MUST show new policy + retry warning!
      let statusCalls = 0
      mocks.callArkme.mockImplementation((op: string) => {
        if (op === 'team.app.hardware.self-status') {
          statusCalls += 1
          if (statusCalls === 1) {
            return Promise.resolve({ isAdmin: true, webFaceEnrollUrl: '', devices: [devicesFixture[0]] })
          }
          return Promise.reject(new Error('reload network blip'))
        }
        if (op === 'team.app.hardware.door-policy') {
          return Promise.resolve({ deviceId: 'hw_a', doorOpenPolicy: 'all_members' })
        }
        if (op === 'team.app.hardware.door-open') {
          return Promise.reject(new ArkmeClientError({ code: 'device_offline', message: '设备离线', retryable: false }))
        }
        return Promise.resolve({})
      })
      await act(async () => {
        root.render(<TeamHardwareAccessDialog accountKey="prod:11" teamKey="stable-team-99" teamRef="team-ref-99" teamName="二号团队" onClose={() => {}} />)
      })
      await tick()
      const policySelect = document.body.querySelector('select[aria-label="开门权限"]') as HTMLSelectElement
      expect(policySelect.value).toBe('admin_only')
      await act(async () => {
        policySelect.value = 'all_members'
        policySelect.dispatchEvent(new Event('change', { bubbles: true }))
      })
      await tick()
      expect(policySelect.value).toBe('all_members')
      expect(document.body.textContent).toContain('重新刷新')

      // Definite rejection (team-reference-invalid) does NOT lock the device
      mocks.callArkme.mockImplementation((op: string) => {
        if (op === 'team.app.hardware.self-status') {
          return Promise.resolve({ isAdmin: true, webFaceEnrollUrl: '', devices: [devicesFixture[0]] })
        }
        if (op === 'team.app.hardware.door-open') {
          return Promise.reject(new ArkmeClientError({ code: 'team-reference-invalid', message: '无效引用', retryable: false }))
        }
        return Promise.resolve({})
      })
      const btn99 = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('远程开门'))!
      await act(async () => { btn99.click() })
      await tick()
      const conf99 = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('立即开门'))!
      await act(async () => { conf99.click() })
      await tick()
      const btn99After = Array.from(document.body.querySelectorAll('button')).find(b => b.textContent?.includes('远程开门'))!
      expect(btn99After.disabled).toBe(false)

      // Initial load failure renders retry button, NOT empty-devices message
      mocks.callArkme.mockRejectedValueOnce(new Error('status fetch failed'))
      await act(async () => {
        root.render(<TeamHardwareAccessDialog accountKey="prod:11" teamKey="stable-team-err" teamRef="team-ref-err" teamName="失败团队" onClose={() => {}} />)
      })
      await tick()
      expect(document.body.textContent).toContain('重新加载')
      expect(document.body.textContent).not.toContain('当前团队暂未绑定支持自助录脸或远程开门的门禁设备')

      // Policy write survives unmount/remount and updates remounted dropdown even after stale reload
      let resolvePolicyWrite!: (v: unknown) => void
      mocks.callArkme.mockImplementation((op: string) => {
        if (op === 'team.app.hardware.self-status') {
          return Promise.resolve({ isAdmin: true, webFaceEnrollUrl: '', devices: [devicesFixture[0]] })
        }
        if (op === 'team.app.hardware.door-policy') {
          return new Promise(resolve => { resolvePolicyWrite = resolve })
        }
        return Promise.resolve({})
      })
      await act(async () => {
        root.render(<TeamHardwareAccessDialog accountKey="prod:11" teamKey="stable-team-pol" teamRef="team-ref-pol-1" teamName="策略团队" onClose={() => {}} />)
      })
      await tick()
      const polSel1 = document.body.querySelector('select[aria-label="开门权限"]') as HTMLSelectElement
      await act(async () => {
        polSel1.value = 'all_members'
        polSel1.dispatchEvent(new Event('change', { bubbles: true }))
      })
      await tick()
      // Unmount mid-write and remount (loads stale admin_only from server)
      await act(async () => { root.render(<div />) })
      await tick()
      await act(async () => {
        root.render(<TeamHardwareAccessDialog accountKey="prod:11" teamKey="stable-team-pol" teamRef="team-ref-pol-2" teamName="策略团队" onClose={() => {}} />)
      })
      await tick()
      const polSel2 = document.body.querySelector('select[aria-label="开门权限"]') as HTMLSelectElement
      expect(polSel2.value).toBe('admin_only')
      // In-flight write now completes -> remounted instance immediately updates to all_members!
      await act(async () => {
        resolvePolicyWrite({ deviceId: 'hw_a', doorOpenPolicy: 'all_members' })
      })
      await tick()
      expect((document.body.querySelector('select[aria-label="开门权限"]') as HTMLSelectElement).value).toBe('all_members')
    } finally {
      await act(async () => { root.unmount() })
      container.remove()
    }
  })
})
