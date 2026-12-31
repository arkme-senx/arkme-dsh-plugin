import {defineTool} from '@deepseek-ai/dsh-tools'
import {defineArkmeCoreToolModule} from '../../contract/module.js'
import {withArkmeConfirmationContext} from '../../shared/conversational-confirmation.js'
import {stableUidForToolCall} from '../../shared/stable-id.js'
import {taggedJSON, TEXT_OUTPUT} from '../../shared/output.js'

function cleanLabel(value: string, maxLength: number): string {
  const cleaned = value.trim().replace(/[\u0000-\u001F\u007F]/g, ' ')
  return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength)}…` : cleaned
}

function validateInviteBounds(expiresDays: unknown, maxUses: unknown): { expiresDays?: number; maxUses?: number } {
  const out: { expiresDays?: number; maxUses?: number } = {}
  if (expiresDays !== undefined) {
    if (typeof expiresDays !== 'number' || !Number.isSafeInteger(expiresDays) || expiresDays < 1 || expiresDays > 30) {
      throw new RangeError('邀请链接有效期（expires_days）必须为 1 至 30 之间的整数天')
    }
    out.expiresDays = expiresDays
  }
  if (maxUses !== undefined) {
    if (typeof maxUses !== 'number' || !Number.isSafeInteger(maxUses) || maxUses < 1 || maxUses > 1000) {
      throw new RangeError('邀请链接人数上限（max_uses）必须为 1 至 1000 之间的整数')
    }
    out.maxUses = maxUses
  }
  return out
}

function validateDoorNo(doorNo: unknown): number | undefined {
  if (doorNo === undefined) return undefined
  if (typeof doorNo !== 'number' || !Number.isSafeInteger(doorNo) || doorNo < 1 || doorNo > 64) {
    throw new RangeError('目标门号（door_no）必须为 1 至 64 之间的整数')
  }
  return doorNo
}

function validateAllowedUserIds(allowedUserIds: unknown): number[] | undefined {
  if (allowedUserIds === undefined) return undefined
  if (!Array.isArray(allowedUserIds)) throw new TypeError('allowed_user_ids 必须为正整数数组')
  const out: number[] = []
  for (const id of allowedUserIds) {
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) {
      throw new RangeError('allowed_user_ids 每一项必须为正整数用户 ID')
    }
    out.push(id)
  }
  return out
}

async function resolveTeamDisplayLabel(
  ports: { getTeamProfileByRef?: (teamRef: string, signal?: AbortSignal) => Promise<{ name: string; jotmoId: string }> },
  teamRef: string,
  signal?: AbortSignal,
): Promise<string> {
  if (typeof ports.getTeamProfileByRef === 'function') {
    const profile = await ports.getTeamProfileByRef(teamRef, signal)
    const name = cleanLabel(profile.name, 48)
    const jotmoId = cleanLabel(profile.jotmoId, 32)
    if (name !== '') {
      return jotmoId !== '' ? `团队「${name}」（@${jotmoId}）` : `团队「${name}」`
    }
  }
  return `团队 ${cleanLabel(teamRef, 48)}`
}

export const teamMemberTools = [
  defineArkmeCoreToolModule({meta:{id:'business.team.members-read.v1',toolName:'arkme_team_member_candidates',kind:'business',phase:'core',effect:'read',profiles:['business','hybrid']},create:ports=>defineTool({name:'arkme_team_member_candidates',description:'Read candidate people from existing contacts, recent conversations or an explicitly selected group. team_ref is the profileRef from arkme_team_profile. Only current owners/admins may read. Use opaque candidateRefs unchanged; never infer permission from a name.',parameters:{team_ref:{type:'string',required:true},source:{type:'string',enum:['contacts','conversations','group'],required:true},source_ref:{type:'string'},cursor:{type:'string'}},output:TEXT_OUTPUT,isConcurrencySafe:()=>true,execute:async(args,exec)=>taggedJSON('可选同事',await ports.teamMemberManagement({teamRef:args.team_ref,action:'candidates',source:args.source as 'contacts'|'conversations'|'group',...(args.source_ref?{sourceRef:args.source_ref}:{}),...(args.cursor?{cursor:args.cursor}:{})},exec.signal))})}),
  defineArkmeCoreToolModule({meta:{id:'business.team.members-write.v1',toolName:'arkme_team_members_add',kind:'business',phase:'core',effect:'write',grant:'explicit-user-write',profiles:['business','hybrid']},create:ports=>defineTool({name:'arkme_team_members_add',description:'Only after an explicit human request: directly add 1-50 selected registered people as ordinary team members, granting access to existing shared team content. No invitation acceptance is involved. Use candidateRefs from the picker. For uncertain results use recover, then retry the original immutable request; never resubmit a different selection. Acknowledge only after reporting the completed per-person result.',parameters:{team_ref:{type:'string',required:true},action:{type:'string',enum:['add','recover','retry','ack'],required:true},candidate_refs:{type:'array',items:{type:'string'}},request_uid:{type:'string'}},output:TEXT_OUTPUT,execute:async(args,exec)=>{
    const teamRef=args.team_ref
    if(args.action==='add')return taggedJSON('添加结果',await ports.teamMemberManagement({teamRef,action:'add',candidateRefs:args.candidate_refs??[],requestUid:stableUidForToolCall('team-members',String(exec.callId))},exec.signal))
    if(args.action==='ack')return taggedJSON('已核对',await ports.teamMemberManagement({teamRef,action:'ack',requestUid:args.request_uid??''},exec.signal))
    return taggedJSON('批次结果',await ports.teamMemberManagement({teamRef,action:args.action as 'recover'|'retry'},exec.signal))
  }})}),
  defineArkmeCoreToolModule({meta:{id:'business.team.member-set-role.v1',toolName:'arkme_team_member_set_role',kind:'business',phase:'core',effect:'write',grant:'explicit-user-write',profiles:['business','hybrid']},create:ports=>defineTool({name:'arkme_team_member_set_role',description:'Only as the team owner after an explicit human request: promote one ordinary team member to team admin or demote a team admin back to ordinary member. Team admins gain daily governance permissions on team-owned groups.',parameters:{user_ref:{type:'string',required:true,description:'Opaque team member userRef from team members list.'},role:{type:'string',enum:['admin','member'],required:true,description:'Target role: admin or member.'}},output:TEXT_OUTPUT,execute:async(args,exec)=>taggedJSON('成员角色更新结果',await ports.setTeamMemberRole(args.user_ref,args.role as 'admin'|'member',exec.signal))})}),
  defineArkmeCoreToolModule({meta:{id:'business.team.self-nickname-set.v1',toolName:'arkme_team_self_nickname_set',kind:'business',phase:'core',effect:'write',grant:'explicit-user-write',profiles:['business','hybrid']},create:ports=>defineTool({name:'arkme_team_self_nickname_set',description:'Only after an explicit human request: set or clear the signed-in user\'s display name within one team (max 20 Unicode characters). Pass an empty string to restore the global Arkme nickname. Does not alter the global Arkme account nickname.',parameters:{team_ref:{type:'string',required:true,description:'Opaque team_ref from team list or profile.'},nickname:{type:'string',required:true,description:'New team display name (sanitized, max 20 Unicode characters) or empty string to restore the global Arkme nickname.'}},output:TEXT_OUTPUT,execute:async(args,exec)=>taggedJSON('团队名称更新结果',await ports.setMyTeamNickname(args.team_ref,args.nickname,exec.signal))})}),
  defineArkmeCoreToolModule({meta:{id:'business.team.invite-get.v1',toolName:'arkme_team_invite_get',kind:'business',phase:'core',effect:'read',profiles:['business','hybrid']},create:ports=>defineTool({name:'arkme_team_invite_get',description:'Read the current team\'s canonical external invitation link (/team/join?invite=...) and usage status. team_ref MUST be the profileRef returned by arkme_team_profile (do not pass a raw team_v1_* directory reference).',parameters:{team_ref:{type:'string',required:true,description:'Opaque profileRef from arkme_team_profile.'}},output:TEXT_OUTPUT,isConcurrencySafe:()=>true,execute:async(args,exec)=>taggedJSON('团队外部邀请链接',await ports.getTeamExternalInvite(args.team_ref,exec.signal))})}),
  defineArkmeCoreToolModule({meta:{id:'business.team.invite-manage.v1',toolName:'arkme_team_invite_manage',kind:'business',phase:'core',effect:'write',grant:'explicit-user-write',profiles:['business','hybrid']},create:ports=>{
    interface PreparedInviteManage {
      teamRef: string
      teamLabel: string
      action: 'create' | 'rotate' | 'enable' | 'disable' | 'update'
      expiresDays?: number
      maxUses?: number
    }
    const actionLabels: Record<PreparedInviteManage['action'], string> = {
      create: '生成',
      rotate: '重置（旧链接与二维码立即失效）',
      enable: '重新开启',
      disable: '暂停',
      update: '调整配置',
    }
    const def = defineTool({
      name:'arkme_team_invite_manage',
      description:'Only as a team owner/admin after an explicit human request: create, rotate, enable, disable, or update limits (expires_days 1-30, max_uses 1-1000) for the team\'s canonical external invitation link. team_ref MUST be the profileRef from arkme_team_profile.',
      parameters:{team_ref:{type:'string',required:true,description:'Opaque profileRef from arkme_team_profile.'},action:{type:'string',enum:['create','rotate','enable','disable','update'],required:true},max_uses:{type:'number'},expires_days:{type:'number'}},
      output:TEXT_OUTPUT,
      execute:async(args,exec)=>{
        const bounds = validateInviteBounds(args.expires_days, args.max_uses)
        return taggedJSON('团队邀请链接更新结果',await ports.manageTeamExternalInvite({
          teamRef:args.team_ref,
          action:args.action as PreparedInviteManage['action'],
          ...bounds,
        },exec.signal))
      },
    })
    return withArkmeConfirmationContext<PreparedInviteManage>(def, {
      prepare: async (rawArgs, exec) => {
        const a = rawArgs as { team_ref: string; action: PreparedInviteManage['action']; expires_days?: number; max_uses?: number }
        const teamRef = a.team_ref.trim()
        if (teamRef === '') throw new TypeError('team_ref 不能为空')
        const bounds = validateInviteBounds(a.expires_days, a.max_uses)
        const teamLabel = await resolveTeamDisplayLabel(ports, teamRef, exec.signal)
        return { teamRef, teamLabel, action: a.action, ...bounds }
      },
      question: (_args, prepared) => {
        const extras: string[] = []
        if (prepared.expiresDays !== undefined) extras.push(`有效期 ${prepared.expiresDays} 天`)
        if (prepared.maxUses !== undefined) extras.push(`人数上限 ${prepared.maxUses} 人`)
        const detail = extras.length > 0 ? `（${extras.join('，')}）` : ''
        return `是否确认对${prepared.teamLabel}的外部邀请链接执行“${actionLabels[prepared.action]}”${detail}？`
      },
      execute: async (_args, exec, prepared) => taggedJSON('团队邀请链接更新结果', await ports.manageTeamExternalInvite({
        teamRef: prepared.teamRef,
        action: prepared.action,
        ...(prepared.expiresDays !== undefined ? { expiresDays: prepared.expiresDays } : {}),
        ...(prepared.maxUses !== undefined ? { maxUses: prepared.maxUses } : {}),
      }, exec.signal)),
    })
  }}),
  defineArkmeCoreToolModule({meta:{id:'business.team.hardware-status.v1',toolName:'arkme_team_hardware_status',kind:'business',phase:'core',effect:'read',profiles:['business','hybrid']},create:ports=>defineTool({name:'arkme_team_hardware_status',description:'Read the signed-in user\'s self-enroll face status, door-open eligibility, online door terminals, and canonical Web face-enroll URL for one team. team_ref MUST be the profileRef from arkme_team_profile. Never exposes device E2EE keys or plaintext biometric data.',parameters:{team_ref:{type:'string',required:true,description:'Opaque profileRef from arkme_team_profile.'}},output:TEXT_OUTPUT,isConcurrencySafe:()=>true,execute:async(args,exec)=>taggedJSON('团队门禁人脸与设备状态',await ports.getTeamHardwareAccessStatus(args.team_ref,exec.signal))})}),
  defineArkmeCoreToolModule({meta:{id:'business.team.hardware-door-open.v1',toolName:'arkme_team_hardware_door_open',kind:'business',phase:'core',effect:'write',grant:'explicit-user-write',profiles:['business','hybrid']},create:ports=>{
    interface PreparedDoorOpen {
      teamRef: string
      teamLabel: string
      deviceId: string
      deviceLabel: string
      expectedCapabilitiesVersion: string
      doorNo?: number
    }
    const def = defineTool({
      name:'arkme_team_hardware_door_open',
      description:'PHYSICAL DOOR UNLOCK (non-idempotent, sensitive): Only after an explicit human request and confirmation naming the exact team and device. team_ref MUST be the profileRef from arkme_team_profile. Pass expected_capabilities_version from arkme_team_hardware_status and explicit door_no (integer 1-64) when doorOpenRequiresDoorNo is true. Never retry blindly on timeout/unknown outcome; poll arkme_team_hardware_door_job instead.',
      parameters:{team_ref:{type:'string',required:true,description:'Opaque profileRef from arkme_team_profile.'},device_id:{type:'string',required:true},expected_capabilities_version:{type:'string',required:true},door_no:{type:'number'}},
      output:TEXT_OUTPUT,
      execute:async(args,exec)=>{
        const doorNo = validateDoorNo(args.door_no)
        return taggedJSON('远程开门指令状态',await ports.openTeamHardwareDoor({
          teamRef:args.team_ref,
          deviceId:args.device_id,
          idempotencyKey:stableUidForToolCall('team-door',String(exec.callId)),
          expectedCapabilitiesVersion:args.expected_capabilities_version,
          ...(doorNo !== undefined ? { doorNo } : {}),
        },exec.signal))
      },
    })
    return withArkmeConfirmationContext<PreparedDoorOpen>(def, {
      prepare: async (rawArgs, exec) => {
        const a = rawArgs as { team_ref: string; device_id: string; expected_capabilities_version: string; door_no?: number }
        const teamRef = a.team_ref.trim()
        const deviceId = a.device_id.trim()
        const expectedCapabilitiesVersion = a.expected_capabilities_version.trim()
        if (!teamRef || !deviceId || !expectedCapabilitiesVersion) {
          throw new TypeError('team_ref、device_id 与 expected_capabilities_version 均不能为空')
        }
        const doorNo = validateDoorNo(a.door_no)
        const st = await ports.getTeamHardwareAccessStatus(teamRef, exec.signal)
        const dev = st?.devices?.find(d => d.deviceId === deviceId)
        if (!dev) {
          throw new RangeError(`未找到目标门禁设备（${cleanLabel(deviceId, 48)}），请先刷新团队门禁状态`)
        }
        if (dev.capabilitiesVersion && dev.capabilitiesVersion !== expectedCapabilitiesVersion) {
          throw new RangeError('目标门禁设备能力版本已更新，请重新调用 arkme_team_hardware_status 获取最新版本')
        }
        if (dev.doorOpenRequiresDoorNo && doorNo === undefined) {
          throw new RangeError('该门禁控制器需要显式指定目标门号（door_no，1 至 64 之间的整数）')
        }
        const loc = dev.location ? `·${cleanLabel(dev.location, 24)}` : ''
        const deviceLabel = `「${cleanLabel(dev.name || deviceId, 36)}${loc}」（${cleanLabel(deviceId, 36)}）`
        const teamLabel = await resolveTeamDisplayLabel(ports, teamRef, exec.signal)
        return { teamRef, teamLabel, deviceId, deviceLabel, expectedCapabilitiesVersion, ...(doorNo !== undefined ? { doorNo } : {}) }
      },
      question: (_args, prepared) => {
        const doorPart = prepared.doorNo !== undefined ? `的第 ${prepared.doorNo} 号门` : ''
        return `是否确认立即向${prepared.teamLabel}的门禁${prepared.deviceLabel}${doorPart}发送单次远程开门指令？这是不可逆物理操作并会记入团队门禁审计日志，请确认现场安全。`
      },
      execute: async (_args, exec, prepared) => taggedJSON('远程开门指令状态', await ports.openTeamHardwareDoor({
        teamRef: prepared.teamRef,
        deviceId: prepared.deviceId,
        idempotencyKey: stableUidForToolCall('team-door', String(exec.callId)),
        expectedCapabilitiesVersion: prepared.expectedCapabilitiesVersion,
        ...(prepared.doorNo !== undefined ? { doorNo: prepared.doorNo } : {}),
      }, exec.signal)),
    })
  }}),
  defineArkmeCoreToolModule({meta:{id:'business.team.hardware-door-job.v1',toolName:'arkme_team_hardware_door_job',kind:'business',phase:'core',effect:'read',profiles:['business','hybrid']},create:ports=>defineTool({name:'arkme_team_hardware_door_job',description:'Poll the status of a previously dispatched remote door.open job without re-sending the physical unlock command. team_ref MUST be the profileRef from arkme_team_profile.',parameters:{team_ref:{type:'string',required:true,description:'Opaque profileRef from arkme_team_profile.'},job_id:{type:'string',required:true}},output:TEXT_OUTPUT,isConcurrencySafe:()=>true,execute:async(args,exec)=>taggedJSON('远程开门任务结果',await ports.getTeamHardwareDoorJob(args.team_ref,args.job_id,exec.signal))})}),
  defineArkmeCoreToolModule({meta:{id:'business.team.hardware-door-policy.v1',toolName:'arkme_team_hardware_door_policy',kind:'business',phase:'core',effect:'write',grant:'explicit-user-write',profiles:['business','hybrid']},create:ports=>{
    interface PreparedDoorPolicy {
      teamRef: string
      teamLabel: string
      deviceId: string
      deviceLabel: string
      expectedBindingEpoch: number
      expectedCapabilitiesVersion: string
      policy: 'admin_only' | 'whitelist' | 'all_members'
      allowedUserIds?: number[]
    }
    const policyLabels: Record<PreparedDoorPolicy['policy'], string> = {
      admin_only: '仅管理员可远程开门',
      whitelist: '指定白名单成员可远程开门',
      all_members: '全员可远程开门',
    }
    const def = defineTool({
      name:'arkme_team_hardware_door_policy',
      description:'Only as a team owner/admin after an explicit human request: update a hardware device\'s remote door.open authorization policy (admin_only | whitelist | all_members). team_ref MUST be the profileRef from arkme_team_profile. Always pass expected_binding_epoch and expected_capabilities_version from arkme_team_hardware_status.',
      parameters:{team_ref:{type:'string',required:true,description:'Opaque profileRef from arkme_team_profile.'},device_id:{type:'string',required:true},expected_binding_epoch:{type:'number',required:true},expected_capabilities_version:{type:'string',required:true},policy:{type:'string',enum:['admin_only','whitelist','all_members'],required:true},allowed_user_ids:{type:'array',items:{type:'number'}}},
      output:TEXT_OUTPUT,
      execute:async(args,exec)=>{
        const allowedUserIds = validateAllowedUserIds(args.allowed_user_ids)
        return taggedJSON('门禁远程开门策略更新结果',await ports.setTeamHardwareDoorPolicy({
          teamRef:args.team_ref,
          deviceId:args.device_id,
          expectedBindingEpoch:args.expected_binding_epoch,
          expectedCapabilitiesVersion:args.expected_capabilities_version,
          policy:args.policy as PreparedDoorPolicy['policy'],
          ...(allowedUserIds !== undefined ? { allowedUserIds } : {}),
        },exec.signal))
      },
    })
    return withArkmeConfirmationContext<PreparedDoorPolicy>(def, {
      prepare: async (rawArgs, exec) => {
        const a = rawArgs as {
          team_ref: string
          device_id: string
          expected_binding_epoch: number
          expected_capabilities_version: string
          policy: PreparedDoorPolicy['policy']
          allowed_user_ids?: number[]
        }
        const teamRef = a.team_ref.trim()
        const deviceId = a.device_id.trim()
        const expectedCapabilitiesVersion = a.expected_capabilities_version.trim()
        if (!teamRef || !deviceId || !expectedCapabilitiesVersion || !Number.isSafeInteger(a.expected_binding_epoch) || a.expected_binding_epoch <= 0) {
          throw new TypeError('门禁策略参数无效')
        }
        const allowedUserIds = validateAllowedUserIds(a.allowed_user_ids)
        const st = await ports.getTeamHardwareAccessStatus(teamRef, exec.signal)
        const dev = st?.devices?.find(d => d.deviceId === deviceId)
        if (!dev) {
          throw new RangeError(`未找到目标门禁设备（${cleanLabel(deviceId, 48)}），请先刷新团队门禁状态`)
        }
        const loc = dev.location ? `·${cleanLabel(dev.location, 24)}` : ''
        const deviceLabel = `「${cleanLabel(dev.name || deviceId, 36)}${loc}」（${cleanLabel(deviceId, 36)}）`
        const teamLabel = await resolveTeamDisplayLabel(ports, teamRef, exec.signal)
        return {
          teamRef,
          teamLabel,
          deviceId,
          deviceLabel,
          expectedBindingEpoch: a.expected_binding_epoch,
          expectedCapabilitiesVersion,
          policy: a.policy,
          ...(allowedUserIds !== undefined ? { allowedUserIds } : {}),
        }
      },
      question: (_args, prepared) => {
        let whitelistDetail = ''
        if (prepared.policy === 'whitelist') {
          const ids = prepared.allowedUserIds ?? []
          whitelistDetail = ids.length > 0
            ? `（白名单用户 ID：[${ids.join(', ')}]）`
            : '（白名单为空，仅管理员保留权限）'
        }
        return `是否确认将${prepared.teamLabel}的门禁${prepared.deviceLabel}远程开门权限修改为“${policyLabels[prepared.policy]}”${whitelistDetail}？`
      },
      execute: async (_args, exec, prepared) => taggedJSON('门禁远程开门策略更新结果', await ports.setTeamHardwareDoorPolicy({
        teamRef: prepared.teamRef,
        deviceId: prepared.deviceId,
        expectedBindingEpoch: prepared.expectedBindingEpoch,
        expectedCapabilitiesVersion: prepared.expectedCapabilitiesVersion,
        policy: prepared.policy,
        ...(prepared.allowedUserIds !== undefined ? { allowedUserIds: prepared.allowedUserIds } : {}),
      }, exec.signal)),
    })
  }}),
] as const
