// PARITY_SPEC: docs/feature-parity/team-codex-deprecation.md (跨端对齐必读：已下线旧版「Codex 同步」与成员行同步状态，统一使用「AI 作战看板」)
import { openTeamEntryMessages } from '../../team-entry-navigation.js'
import { TeamExternalChats } from '../../TeamExternalChats.js'
import { WorldSubscriptionManager } from '../../WorldSubscriptions.js'
import {ArkmeTeamAvatar} from '../../ArkmeTeamAvatar.js'
import {TeamProfileEditor} from './TeamProfileEditor.js'
import {TeamFeatureLinks} from './TeamFeatureLinks.js'
import {
  ArkmeTeamSelfNicknameDialog,
  formatTeamMemberSubtitle,
  resolveTeamMemberDisplay,
  resolveTeamSelfNicknameBarState,
} from './ArkmeTeamSelfNicknameDialog.js'
import type {ArkmeTeamProfile} from '../../../team-profile-contract.js'
import { ChatCircle } from '@phosphor-icons/react/dist/icons/ChatCircle'
import { FileText } from '@phosphor-icons/react/dist/icons/FileText'
import { Globe } from '@phosphor-icons/react/dist/icons/Globe'
import { UsersThree } from '@phosphor-icons/react/dist/icons/UsersThree'
import { TeamInternalGroupDialog } from '../../TeamInternalGroupDialog.js'
import { TeamAddMembersDialog } from '../../TeamAddMembersDialog.js'
import { PencilSimple } from '@phosphor-icons/react/dist/icons/PencilSimple'
import { arkmeContactsTab } from './contacts-tab-store.js'
import { discardTeamDirectory, readTeamDirectory } from '../../team-conversation-directory.js'
import type { TeamMemberNicknameUpdate, TeamMemberNicknameUpdateResult, TeamMembers } from '../../../team-app-contract.js'
import { TeamMessageChannelDialog } from './TeamMessageChannelDialog.js'
import { TeamMemoryDialog } from './TeamMemoryDialog.js'
import { invalidateTeamMessages, subscribeTeamMemberNicknameChanges, subscribeTeamMessageChanges } from '../../team-messaging-events.js'
import { useArkmeLocale } from '../../locale.js'
import { teamText as tr } from '../../team-messaging-i18n.js'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { appTeamReference } from './team-reference-navigation.js'
import type { ArkmeTeamMember, ArkmeTeamRole } from '../../../types.js'
import { callArkme } from '../../api.js'
import { ArkmeUserAvatar } from '../../ArkmeAvatar.js'
import { ArkmeTeamMemberPresenceDot } from '../../ArkmePresenceDot.js'
import { arkmeTeamMemberPresence, useTeamPresenceDemand, type TeamPresenceTarget } from '../../team-member-presence-store.js'
import { arkmeUi } from '../../ui-controller.js'
import { openDocsTarget } from '../../docs-open.js'
import {
  buildTeamAiActivityWebUrl,
  resolveTeamAiMiniAppExtensionId,
} from '../../team-ai-miniapp-config.js'
import { resolveTeamIntakeMiniAppExtensionId } from '../../team-intake-miniapp-config.js'

interface TeamDetailState {
  status: 'loading' | 'ready' | 'error'
  page?: TeamMembers
  message?: string
  loadingMore?: boolean
}

const ROLE_LABELS: Record<ArkmeTeamRole, string> = {
  owner: '所有者',
  admin: '管理员',
  member: '成员',
}

function loadErrorMessage(error: unknown): string {
  return error instanceof Error && error.message.trim() !== '' ? error.message : '团队成员加载失败'
}

function memberIdentity(member: ArkmeTeamMember): string {
  return member.identityState === 'unavailable'
    ? '身份信息暂不可用'
    : member.identityState === 'incomplete'
      ? '身份信息不完整'
      : member.jotmoId === undefined ? '即我号暂不可用' : `@${member.jotmoId}`
}

export function TeamDetailPane({ accountKey, teamRef, initialView = 'members' }: { accountKey: string; teamRef: string; initialView?: 'members' | 'activity' }) {
  // Keep pagination scoped to one signed-in account and team.
  return <ScopedTeamDetailPane key={`${accountKey}:${teamRef}`} accountKey={accountKey} teamRef={teamRef} initialView={initialView} />
}

function ScopedTeamDetailPane({ accountKey, teamRef, initialView: _initialView }: { accountKey: string; teamRef: string; initialView: 'members' | 'activity' }) {
  useArkmeLocale()
  const [state, setState] = useState<TeamDetailState>({ status: 'loading' })
  const [editing,setEditing]=useState<ArkmeTeamProfile>()
  const [profileBusy,setProfileBusy]=useState(false)
  const [selfNicknameOpen, setSelfNicknameOpen] = useState(false)
  const [savedSelfNickname, setSavedSelfNickname] = useState<TeamMemberNicknameUpdate>()
  const savedSelfNicknameRef = useRef<TeamMemberNicknameUpdate>()
  const nicknameRevisionRef = useRef(0)
  const selfMemberPageCursorRef = useRef<string>()
  const nicknameRefreshRef = useRef<AbortController>()
  const [messageChannelOpen, setMessageChannelOpen] = useState(false)
  const [teamMemoryOpen, setTeamMemoryOpen] = useState(false)
  const [internalGroupOpen, setInternalGroupOpen] = useState(false)
  const [internalGroupPolicy, setInternalGroupPolicy] = useState<{ loaded: boolean; allow: boolean; busy: boolean; error: string }>({ loaded: false, allow: true, busy: false, error: '' })
  const [memberAdditionRef, setMemberAdditionRef] = useState<string>()
  const [externalChatsOpen,setExternalChatsOpen]=useState(false)
  const [teamFollowingOpen,setTeamFollowingOpen]=useState(false)
  const [aiBoardFallbackUrl, setAiBoardFallbackUrl] = useState<string>()
  const navigationRef = useRef<AbortController>()
  useEffect(() => () => navigationRef.current?.abort(), [])
  const [removing, setRemoving] = useState('')
  const [confirmLeave, setConfirmLeave] = useState(false)
  const [confirmRemoval, setConfirmRemoval] = useState<{ userRef: string; name: string }>()
  const generationRef = useRef(0)
  const controllerRef = useRef<AbortController>()
  const actionControllerRef = useRef<AbortController>()
  const avatarRequests = useRef(new Map<string, AbortController>())

  const hydrateAvatars = useCallback(async (appRef: string, pageCursor?: string) => {
    const key = pageCursor ?? 'first'
    avatarRequests.current.get(key)?.abort()
    const controller = new AbortController()
    avatarRequests.current.set(key, controller)
    try {
      // Retry only optional decoration, never reset/reorder the member list.
      for (const delay of [0, 6_000, 15_000]) {
        if (delay) await new Promise<void>(resolve => {
          const done = () => { clearTimeout(timer); controller.signal.removeEventListener('abort', done); resolve() }
          const timer = setTimeout(done, delay)
          controller.signal.addEventListener('abort', done, { once: true })
        })
        if (controller.signal.aborted) return
        try {
          const enriched = await callArkme<TeamMembers>('team.app.members', {
            teamRef: appRef, limit: 50, avatarMode: 'wait',
            ...(pageCursor === undefined ? {} : { pageCursor }),
          }, controller.signal)
          if (controller.signal.aborted) return
          const byKey = new Map(enriched.items.map(member => [member.key, member]))
          setState(current => {
            if (!current.page) return current
            return { ...current, page: { ...current.page, items: current.page.items.map(member => {
              const fresh = byKey.get(member.key)
              if (!fresh || (enriched.avatarState !== 'ready' && !fresh.avatarRef && !fresh.avatarFallback)) return member
              const { avatarRef: _oldRef, avatarFallback: _oldFallback, ...rest } = member
              return { ...rest,
                ...(fresh.avatarRef === undefined ? {} : { avatarRef: fresh.avatarRef }),
                ...(fresh.avatarFallback === undefined ? {} : { avatarFallback: fresh.avatarFallback }),
              }
            }) } }
          })
          if (enriched.avatarState !== 'unavailable') return
        } catch { if (controller.signal.aborted) return }
      }
    } finally {
      if (avatarRequests.current.get(key) === controller) avatarRequests.current.delete(key)
    }
  }, [])

  const load = useCallback(async (pageCursor?: string, preserveView = false) => {
    if (pageCursor === undefined) {
      for (const request of avatarRequests.current.values()) request.abort()
      avatarRequests.current.clear()
    }
    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller
    const generation = ++generationRef.current
    const nickRev = nicknameRevisionRef.current
    setState(current => {
      if (pageCursor === undefined) {
        if (preserveView && current.status === 'ready') return current
        return { status: 'loading' }
      }
      const { message: _message, ...withoutMessage } = current
      return { ...withoutMessage, loadingMore: true }
    })
    try {
      const appRef = await appTeamReference(teamRef, controller.signal)
      const page = await callArkme<TeamMembers>('team.app.members', {
        teamRef: appRef,
        limit: 50,
        avatarMode: 'deferred',
        ...(pageCursor === undefined ? {} : { pageCursor }),
      }, controller.signal)
      if (controller.signal.aborted || generationRef.current !== generation) return
      page.team.teamRef = appRef
      if (page.items.some(member => member.isMe === true)) {
        selfMemberPageCursorRef.current = pageCursor
      }
      const savedOverride = nicknameRevisionRef.current !== nickRev ? savedSelfNicknameRef.current : undefined
      if (savedOverride !== undefined) {
        const nextArkme = savedOverride.arkmeNickname.trim()
        const validArkme = nextArkme !== '' && nextArkme !== '团队成员' ? nextArkme : ''
        page.items = page.items.map(member => member.isMe !== true ? member : {
          ...member,
          teamNickname: savedOverride.teamNickname,
          ...(validArkme !== '' ? { arkmeNickname: validArkme, displayName: validArkme } : {}),
        })
      } else if (page.items.some(member => member.isMe === true && member.teamNickname !== undefined)) {
        savedSelfNicknameRef.current = undefined
        setSavedSelfNickname(undefined)
      }
      setState(current => {
        // A refresh with pending decoration must not erase already visible photos.
        if (page.avatarState === 'pending' || page.avatarState === 'unavailable') {
          const previous = new Map(current.page?.items.map(member => [member.key, member]))
          page.items = page.items.map(member => {
            const known = previous.get(member.key)
            if (member.avatarRef || member.avatarFallback || !known) return member
            return { ...member,
              ...(known.avatarRef === undefined ? {} : { avatarRef: known.avatarRef }),
              ...(known.avatarFallback === undefined ? {} : { avatarFallback: known.avatarFallback }),
            }
          })
        }
        if (pageCursor === undefined || current.page === undefined) return { status: 'ready', page }
        const members = new Map(current.page.items.map(member => [member.key, member]))
        for (const member of page.items) members.set(member.key, member)
        return { status: 'ready', page: { ...page, items: [...members.values()] } }
      })
      if (page.avatarState === 'pending' || page.avatarState === 'unavailable') void hydrateAvatars(appRef, pageCursor)
    } catch (error) {
      if (controller.signal.aborted || generationRef.current !== generation) return
      const message = loadErrorMessage(error)
      setState(current => pageCursor === undefined
        ? { status: 'error', message }
        : { ...current, status: 'ready', loadingMore: false, message })
    }
  }, [accountKey, teamRef, hydrateAvatars])

  useEffect(() => {
    const actionController = new AbortController()
    actionControllerRef.current = actionController
    setConfirmRemoval(undefined); setConfirmLeave(false); setRemoving(''); setAiBoardFallbackUrl(undefined)
    void load()
    return () => {
      generationRef.current += 1
      controllerRef.current?.abort()
      actionController.abort()
      actionControllerRef.current = undefined
      nicknameRefreshRef.current?.abort()
      nicknameRefreshRef.current = undefined
      for (const request of avatarRequests.current.values()) request.abort()
      avatarRequests.current.clear()
    }
  }, [load])

  useEffect(()=>subscribeTeamMessageChanges((account,receiptOnly)=>{if(account===accountKey&&!receiptOnly)void load(undefined,true)}),[accountKey,load])
  const openProfile=async()=>{
    if(profileBusy||!state.page?.team.canEditProfile)return
    const controller=new AbortController();navigationRef.current?.abort();navigationRef.current=controller;setProfileBusy(true)
    try{const profile=await callArkme<ArkmeTeamProfile>('team.app.profile.get',{teamRef:state.page.team.teamRef},controller.signal);if(!controller.signal.aborted&&profile.canEditProfile)setEditing(profile)}
    catch(e){if(!controller.signal.aborted)setState(current=>({...current,message:loadErrorMessage(e)}))}
    finally{if(!controller.signal.aborted)setProfileBusy(false)}
  }

  const openAiBoard = () => {
    if (!state.page) return
    const webUrl = buildTeamAiActivityWebUrl(accountKey, state.page.team.jotmoId)
    const extensionId = resolveTeamAiMiniAppExtensionId(accountKey)
    if (extensionId) {
      setAiBoardFallbackUrl(undefined)
      arkmeUi.openMiniApp({
        extensionId,
        accountKey,
        launchSource: 'team_detail',
        launchParams: {
          team_jotmo_id: state.page.team.jotmoId,
          entry: 'team_detail',
        },
        fallbackWebUrl: webUrl,
        fallbackLabel: tr('打开网页版 AI 作战看板'),
      })
      return
    }
    setAiBoardFallbackUrl(webUrl)
  }

  const teamIntakeExtensionId = resolveTeamIntakeMiniAppExtensionId(accountKey)

  const openTeamIntakeHub = () => {
    if (!state.page || !teamIntakeExtensionId) return
    arkmeUi.openMiniApp({
      extensionId: teamIntakeExtensionId,
      accountKey,
      launchSource: 'team_detail',
      launchTeamRef: state.page.team.teamRef,
      launchParams: {
        team_jotmo_id: state.page.team.jotmoId,
        entry: 'team_detail',
      },
    })
  }

  const setMemberRole = async (member: TeamMembers['items'][number], nextRole: 'admin' | 'member') => {
    if (removing) return
    const controller = actionControllerRef.current
    setRemoving(member.userRef)
    try {
      await callArkme('team.app.member.set-role', { userRef: member.userRef, role: nextRole }, controller?.signal)
      if (controller?.signal.aborted) return
      setRemoving(''); await load(undefined, true)
    } catch (error) {
      if (!controller?.signal.aborted) setState(current => ({ ...current, message: loadErrorMessage(error) }))
    } finally { if (!controller?.signal.aborted) setRemoving('') }
  }

  const removeMember = async () => {
    if (!confirmRemoval || removing) return
    const member = confirmRemoval, controller = actionControllerRef.current
    const removedPersonKey = state.page?.items.find(item => item.userRef === member.userRef)?.personKey
    const currentTeamKey = state.page?.team.key
    setRemoving(member.userRef)
    try {
      await callArkme('team.app.member.remove', { userRef: member.userRef }, controller?.signal)
      if (controller?.signal.aborted) return
      if (currentTeamKey && removedPersonKey) {
        arkmeTeamMemberPresence.removeMember(accountKey, currentTeamKey, removedPersonKey)
      }
      setConfirmRemoval(undefined); setRemoving(''); await load()
    } catch (error) {
      if (!controller?.signal.aborted) setState(current => ({ ...current, message: loadErrorMessage(error) }))
    } finally { if (!controller?.signal.aborted) setRemoving('') }
  }

  const policyUpdateControllerRef = useRef<AbortController | null>(null)
  const isTeamOwnerNonPersonal = state.page?.team.currentUserRole === 'owner'
    && !state.page.team.jotmoId.toLowerCase().startsWith('agyp_')
  const currentTeamRef = state.page?.team.teamRef
  useEffect(() => {
    policyUpdateControllerRef.current?.abort()
    policyUpdateControllerRef.current = null
    if (!isTeamOwnerNonPersonal || !currentTeamRef) return
    const controller = new AbortController()
    setInternalGroupPolicy({ loaded: false, allow: true, busy: false, error: '' })
    void callArkme<{ allowConvertInternalToNormal: boolean }>('team.app.internal-group-policy.get', {
      expectedAccountKey: accountKey,
      teamRef: currentTeamRef,
    }, controller.signal)
      .then(res => {
        if (!controller.signal.aborted) {
          setInternalGroupPolicy({ loaded: true, allow: res.allowConvertInternalToNormal !== false, busy: false, error: '' })
        }
      })
      .catch(err => {
        if (!controller.signal.aborted) {
          setInternalGroupPolicy({ loaded: false, allow: true, busy: false, error: loadErrorMessage(err) })
        }
      })
    return () => {
      controller.abort()
      policyUpdateControllerRef.current?.abort()
      policyUpdateControllerRef.current = null
    }
  }, [accountKey, isTeamOwnerNonPersonal, currentTeamRef])

  const toggleInternalGroupConvertPolicy = async (nextAllow: boolean) => {
    if (!currentTeamRef || !internalGroupPolicy.loaded || internalGroupPolicy.busy) return
    policyUpdateControllerRef.current?.abort()
    const controller = new AbortController()
    policyUpdateControllerRef.current = controller
    const prev = internalGroupPolicy.allow
    setInternalGroupPolicy(cur => ({ ...cur, allow: nextAllow, busy: true, error: '' }))
    try {
      const updated = await callArkme<{ allowConvertInternalToNormal: boolean }>('team.app.internal-group-policy.update', {
        expectedAccountKey: accountKey,
        teamRef: currentTeamRef,
        allowConvertInternalToNormal: nextAllow,
      }, controller.signal)
      if (!controller.signal.aborted) {
        setInternalGroupPolicy({ loaded: true, allow: updated.allowConvertInternalToNormal !== false, busy: false, error: '' })
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setInternalGroupPolicy({ loaded: true, allow: prev, busy: false, error: loadErrorMessage(err) })
      }
    } finally {
      if (policyUpdateControllerRef.current === controller) {
        policyUpdateControllerRef.current = null
      }
    }
  }

  const leaveTeam = async () => {
    if (removing) return
    const controller = actionControllerRef.current
    const currentTeamKey = state.page?.team.key
    setRemoving('leave')
    try {
      await callArkme('team.app.leave', { teamRef: state.page!.team.teamRef }, controller?.signal)
      if (controller?.signal.aborted) return
      if (currentTeamKey) arkmeTeamMemberPresence.clear(accountKey, currentTeamKey)
      const conversation = readTeamDirectory(accountKey).items.find(c => c.side === 'team' && c.channel.jotmoId === state.page!.team.jotmoId)
      if (conversation) discardTeamDirectory(accountKey, conversation)
      arkmeContactsTab.invalidateDirectoryCache()
      arkmeContactsTab.clear()
      invalidateTeamMessages(accountKey)
    } catch (error) {
      if (!controller?.signal.aborted) setState(current => ({ ...current, message: loadErrorMessage(error) }))
    } finally { if (!controller?.signal.aborted) setRemoving('') }
  }

  const teamPresenceTargets = useMemo<TeamPresenceTarget[]>(() => {
    const currentPage = state.page
    if (state.status !== 'ready' || currentPage === undefined) return []
    const targets: TeamPresenceTarget[] = []
    for (const item of currentPage.items) {
      if (item.isMe || !item.personKey || !item.userRef) continue
      targets.push({ personKey: item.personKey, targetRef: item.userRef, teamRef: currentPage.team.teamRef })
    }
    return targets
  }, [state.page, state.status])
  useTeamPresenceDemand(
    accountKey,
    state.page?.team.key,
    `team-detail:${teamRef}`,
    teamPresenceTargets,
    state.status === 'ready' && state.page !== undefined && teamPresenceTargets.length > 0,
    { priority: 3, debounceMs: 0 },
  )

  const handleSelfNicknameSaved = useCallback((result: TeamMemberNicknameUpdateResult) => {
    nicknameRevisionRef.current += 1
    savedSelfNicknameRef.current = result
    setSavedSelfNickname(result)
    const nextArkme = result.arkmeNickname.trim()
    const validArkme = nextArkme !== '' && nextArkme !== '团队成员' ? nextArkme : ''
    setState(current => {
      if (!current.page) return current
      return {
        ...current,
        page: {
          ...current.page,
          items: current.page.items.map(member => {
            if (member.isMe !== true) return member
            return {
              ...member,
              teamNickname: result.teamNickname,
              ...(validArkme !== '' ? { arkmeNickname: validArkme, displayName: validArkme } : {}),
            }
          }),
        },
      }
    })
  }, [])

  const currentTeamKey = state.page?.team.key
  const currentTeamAppRef = state.page?.team.teamRef
  useEffect(() => {
    if (!currentTeamKey || !currentTeamAppRef) return
    return subscribeTeamMemberNicknameChanges(event => {
      if (event.accountKey !== accountKey || event.teamKey !== currentTeamKey) return
      nicknameRefreshRef.current?.abort()
      const controller = new AbortController()
      nicknameRefreshRef.current = controller
      const nickRev = nicknameRevisionRef.current
      const cursor = selfMemberPageCursorRef.current
      void callArkme<TeamMembers>('team.app.members', {
        teamRef: currentTeamAppRef,
        limit: 50,
        avatarMode: 'deferred',
        ...(cursor === undefined ? {} : { pageCursor: cursor }),
      }, controller.signal).then(page => {
        if (controller.signal.aborted || nicknameRevisionRef.current !== nickRev) return
        const freshSelf = page.items.find(member => member.isMe === true)
        if (!freshSelf || freshSelf.teamNickname !== undefined) {
          savedSelfNicknameRef.current = undefined
          setSavedSelfNickname(undefined)
        }
        setState(current => {
          if (!current.page) return current
          return {
            ...current,
            page: {
              ...current.page,
              items: current.page.items.map(member => {
                if (member.isMe !== true) return member
                if (!freshSelf) {
                  const { teamNickname: _stale, ...rest } = member
                  return rest
                }
                if (freshSelf.teamNickname === undefined) return member
                return {
                  ...member,
                  teamNickname: freshSelf.teamNickname,
                  ...(freshSelf.arkmeNickname === undefined ? {} : { arkmeNickname: freshSelf.arkmeNickname, displayName: freshSelf.arkmeNickname }),
                }
              }),
            },
          }
        })
      }).catch(() => undefined)
    })
  }, [accountKey, currentTeamKey, currentTeamAppRef])

  if (state.status === 'loading') {
    return <div className="arkme-team-detail-status" role="status">{tr("正在加载团队成员…")}</div>
  }
  if (state.status === 'error' || state.page === undefined) {
    return <div className="arkme-team-detail-status is-error" role="alert">
      <span>{state.message ?? '团队成员加载失败'}</span>
      <button type="button" onClick={() => { void load() }}>{tr("重试")}</button>
    </div>
  }

  const { page } = state
  const selfMember = page.items.find(member => member.isMe === true)
  const selfNicknameBar = resolveTeamSelfNicknameBarState({
    loading: state.loadingMore === true && selfMember === undefined,
    ...(selfMember === undefined ? {} : { selfMember }),
    ...(savedSelfNickname === undefined ? {} : { savedSelf: savedSelfNickname }),
  })
  return <section className="arkme-team-detail" data-team-ref={page.team.teamRef}>
    <header className="arkme-team-detail-header">
      <div className="arkme-team-detail-header-main">
        <span className="arkme-team-detail-glyph" aria-hidden><ArkmeTeamAvatar avatar={page.team.avatar} name={page.team.name} size={72}/></span>
        <div className="arkme-team-detail-summary">
          <div className="arkme-team-detail-title-row">
            <h1>{page.team.name}</h1>
            {page.team.canEditProfile === true && <button type="button" className="arkme-team-profile-entry" aria-label="编辑团队" title="编辑团队" disabled={profileBusy} onClick={() => { void openProfile() }}>
              <PencilSimple size={16} aria-hidden />
            </button>}
          </div>
          <div className="arkme-team-detail-meta">
            <span className="arkme-team-detail-public-id">@{page.team.jotmoId}</span>
            <span className="arkme-team-role-badge" data-team-role={page.team.currentUserRole}>
              {ROLE_LABELS[page.team.currentUserRole]}
            </span>
          </div>
        </div>
        <span className="arkme-team-detail-count" aria-label={tr("{v0} 位成员", { v0: page.totalCount })}>
          <strong>{page.totalCount}</strong>
          <span>{tr("位成员")}</span>
        </span>
      </div>
    </header>
    <div className="arkme-team-self-nickname-section">
      <div className="arkme-team-self-nickname-container">
        <button
          type="button"
          className="arkme-team-self-nickname-bar"
          data-team-self-nickname-entry="true"
          data-team-self-nickname-state={selfNicknameBar.kind}
          aria-haspopup="dialog"
          aria-expanded={selfNicknameOpen}
          onClick={() => setSelfNicknameOpen(true)}
        >
          <span className="arkme-team-self-nickname-icon" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="2" y="4" width="20" height="16" rx="2" />
              <circle cx="9" cy="11" r="2.2" />
              <path d="M5.5 17a3.5 3.5 0 0 1 7 0" />
              <path d="M15 9h4M15 13h4" />
            </svg>
          </span>
          <span className="arkme-team-self-nickname-copy">
            <strong>{tr('我在本团队的名称')}</strong>
            <span className={selfNicknameBar.kind === 'set' ? 'arkme-team-self-nickname-value is-set' : 'arkme-team-self-nickname-value'}>
              {selfNicknameBar.kind === 'set' ? selfNicknameBar.text : tr(selfNicknameBar.text)}
            </span>
          </span>
          <span className="arkme-team-self-nickname-action">
            {tr('修改')} <span aria-hidden="true">›</span>
          </span>
        </button>
      </div>
    </div>
    {externalChatsOpen && <TeamExternalChats teamRef={page.team.teamRef} teamKey={page.team.key} teamName={page.team.name} onClose={()=>setExternalChatsOpen(false)}/>}
    {teamFollowingOpen && <WorldSubscriptionManager account={accountKey} initialTeam={page.team.jotmoId} initialTab="team-following" onClose={()=>setTeamFollowingOpen(false)}/>}
    <section className="arkme-team-features" aria-label={tr('团队功能')}>
      <TeamFeatureLinks accountKey={accountKey} teamRef={page.team.teamRef}>
          <button type="button" className="arkme-team-feature" aria-haspopup="dialog" aria-expanded={messageChannelOpen} onClick={() => setMessageChannelOpen(true)}>
            <span className="arkme-team-feature-icon" aria-hidden="true"><ChatCircle size={22} /></span>
            <span>{tr('团队消息通道')}</span>
            <span className="arkme-team-feature-arrow" aria-hidden="true">›</span>
          </button>
          <button type="button" className="arkme-team-feature" aria-haspopup="dialog" aria-expanded={internalGroupOpen} onClick={() => setInternalGroupOpen(true)}>
            <span className="arkme-team-feature-icon" aria-hidden="true"><UsersThree size={22} /></span>
            <span>{tr('团队内部群')}</span>
            <span className="arkme-team-feature-arrow" aria-hidden="true">›</span>
          </button>
          <button type="button" className="arkme-team-feature" onClick={() => arkmeUi.showTeamWorld({ name: page.team.name, jotmoId: page.team.jotmoId, avatar: page.team.avatar, returnTeamRef: teamRef })}>
            <span className="arkme-team-feature-icon" aria-hidden="true"><Globe size={22} /></span>
            <span>{tr('团队的世界')}</span><span className="arkme-team-feature-arrow" aria-hidden="true">›</span>
          </button>
          <button type="button" className="arkme-team-feature" aria-haspopup="dialog" aria-expanded={teamFollowingOpen} onClick={() => setTeamFollowingOpen(true)}>
            <span className="arkme-team-feature-icon" aria-hidden="true"><Globe size={22} /></span>
            <span>{tr('团队订阅')}</span><span className="arkme-team-feature-arrow" aria-hidden="true">›</span>
          </button>
          <button type="button" className="arkme-team-feature" aria-haspopup="dialog" aria-expanded={externalChatsOpen} onClick={()=>setExternalChatsOpen(true)}>
            <span className="arkme-team-feature-icon" aria-hidden="true"><ChatCircle size={22}/></span>
            <span>{tr('对外私聊')}</span><span className="arkme-team-feature-arrow" aria-hidden="true">›</span>
          </button>
          <button type="button" className="arkme-team-feature" data-team-feature="ai-board" onClick={openAiBoard}>
            <span className="arkme-team-feature-icon" aria-hidden="true">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 12h4l3-7 4 14 3-7h4" />
              </svg>
            </span>
            <span>{tr('AI 作战看板')}</span><span className="arkme-team-feature-arrow" aria-hidden="true">›</span>
          </button>
          {teamIntakeExtensionId && (
            <button type="button" className="arkme-team-feature" data-team-feature="team-intake-hub" onClick={openTeamIntakeHub}>
              <span className="arkme-team-feature-icon" aria-hidden="true">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M4 7h16M4 12h10M4 17h7" />
                  <circle cx="18" cy="15" r="3" />
                </svg>
              </span>
              <span>{tr('团队需求中枢')}</span><span className="arkme-team-feature-arrow" aria-hidden="true">›</span>
            </button>
          )}
          <button
            type="button"
            className="arkme-team-feature"
            data-team-feature="team-docs"
            disabled={!page.team.jotmoId}
            onClick={() => {
              if (page.team.jotmoId) {
                void openDocsTarget(
                  { teamJotmoId: page.team.jotmoId },
                  { onError: err => setState(current => ({ ...current, message: err.message })) },
                )
              }
            }}
          >
            <span className="arkme-team-feature-icon" aria-hidden="true"><FileText size={22} /></span>
            <span>{tr('团队文档')}</span><span className="arkme-team-feature-arrow" aria-hidden="true">›</span>
          </button>
          <button
            type="button"
            className="arkme-team-feature"
            data-team-feature="team-memory"
            aria-haspopup="dialog"
            aria-expanded={teamMemoryOpen}
            onClick={() => setTeamMemoryOpen(true)}
          >
            <span className="arkme-team-feature-icon" aria-hidden="true">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <path d="M9.5 3a3.5 3.5 0 0 0-3.3 4.65A3.5 3.5 0 0 0 4 11a3.5 3.5 0 0 0 1.4 2.8A3.5 3.5 0 0 0 8.5 19H11V3h-1.5Z" />
                <path d="M14.5 3a3.5 3.5 0 0 1 3.3 4.65A3.5 3.5 0 0 1 20 11a3.5 3.5 0 0 1-1.4 2.8A3.5 3.5 0 0 1 15.5 19H13V3h1.5Z" />
              </svg>
            </span>
            <span>{tr('团队记忆')}</span><span className="arkme-team-feature-arrow" aria-hidden="true">›</span>
          </button>
      </TeamFeatureLinks>
      {aiBoardFallbackUrl && (
        <div className="arkme-team-features-container">
          <p className="arkme-team-feature-status" role="status" data-team-ai-board-fallback="true">
            {tr('AI 作战看板小程序暂未就绪，可先在浏览器打开网页版：')}{' '}
            <a href={aiBoardFallbackUrl} target="_blank" rel="noopener noreferrer">{tr('打开网页版 AI 作战看板')}</a>{' '}
            <button type="button" onClick={() => setAiBoardFallbackUrl(undefined)}>{tr('关闭')}</button>
          </p>
        </div>
      )}
      {isTeamOwnerNonPersonal && (
        <div className="arkme-team-features-container" style={{ marginTop: 8 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13, cursor: internalGroupPolicy.loaded && !internalGroupPolicy.busy ? 'pointer' : 'default' }}>
            <input
              type="checkbox"
              checked={internalGroupPolicy.allow}
              disabled={!internalGroupPolicy.loaded || internalGroupPolicy.busy}
              onChange={event => { void toggleInternalGroupConvertPolicy(event.target.checked) }}
            />
            <span>{tr('允许团队内部群转为普通群')}</span>
          </label>
          {internalGroupPolicy.error && <p role="alert" style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--dsw-alias-label-danger, #d93025)' }}>{internalGroupPolicy.error}</p>}
        </div>
      )}
    </section>
    <section className="arkme-team-members" aria-label={tr("{v0}的成员", { v0: page.team.name })}>
      <div className="arkme-team-members-container">
        <div className="arkme-team-members-heading"><h2>{tr("团队成员")}</h2>
          {page.canAddMembers && <button type="button" className="arkme-team-action" aria-haspopup="dialog" onClick={() => setMemberAdditionRef(page.team.teamRef)}>{tr('＋ 添加成员')}</button>}
        </div>
        <div className="arkme-team-member-list" role="list">
          {confirmRemoval && <div className="team-confirm" role="alert"><p>{tr('确认移除 {v0}？移出后，该成员将立即退出本团队所有内部群（重新加入团队也不会自动恢复原群）。', { v0: confirmRemoval.name })}</p>
            <button disabled={!!removing} onClick={() => { void removeMember() }}>{tr('确认')}</button><button disabled={!!removing} onClick={() => { setConfirmRemoval(undefined) }}>{tr('取消')}</button></div>}
          {page.items.map(member => {
            const display = resolveTeamMemberDisplay(member)
            const subtitle = formatTeamMemberSubtitle(member, memberIdentity(member))
            return <div className="arkme-team-member-row" role="listitem" key={member.key}>
            <span className="arkme-team-member-avatar-wrap">
              <span className="arkme-team-member-avatar">
                <ArkmeUserAvatar
                  {...(member.avatarRef === undefined ? {} : { avatarRef: member.avatarRef })}
                  {...(member.avatarFallback === undefined ? {} : { fallback: member.avatarFallback })}
                  size={40}
                  label={tr("{v0}的头像", { v0: display.title })}
                />
              </span>
              {!member.isMe && member.personKey && <ArkmeTeamMemberPresenceDot
                account={accountKey}
                teamKey={page.team.key}
                personKey={member.personKey}
                enabled={!member.isMe}
                size={10}
                ringColor="var(--dsw-alias-bg-layer-1, #fff)"
              />}
            </span>
            <span className="arkme-team-member-copy">
              <strong>{display.title}</strong>
              <small>{subtitle}</small>
            </span>
            <span className="arkme-team-member-actions">
            {member.isMe === true && <button
              type="button"
              className="arkme-team-action arkme-team-member-nickname-btn"
              data-team-self-nickname-row-entry="true"
              aria-haspopup="dialog"
              aria-expanded={selfNicknameOpen}
              title={tr('修改我在本团队的名称')}
              onClick={() => setSelfNicknameOpen(true)}
            >
              <PencilSimple size={12} aria-hidden />
              <span>{tr('改昵称')}</span>
            </button>}
            <span className="arkme-team-member-role" data-team-member-role={member.role}>
              {ROLE_LABELS[member.role]}
            </span>
            {(member.canSetRole === true || (page.team.currentUserRole === 'owner' && member.role !== 'owner')) && <button type="button" className="arkme-team-action" disabled={!!removing} onClick={() => { void setMemberRole(member, member.role === 'admin' ? 'member' : 'admin') }}>{tr(member.role === 'admin' ? '取消管理员' : '设为管理员')}</button>}
            {member.canRemove && <button type="button" className="arkme-team-action" disabled={!!removing} onClick={() => { setConfirmRemoval({ userRef: member.userRef, name: display.title }) }}>{tr('移除')}</button>}</span>
          </div>
          })}
          {state.message !== undefined && <div className="arkme-team-member-more-error" role="alert">{state.message}</div>}
          {page.hasMore && page.nextPageCursor !== undefined && <button
            type="button"
            className="arkme-team-member-more"
            disabled={state.loadingMore === true}
            onClick={() => { void load(page.nextPageCursor) }}
          >{state.loadingMore === true ? tr("加载中…") : tr('加载更多成员')}</button>}
        </div>
      </div>
    </section>
    {selfNicknameOpen && <ArkmeTeamSelfNicknameDialog
      key={`${accountKey}:${page.team.teamRef}`}
      accountKey={accountKey}
      teamRef={page.team.teamRef}
      teamName={page.team.name}
      currentTeamNickname={selfNicknameBar.teamNickname}
      globalNickname={selfNicknameBar.arkmeNickname}
      onClose={() => setSelfNicknameOpen(false)}
      onSaved={handleSelfNicknameSaved}
    />}
    {editing&&<TeamProfileEditor profile={editing} onClose={()=>setEditing(undefined)} onUpdated={profile=>{
      setEditing(undefined);if(profile)setState(current=>current.page?{...current,page:{...current.page,team:{...current.page.team,name:profile.name,profileRevision:profile.profileRevision,canEditProfile:profile.canEditProfile,avatar:profile.avatar}}}:current)
      arkmeContactsTab.invalidateDirectoryCache();invalidateTeamMessages(accountKey, false, {kind:'team.profile.changed'})
    }}/>}
    {messageChannelOpen && <TeamMessageChannelDialog accountKey={accountKey} teamRef={page.team.teamRef} teamName={page.team.name}
      onClose={() => setMessageChannelOpen(false)} onChanged={() => { void load(undefined, true) }}
      onViewConversations={() => { setMessageChannelOpen(false); openTeamEntryMessages({kind:'team',teamRef:page.team.teamRef}) }} />}
    {teamMemoryOpen && <TeamMemoryDialog accountKey={accountKey} teamRef={page.team.teamRef} teamName={page.team.name}
      onClose={() => setTeamMemoryOpen(false)} />}

    {internalGroupOpen && <TeamInternalGroupDialog
      accountKey={accountKey}
      target={{ mode: 'create', teamJotmoId: page.team.jotmoId }}
      onCompleted={() => {
        void load(undefined, true)
        arkmeContactsTab.invalidateDirectoryCache()
        invalidateTeamMessages(accountKey, false, { kind: 'team.directory.changed' })
      }}
      onClose={() => setInternalGroupOpen(false)}
    />}
    {/* A fresh directory read may reseal the same team. Keep this open command scoped to its original reference. */}
    {memberAdditionRef && <TeamAddMembersDialog accountKey={accountKey} teamRef={memberAdditionRef} teamName={page.team.name} onChanged={() => { void load(undefined, true); arkmeContactsTab.invalidateDirectoryCache(); invalidateTeamMessages(accountKey, false, {kind:'team.directory.changed'}) }} onClose={() => setMemberAdditionRef(undefined)} />}
    {page.team.currentUserRole !== 'owner' && <div className="arkme-team-detail-footer">
      {confirmLeave ? <div className="team-confirm" role="alert">
        <p>{tr('退出后将无法查看或回复团队对话，并立即退出本团队所有内部群（重入不自动恢复）。确认退出？')}</p>
        <button disabled={!!removing} onClick={() => { void leaveTeam() }}>{tr('确认退出')}</button>
        <button disabled={!!removing} onClick={() => { setConfirmLeave(false) }}>{tr('取消')}</button>
      </div> : <button disabled={!!removing} onClick={() => { setConfirmLeave(true) }}>{tr('退出团队')}</button>}
    </div>}
  </section>
}
