import {
  Component,
  useSyncExternalStore,
  type ErrorInfo,
  type ReactNode,
} from 'react'
import { arkmeTheme } from './arkme-theme.js'

export type ArkmeShellSlotName =
  | 'home.widgets'
  | 'nav.tabs'
  | 'message.actions'
  | 'composer.tools'
  | 'workspace.panels'
  | 'arkme.topic.actions'
  | 'arkme.send-to-self.entry'
  | 'arkme.directory.entry'

export interface ArkmeShellSlotEntry<P = Record<string, unknown>> {
  readonly id: string
  readonly slot: ArkmeShellSlotName
  readonly order?: number
  readonly title?: string
  readonly render: (props: P) => ReactNode
}

interface RegisteredEntry {
  readonly id: string
  readonly slot: ArkmeShellSlotName
  readonly order: number
  readonly title?: string
  readonly render: (props: Record<string, unknown>) => ReactNode
}

const EMPTY_LIST: readonly RegisteredEntry[] = Object.freeze([])

/**
 * Standalone, hot-reloadable UI extension slot registry owned by Arkme Shell.
 *
 * Unlike raw DSH Cordis boot bundles, every registered extension renders inside an
 * isolated React ErrorBoundary so a broken widget or tool can never crash or block
 * the Arkme desktop shell.
 */
export class ArkmeShellSlotRegistry {
  private readonly entries = new Map<string, RegisteredEntry>()
  private readonly cachedBySlot = new Map<ArkmeShellSlotName, readonly RegisteredEntry[]>()
  private readonly listeners = new Set<() => void>()
  private revision = 0

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  readonly getRevision = (): number => this.revision

  private emit(): void {
    this.revision += 1
    this.cachedBySlot.clear()
    for (const listener of this.listeners) listener()
  }

  register<P = Record<string, unknown>>(entry: ArkmeShellSlotEntry<P>): () => void {
    const id = entry.id.trim()
    if (id === '') throw new Error('Arkme shell extension id is required')
    const key = `${entry.slot}:${id}`
    const normalized: RegisteredEntry = {
      id,
      slot: entry.slot,
      order: entry.order ?? 100,
      ...(entry.title === undefined ? {} : { title: entry.title }),
      render: entry.render as (props: Record<string, unknown>) => ReactNode,
    }
    this.entries.set(key, normalized)
    this.emit()
    return () => {
      if (this.entries.get(key) === normalized) {
        this.entries.delete(key)
        this.emit()
      }
    }
  }

  unregister(slot: ArkmeShellSlotName, id: string): boolean {
    const key = `${slot}:${id.trim()}`
    if (!this.entries.delete(key)) return false
    this.emit()
    return true
  }

  list(slot: ArkmeShellSlotName): readonly RegisteredEntry[] {
    const cached = this.cachedBySlot.get(slot)
    if (cached !== undefined) return cached
    const matched = [...this.entries.values()]
      .filter(entry => entry.slot === slot)
      .sort((left, right) => left.order - right.order || left.id.localeCompare(right.id))
    const frozen = matched.length === 0 ? EMPTY_LIST : Object.freeze(matched)
    this.cachedBySlot.set(slot, frozen)
    return frozen
  }

  clear(): void {
    if (this.entries.size === 0) return
    this.entries.clear()
    this.emit()
  }
}

export const arkmeShellSlots = new ArkmeShellSlotRegistry()

interface BoundaryProps {
  extensionId: string
  title?: string
  children: ReactNode
}

interface BoundaryState {
  failed: boolean
  message: string
}

export class ArkmeSlotErrorBoundary extends Component<BoundaryProps, BoundaryState> {
  override state: BoundaryState = { failed: false, message: '' }

  static getDerivedStateFromError(error: unknown): BoundaryState {
    return {
      failed: true,
      message: error instanceof Error ? error.message : '扩展渲染异常',
    }
  }

  override componentDidCatch(_error: unknown, _info: ErrorInfo): void {
    // Error is intentionally contained inside the slot boundary so the host shell stays intact.
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children
    return <div
      role="status"
      data-arkme-slot-error={this.props.extensionId}
      style={{
        padding: '8px 12px',
        borderRadius: 10,
        border: `1px solid ${arkmeTheme.border}`,
        background: arkmeTheme.input,
        color: arkmeTheme.tertiary,
        fontSize: 12,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
      }}
    >
      <span>{`扩展「${this.props.title || this.props.extensionId}」渲染异常，已安全隔离`}</span>
      <button
        type="button"
        style={{
          border: `1px solid ${arkmeTheme.borderSoft}`,
          borderRadius: 6,
          background: arkmeTheme.elevated,
          color: arkmeTheme.secondary,
          padding: '2px 8px',
          fontSize: 11,
          cursor: 'pointer',
        }}
        onClick={() => { this.setState({ failed: false, message: '' }) }}
      >
        重试
      </button>
    </div>
  }
}

function ArkmeSlotItemRenderer({
  render,
  props,
}: {
  render: (props: Record<string, unknown>) => ReactNode
  props: Record<string, unknown>
}) {
  return <>{render(props)}</>
}

export function ArkmeShellSlotOutlet({
  slot,
  props = {},
  fallback = null,
  registry = arkmeShellSlots,
}: {
  slot: ArkmeShellSlotName
  props?: Record<string, unknown>
  fallback?: ReactNode
  registry?: ArkmeShellSlotRegistry
}) {
  useSyncExternalStore(
    registry.subscribe,
    registry.getRevision,
    registry.getRevision,
  )
  const items = registry.list(slot)
  if (items.length === 0) return <>{fallback}</>
  return <>
    {items.map(item => (
      <ArkmeSlotErrorBoundary
        key={`${item.slot}:${item.id}`}
        extensionId={item.id}
        {...(item.title === undefined ? {} : { title: item.title })}
      >
        <ArkmeSlotItemRenderer render={item.render} props={props} />
      </ArkmeSlotErrorBoundary>
    ))}
  </>
}

export function renderArkmeShellSlot(name: string, options?: unknown): ReactNode {
  const props = options && typeof options === 'object' && 'props' in options
    ? ((options as { props?: Record<string, unknown> }).props ?? {})
    : (options && typeof options === 'object' ? (options as Record<string, unknown>) : {})

  if (name === 'arkme.topic.actions' && typeof props.renderDefault === 'function') {
    const items = arkmeShellSlots.list('arkme.topic.actions')
    if (items.length === 0) return (props.renderDefault as () => ReactNode)()
    return <ArkmeShellSlotOutlet slot="arkme.topic.actions" props={props} />
  }
  if (name === 'arkme.send-to-self.entry' && typeof props.renderEntry === 'function') {
    const items = arkmeShellSlots.list('arkme.send-to-self.entry')
    if (items.length === 0) return (props.renderEntry as () => ReactNode)()
    return <ArkmeShellSlotOutlet slot="arkme.send-to-self.entry" props={props} />
  }
  const slotNames: ReadonlySet<string> = new Set([
    'home.widgets', 'nav.tabs', 'message.actions', 'composer.tools',
    'workspace.panels', 'arkme.topic.actions', 'arkme.send-to-self.entry', 'arkme.directory.entry',
  ])
  if (!slotNames.has(name)) return null
  return <ArkmeShellSlotOutlet slot={name as ArkmeShellSlotName} props={props} />
}

export interface ArkmeShellExtensionsWindowBridge {
  readonly version: 1
  readonly slots: readonly ArkmeShellSlotName[]
  register: typeof arkmeShellSlots.register
  unregister: typeof arkmeShellSlots.unregister
  list: (slot: ArkmeShellSlotName) => readonly { id: string; slot: ArkmeShellSlotName; order: number; title?: string }[]
}

export function installArkmeShellExtensionsBridge(win: Window | undefined = typeof window === 'undefined' ? undefined : window): void {
  if (!win) return
  const api: ArkmeShellExtensionsWindowBridge = Object.freeze({
    version: 1,
    slots: Object.freeze([
      'home.widgets',
      'nav.tabs',
      'message.actions',
      'composer.tools',
      'workspace.panels',
      'arkme.topic.actions',
      'arkme.send-to-self.entry',
      'arkme.directory.entry',
    ] as const),
    register: <P = Record<string, unknown>>(entry: ArkmeShellSlotEntry<P>) => arkmeShellSlots.register(entry),
    unregister: (slot: ArkmeShellSlotName, id: string) => arkmeShellSlots.unregister(slot, id),
    list: (slot: ArkmeShellSlotName) => arkmeShellSlots.list(slot).map(({ id, slot: s, order, title }) => ({
      id,
      slot: s,
      order,
      ...(title === undefined ? {} : { title }),
    })),
  })
  Object.defineProperty(win, 'arkmeShellExtensions', {
    value: api,
    configurable: true,
    enumerable: true,
    writable: false,
  })
}
