import { arkmeChatDirectory } from './chat-directory-store.js'
import { arkmeSourceIdentityKey } from './source-identity.js'
import { computeDelegatedTeamGroupBadgeCount, readTeamDirectory, subscribeTeamDirectory } from './team-conversation-directory.js'

/** One native presentation consumer of the same snapshot used by the rail and rows. */
export function startArkmeDirectoryBadge(
  apply: (count: number) => Promise<boolean>,
  accountScope: string | undefined,
): () => void {
  let stopped = false
  let running = false
  let lastApplied: number | undefined
  let desired = 0
  const flush = async () => {
    if (running || stopped) return
    running = true
    try {
      while (!stopped && desired !== lastApplied) {
        const count = desired
        if (!await apply(count)) break
        lastApplied = count
      }
    } catch { /* Retry on the next directory change or window focus. */ }
    finally { running = false }
  }
  const update = () => {
    const snapshot = arkmeChatDirectory.getConversationSnapshot()
    if (accountScope !== undefined && snapshot.accountScope === accountScope) {
      const teamDir = readTeamDirectory(accountScope)
      const personalKeys = new Set(arkmeChatDirectory.getSnapshot().sources.map(arkmeSourceIdentityKey))
      desired = snapshot.badgeCount + computeDelegatedTeamGroupBadgeCount(teamDir.workspaceFolders, personalKeys)
    } else {
      desired = 0
    }
    void flush()
  }
  const unsubscribe = arkmeChatDirectory.subscribe(update)
  const unsubscribeTeam = subscribeTeamDirectory(update)
  const browserWindow = typeof window === 'undefined' ? undefined : window
  browserWindow?.addEventListener('focus', update)
  update()
  return () => {
    stopped = true
    unsubscribe()
    unsubscribeTeam()
    browserWindow?.removeEventListener('focus', update)
  }
}
