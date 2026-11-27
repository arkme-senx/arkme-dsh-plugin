// PARITY_SPEC: docs/feature-parity/sticker-p1-ux-closure.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { useSyncExternalStore } from 'react'
import type { StickerWorkshopStarterContext } from '../sticker-pack-contract.js'

export const ARKME_STICKER_WORKSHOP_JOB_COMPLETED_EVENT = 'arkme:sticker-workshop-job-completed'

export interface StickerWorkshopJobCompletedDetail {
  jobUid: string
  packId: string
  version?: string
  /** Internal marker set when dispatched via arkmeStickerPackStore to avoid duplicate refreshes. */
  fromStore?: boolean
}

export interface ArkmeStickerPackDetailTarget {
  packId: string
  packVersion?: string
}

export interface ArkmeStickerPackStoreSnapshot {
  subscriptionsRevision: number
  favoritesRevision: number
  authorPacksRevision: number
  workshopContext: StickerWorkshopStarterContext | undefined
  marketOpen: boolean
  detailTarget: ArkmeStickerPackDetailTarget | undefined
}

class ArkmeStickerPackStore {
  private state: ArkmeStickerPackStoreSnapshot = {
    subscriptionsRevision: 0,
    favoritesRevision: 0,
    authorPacksRevision: 0,
    workshopContext: undefined,
    marketOpen: false,
    detailTarget: undefined,
  }
  private readonly listeners = new Set<() => void>()
  private readonly completedWorkshopJobKeys = new Set<string>()

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  readonly getSnapshot = (): ArkmeStickerPackStoreSnapshot => this.state

  private emit(next: ArkmeStickerPackStoreSnapshot): void {
    this.state = next
    for (const listener of this.listeners) listener()
  }

  notifySubscriptionsChanged(): void {
    this.emit({
      ...this.state,
      subscriptionsRevision: this.state.subscriptionsRevision + 1,
    })
  }

  notifyFavoritesChanged(): void {
    this.emit({
      ...this.state,
      favoritesRevision: this.state.favoritesRevision + 1,
    })
  }

  notifyAuthorPacksChanged(): void {
    this.emit({
      ...this.state,
      authorPacksRevision: this.state.authorPacksRevision + 1,
    })
  }

  notifyWorkshopJobCompleted(detail: Omit<StickerWorkshopJobCompletedDetail, 'fromStore'>): boolean {
    const jobUid = detail.jobUid.trim()
    const packId = detail.packId.trim()
    const version = detail.version?.trim() ?? ''
    if (jobUid === '' || packId === '') return false
    const key = `${jobUid}::${packId}::${version}`
    if (this.completedWorkshopJobKeys.has(key)) return false
    if (this.completedWorkshopJobKeys.size >= 256) {
      const oldest = this.completedWorkshopJobKeys.values().next().value
      if (oldest !== undefined) this.completedWorkshopJobKeys.delete(oldest)
    }
    this.completedWorkshopJobKeys.add(key)
    this.emit({
      ...this.state,
      subscriptionsRevision: this.state.subscriptionsRevision + 1,
      authorPacksRevision: this.state.authorPacksRevision + 1,
    })
    if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
      window.dispatchEvent(new CustomEvent<StickerWorkshopJobCompletedDetail>(
        ARKME_STICKER_WORKSHOP_JOB_COMPLETED_EVENT,
        {
          detail: {
            jobUid,
            packId,
            ...(version === '' ? {} : { version }),
            fromStore: true,
          },
        },
      ))
    }
    return true
  }

  openWorkshop(context: StickerWorkshopStarterContext): void {
    this.emit({
      ...this.state,
      workshopContext: context,
    })
  }

  closeWorkshop(): void {
    if (this.state.workshopContext === undefined) return
    this.emit({
      ...this.state,
      workshopContext: undefined,
    })
  }

  openMarket(): void {
    if (this.state.marketOpen) return
    this.emit({ ...this.state, marketOpen: true })
  }

  closeMarket(): void {
    if (!this.state.marketOpen) return
    this.emit({ ...this.state, marketOpen: false })
  }

  openDetail(packId: string, packVersion?: string): void {
    const cleanId = packId.trim()
    if (cleanId === '') return
    const cleanVersion = packVersion?.trim()
    this.emit({
      ...this.state,
      detailTarget: {
        packId: cleanId,
        ...(cleanVersion ? { packVersion: cleanVersion } : {}),
      },
    })
  }

  closeDetail(): void {
    if (this.state.detailTarget === undefined) return
    this.emit({ ...this.state, detailTarget: undefined })
  }

  reset(): void {
    this.completedWorkshopJobKeys.clear()
    this.emit({
      subscriptionsRevision: 0,
      favoritesRevision: 0,
      authorPacksRevision: 0,
      workshopContext: undefined,
      marketOpen: false,
      detailTarget: undefined,
    })
  }
}

export const arkmeStickerPackStore = new ArkmeStickerPackStore()

export function useArkmeStickerPackStore(): ArkmeStickerPackStoreSnapshot {
  return useSyncExternalStore(
    arkmeStickerPackStore.subscribe,
    arkmeStickerPackStore.getSnapshot,
    arkmeStickerPackStore.getSnapshot,
  )
}
