import { useSyncExternalStore } from 'react'
import type { StickerWorkshopStarterContext } from '../sticker-pack-contract.js'

export interface ArkmeStickerPackStoreSnapshot {
  subscriptionsRevision: number
  favoritesRevision: number
  workshopContext: StickerWorkshopStarterContext | undefined
  marketOpen: boolean
}

class ArkmeStickerPackStore {
  private state: ArkmeStickerPackStoreSnapshot = {
    subscriptionsRevision: 0,
    favoritesRevision: 0,
    workshopContext: undefined,
    marketOpen: false,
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

  reset(): void {
    this.emit({
      subscriptionsRevision: 0,
      favoritesRevision: 0,
      workshopContext: undefined,
      marketOpen: false,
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
