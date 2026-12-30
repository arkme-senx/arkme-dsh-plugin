// PARITY_SPEC: docs/feature-parity/unified-forward-target-directory.md (跨端对齐必读：统一转发目标目录、个人 Bot 规则与防漂移红线)
import { useState, useSyncExternalStore } from 'react'
import type { ArkmeSourceItem } from '../types.js'
import { useForwardTargetDirectory } from './forward-target-directory.js'
import { arkmeChatDirectory } from './chat-directory-store.js'
import { readTeamDirectory, subscribeTeamDirectory, refreshTeamDirectory } from './team-conversation-directory.js'
import { useTeamDirectoryPreferences } from './team-directory-preferences.js'
import { arkmeComposerDraftStore } from './composer-draft-store.js'
import { withConversationDraftActivity } from './conversation-draft-preview.js'
import { readPrivateInteractionDirectory, subscribePrivateInteractionDirectory } from './use-private-interaction-directory.js'
import { mergePrivateInteractionSources } from './private-interaction-directory.js'
import { botDirectoryPreferenceKey, readBotDirectoryPreferences } from './bot-directory-preferences.js'
import {
  arkmeBotAllowsForward,
  botForwardActivityAtMillis,
  projectUnifiedForwardTargets,
  type ForwardTargetCapabilities,
  type ForwardTargetRow,
} from './unified-forward-targets.js'
import { arkmeSourceIdentityKey } from './source-identity.js'

export function useUnifiedForwardDirectory(accountKey: string, capabilities: ForwardTargetCapabilities = {}) {
  const allowSelfAndTopics = capabilities.allowSelfAndTopics !== false
  const allowTeamConversations = capabilities.allowTeamConversations !== false
  const allowBots = capabilities.allowBots !== false
  const [refreshRevision, setRefreshRevision] = useState(0)
  const native = useForwardTargetDirectory(accountKey, true, refreshRevision)
  const rawDirectory = useSyncExternalStore(arkmeChatDirectory.subscribe, arkmeChatDirectory.getSnapshot)
  const directory = useSyncExternalStore(arkmeChatDirectory.subscribe, arkmeChatDirectory.getConversationSnapshot)
  const teams = useSyncExternalStore(subscribeTeamDirectory, () => readTeamDirectory(accountKey))
  const preferences = useTeamDirectoryPreferences(accountKey)
  useSyncExternalStore(arkmeComposerDraftStore.subscribe, arkmeComposerDraftStore.getRevision)
  const interactions = useSyncExternalStore(subscribePrivateInteractionDirectory, () => readPrivateInteractionDirectory(accountKey))
  const accountMatches = directory.accountScope === accountKey
  const parsedUserId = Number(accountKey.slice(accountKey.lastIndexOf(':') + 1))
  const userId = Number.isSafeInteger(parsedUserId) && parsedUserId > 0 ? parsedUserId : undefined
  const hiddenSources = new Set(directory.visibility.filter(item => item.hidden && item.entryKind !== 'bot').map(item => item.entryRef))
  const hiddenBots = new Set(directory.visibility.filter(item => item.hidden && item.entryKind === 'bot').map(item => item.entryRef))
  const rawPrivateSourcesByKey = new Map<string, ArkmeSourceItem>()
  if (accountMatches) {
    for (const source of rawDirectory.sources) {
      if (source.kind === 'private_chat' && source.sourceKey !== undefined && source.sourceKey.trim() !== '') {
        rawPrivateSourcesByKey.set(source.sourceKey.trim(), source)
      }
    }
  }
  const botPinnedKeys = new Set([
    ...(accountMatches ? rawDirectory.projection?.botPinnedKeys ?? [] : []),
    ...readBotDirectoryPreferences(userId).pinnedKeys,
  ])
  const allBotChatKeys = new Set(
    accountMatches
      ? directory.directory.bots.flatMap(bot => (
          bot.conversationProjection === 'chat' && typeof bot.chatSourceKey === 'string' && bot.chatSourceKey.trim() !== ''
            ? [bot.chatSourceKey.trim()]
            : []
        ))
      : [],
  )
  const allForwardableBots = accountMatches && allowBots
    ? directory.directory.bots.filter(arkmeBotAllowsForward).map(bot => {
        const matchedSource = rawPrivateSourcesByKey.get(bot.chatSourceKey!.trim())
        return {
          bot,
          ...(matchedSource === undefined ? {} : { source: matchedSource }),
          pinned: botPinnedKeys.has(botDirectoryPreferenceKey(bot)),
          activeAtMillis: botForwardActivityAtMillis(bot),
        }
      })
    : []
  const excluded = new Set([
    ...directory.directory.sources.filter(source => hiddenSources.has(source.sourceRef)).map(arkmeSourceIdentityKey),
    ...allBotChatKeys,
  ])
  // Cached/older directory pages may not carry visibility metadata yet. Keep
  // their readable targets while honoring every explicit dismissal and Bot row.
  const sources = accountMatches ? directory.directory.sources.filter(source =>
    (source.kind === 'private_chat' || source.kind === 'group_chat')
    && !hiddenSources.has(source.sourceRef)
    && !allBotChatKeys.has(arkmeSourceIdentityKey(source))) : native.chats
  const ordinary = withConversationDraftActivity(mergePrivateInteractionSources(sources, interactions.rows, excluded)
    .map(source => ({ source, pinned: source.isPinned === true, activeAtMillis: source.activeAtMillis })),
    arkmeComposerDraftStore, userId)
  const visibleBots = allForwardableBots.filter(item => !hiddenBots.has(item.bot.botRef))
  const searchableHiddenRows: ForwardTargetRow[] = allForwardableBots
    .filter(item => hiddenBots.has(item.bot.botRef))
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.activeAtMillis - a.activeAtMillis)
    .map(item => ({
      kind: 'target',
      target: { kind: 'bot', bot: item.bot, ...(item.source === undefined ? {} : { source: item.source }) },
      pinned: item.pinned,
      activeAtMillis: item.activeAtMillis,
    }))
  // The second column keeps the personal directory as a separate entry above conversations.
  const rows = projectUnifiedForwardTargets(
    ordinary,
    allowTeamConversations ? teams.items : [],
    preferences,
    teams.hasLoaded && !teams.hasMore && !teams.error && !teams.foldersError,
    allowTeamConversations ? teams.workspaceFolders : [],
    visibleBots,
    capabilities,
  )
  if (allowSelfAndTopics && native.self) {
    rows.unshift({ kind: 'target', target: { kind: 'source', source: native.self },
      pinned: native.self.isPinned === true, activeAtMillis: native.self.activeAtMillis })
  }
  return {
    rows,
    searchableHiddenRows,
    preferences,
    loading: native.loading || (allowTeamConversations && teams.loading),
    hasMore: allowTeamConversations && teams.hasMore,
    workspaceSupported: allowTeamConversations && teams.workspaceSupported === true,
    conversations: allowTeamConversations ? teams.items : [],
    error: [native.error, ...(allowTeamConversations ? [teams.error, teams.foldersError] : [])].filter(Boolean).join('；'),
    refresh: async (more = false, retry = false) => {
      if (retry) setRefreshRevision(value => value + 1)
      await Promise.all([
        ...(more ? [] : [arkmeChatDirectory.refreshRoot({ silent: true, force: retry })]),
        ...(allowTeamConversations ? [refreshTeamDirectory(accountKey, more)] : []),
      ])
    },
  }
}
