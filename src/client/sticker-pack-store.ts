import { useSyncExternalStore } from 'react'
import type { StickerWorkshopStarterContext } from '../sticker-pack-contract.js'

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
