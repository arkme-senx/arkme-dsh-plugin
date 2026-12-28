// PARITY_SPEC: docs/feature-parity/conversation-calendar-and-statistics-miniapps.md (跨端对齐必读：conversation:mount/state 须提交 range="conversation"，room:* 须提交 range="room")
import { tr } from '../locale.js'
import type {
  DesktopMiniAppGrantInput,
  DesktopMiniAppSessionSummary,
} from '../../miniapps/desktop-runtime.js'
import {
  isAllOnlyGrantScope,
  isChatRangeGrantScope,
  isConversationRangeGrantScope,
  isRoomRangeGrantScope,
  isTeamRangeGrantScope,
  type SelectedGrantEntry,
  type SelectedGrantRange,
} from './miniapp-player-helpers.js'

export function resolveFallbackGrantRange(
  perm: DesktopMiniAppSessionSummary['permissions'][number],
  selected: SelectedGrantEntry | undefined,
  existing: DesktopMiniAppSessionSummary['grantedPermissions'][number] | undefined,
): SelectedGrantRange | undefined {
  return (selected?.range ?? existing?.range ?? perm.default_range) as SelectedGrantRange | undefined
}

export function validateTeamIntakeGrantHierarchy(
  grants: DesktopMiniAppGrantInput[],
): string | null {
  const submittedIntakeRead = grants.find((g) => g.scope === 'team_intake:read')
  if (
    grants.some((g) => g.scope === 'team_intake:write' || g.scope === 'team_intake:manage') &&
    !submittedIntakeRead
  ) {
    return tr('授予团队需求协作或管理权限前，必须同时授予「读取团队需求与知识库」权限')
  }
  if (submittedIntakeRead?.range === 'selected_teams') {
    const readRefSet = new Set(submittedIntakeRead.allowedTeamRefs ?? [])
    const exceedsRead = grants.some((g) => {
      if (g.scope !== 'team_intake:write' && g.scope !== 'team_intake:manage') return false
      if (g.range === 'all') return true
      return (g.allowedTeamRefs ?? []).some((ref) => !readRefSet.has(ref))
    })
    if (exceedsRead) {
      return tr('team_intake_scope_exceeds_read：团队需求协作或管理授权团队不可超出「读取团队需求与知识库」已选团队')
    }
  }
  return null
}

function buildChatGrantInput(
  scope: string,
  candidateRange: SelectedGrantRange | undefined,
  selected: SelectedGrantEntry | undefined,
  existing: DesktopMiniAppSessionSummary['grantedPermissions'][number] | undefined,
): DesktopMiniAppGrantInput {
  const effectiveChatRange: 'all' | 'direct_only' | 'group_only' | 'selected_chats' =
    candidateRange === 'all' || candidateRange === 'direct_only' || candidateRange === 'group_only' || candidateRange === 'selected_chats'
      ? candidateRange
      : 'direct_only'
  const chatUids = effectiveChatRange === 'selected_chats'
    ? (selected?.allowedChatSessionUids ?? existing?.allowed_chat_session_uids ?? [])
    : []
  return {
    scope,
    range: effectiveChatRange,
    ...(effectiveChatRange === 'selected_chats' && chatUids.length > 0 ? { allowed_chat_session_uids: [...chatUids] } : {}),
  }
}

export function buildLegacyGrantsSubmission(
  session: DesktopMiniAppSessionSummary,
  selectedGrants: Record<string, SelectedGrantEntry>,
): { ok: true; grants: DesktopMiniAppGrantInput[] } | { ok: false; error: string } {
  const currentByScope = new Map(session.grantedPermissions.map((g) => [g.scope, g]))
  const grants: DesktopMiniAppGrantInput[] = session.permissions
    .filter((p) => p.required || selectedGrants[p.scope]?.enabled === true)
    .map((p) => {
      const existing = currentByScope.get(p.scope)
      const selected = selectedGrants[p.scope]
      const selectedRange = selected?.range
      if (isConversationRangeGrantScope(p.scope)) {
        return { scope: p.scope, range: 'conversation' as const }
      }
      if (isRoomRangeGrantScope(p.scope)) {
        return { scope: p.scope, range: 'room' as const }
      }
      if (isChatRangeGrantScope(p.scope)) {
        return buildChatGrantInput(p.scope, resolveFallbackGrantRange(p, selected, existing), selected, existing)
      }
      if (isTeamRangeGrantScope(p.scope)) {
        const effectiveRange = selectedRange ?? (p.default_range === 'all' ? 'all' : 'selected_teams')
        if (effectiveRange === 'selected_teams') {
          return {
            scope: p.scope,
            range: 'selected_teams' as const,
            allowedTeamRefs: [...(selected?.allowedTeamRefs ?? [])],
          }
        }
        return { scope: p.scope, range: 'all' as const }
      }
      if (
        selectedRange === 'topics' &&
        existing?.range === 'topics' &&
        Array.isArray(existing.allowed_topic_uids) &&
        existing.allowed_topic_uids.length > 0
      ) {
        return { scope: p.scope, range: 'topics' as const, allowed_topic_uids: [...existing.allowed_topic_uids] }
      }
      return {
        scope: p.scope,
        range: isAllOnlyGrantScope(p.scope) || selectedRange === 'all' ? 'all' : 'created_by_app',
      }
    })
  const incompleteChatGrant = grants.find(
    (g) => isChatRangeGrantScope(g.scope) && g.range === 'selected_chats' && (!Array.isArray(g.allowed_chat_session_uids) || g.allowed_chat_session_uids.length === 0),
  )
  if (incompleteChatGrant) {
    return {
      ok: false,
      error: tr('「指定会话」权限缺少有效会话列表，请改选「仅单聊」「仅群聊」或「全部会话」'),
    }
  }
  const hierarchyError = validateTeamIntakeGrantHierarchy(grants)
  if (hierarchyError) {
    return { ok: false, error: hierarchyError }
  }
  return { ok: true, grants }
}

export function buildSingleCardGrantsSubmission(
  session: DesktopMiniAppSessionSummary,
  selectedGrants: Record<string, SelectedGrantEntry>,
): { ok: true; grants: DesktopMiniAppGrantInput[] } | { ok: false; error: string } {
  const pickerScopes = session.singleCardPickerScopes ?? []
  const pickerSet = new Set(pickerScopes)
  const pickerGrants: DesktopMiniAppGrantInput[] = []
  for (const scope of pickerScopes) {
    const perm = session.permissions.find((p) => p.scope === scope)
    if (!perm) continue
    const existing = session.grantedPermissions.find((g) => g.scope === scope)
    const selected = selectedGrants[scope]
    const selectedRange = selected?.range
    if (isConversationRangeGrantScope(scope)) {
      pickerGrants.push({ scope, range: 'conversation' })
    } else if (isRoomRangeGrantScope(scope)) {
      pickerGrants.push({ scope, range: 'room' })
    } else if (isTeamRangeGrantScope(scope)) {
      const effectiveRange = selectedRange ?? (perm.default_range === 'all' ? 'all' : 'selected_teams')
      if (effectiveRange === 'selected_teams') {
        const refs = selected?.allowedTeamRefs ?? []
        if (refs.length === 0) {
          return { ok: false, error: tr('请先选择至少 1 个授权团队，或切换为「全部团队」') }
        }
        pickerGrants.push({ scope, range: 'selected_teams', allowedTeamRefs: [...refs] })
      } else {
        pickerGrants.push({ scope, range: 'all' })
      }
    } else if (isChatRangeGrantScope(scope)) {
      const chatGrant = buildChatGrantInput(scope, resolveFallbackGrantRange(perm, selected, existing), selected, existing)
      if (chatGrant.range === 'selected_chats' && (!Array.isArray(chatGrant.allowed_chat_session_uids) || chatGrant.allowed_chat_session_uids.length === 0)) {
        return {
          ok: false,
          error: tr('「指定会话」权限缺少有效会话列表，请改选「仅单聊」「仅群聊」或「全部会话」'),
        }
      }
      pickerGrants.push(chatGrant)
    } else {
      const effectiveRange = selectedRange === 'topics' && existing?.range === 'topics' && Array.isArray(existing.allowed_topic_uids) && existing.allowed_topic_uids.length > 0
        ? 'topics'
        : selectedRange === 'all'
          ? 'all'
          : 'created_by_app'
      pickerGrants.push({
        scope,
        range: effectiveRange,
        ...(effectiveRange === 'topics' && existing?.allowed_topic_uids ? { allowed_topic_uids: [...existing.allowed_topic_uids] } : {}),
      })
    }
  }
  const baseGrants = (session.singleCardBaseGrants ?? []).filter((g) => !pickerSet.has(g.scope))
  const finalGrants = [...baseGrants, ...pickerGrants]
  const hierarchyError = validateTeamIntakeGrantHierarchy(finalGrants)
  if (hierarchyError) {
    return { ok: false, error: hierarchyError }
  }
  return { ok: true, grants: finalGrants }
}

export function resolveInheritedTeamRefs(
  scope: string,
  session: DesktopMiniAppSessionSummary,
  grants: Record<string, SelectedGrantEntry>,
): string[] {
  const existing = grants[scope]?.allowedTeamRefs ?? []
  let inheritedRefs = existing
  const readEntry = (scope === 'team_intake:write' || scope === 'team_intake:manage') ? grants['team_intake:read'] : undefined
  if (inheritedRefs.length === 0) {
    if (readEntry && readEntry.range === 'selected_teams' && Array.isArray(readEntry.allowedTeamRefs) && readEntry.allowedTeamRefs.length > 0) {
      inheritedRefs = [...readEntry.allowedTeamRefs]
    } else {
      for (const otherPerm of session.permissions) {
        if (!isTeamRangeGrantScope(otherPerm.scope) || otherPerm.scope === scope) continue
        const otherRefs = grants[otherPerm.scope]?.allowedTeamRefs
        if (Array.isArray(otherRefs) && otherRefs.length > 0) {
          inheritedRefs = [...otherRefs]
          break
        }
      }
    }
  }
  if (readEntry && readEntry.range === 'selected_teams' && Array.isArray(readEntry.allowedTeamRefs)) {
    const readSet = new Set(readEntry.allowedTeamRefs)
    inheritedRefs = inheritedRefs.filter((ref) => readSet.has(ref))
  }
  return inheritedRefs
}
