// PARITY_SPEC: docs/feature-parity/unified-market-desktop.md (跨端对齐必读：桌面端统一市集小程序正在使用人员名单弹窗)
import { useCallback, useEffect, useRef, useState } from 'react'
import { Users } from '@phosphor-icons/react/dist/icons/Users'
import { X } from '@phosphor-icons/react/dist/icons/X'
import type { ArkmeMiniAppInstallerItem, ArkmeMiniAppInstallersPage } from '../extensions/types.js'
import { ArkmeUserAvatar } from './ArkmeAvatar.js'
import { callArkme } from './api.js'
import { arkmeTheme } from './arkme-theme.js'
import { formatMarketplaceDate } from './ArkmeExtensionDetailModal.js'
import { tr, useArkmeLocale } from './locale.js'

export interface ArkmeMiniAppPeopleTarget {
  extensionId: string
  name: string
  initialCount?: number
}

function resolveInstallerDisplayName(user: ArkmeMiniAppInstallerItem): string {
  const nick = (user.nick_name ?? '').trim()
  if (nick !== '') return nick
  const handle = (user.jotmo_id ?? '').trim()
  if (handle !== '') return handle
  return tr('即我用户')
}

export function ArkmeMiniAppPeopleModal({
  target,
  onClose,
}: {
  target: ArkmeMiniAppPeopleTarget
  onClose(): void
}) {
  useArkmeLocale()
  const [items, setItems] = useState<ArkmeMiniAppInstallerItem[]>([])
  const [total, setTotal] = useState<number>(Math.max(0, target.initialCount ?? 0))
  const [nextCursor, setNextCursor] = useState<string>('')
  const [hasMore, setHasMore] = useState(false)
  const [incompleteCursor, setIncompleteCursor] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [loadMoreError, setLoadMoreError] = useState('')
  const abortRef = useRef<AbortController | undefined>(undefined)

  const loadPage = useCallback(async (cursor?: string) => {
    const isMore = Boolean(cursor && cursor.trim() !== '')
    if (!isMore) {
      abortRef.current?.abort()
    }
    const controller = new AbortController()
    abortRef.current = controller
    if (isMore) {
      setLoadingMore(true)
      setLoadMoreError('')
    } else {
      setLoading(true)
      setError('')
      setLoadMoreError('')
      setIncompleteCursor(false)
    }
    try {
      const page = await callArkme<ArkmeMiniAppInstallersPage>(
        'miniapps.installers.list',
        {
          extensionId: target.extensionId,
          limit: 20,
          ...(isMore && cursor ? { cursor } : {}),
        },
        controller.signal,
      )
      if (controller.signal.aborted) return
      const rows = Array.isArray(page?.items) ? page.items : []
      if (typeof page?.total_installers === 'number' && Number.isFinite(page.total_installers)) {
        setTotal(Math.max(0, Math.trunc(page.total_installers)))
      }
      setItems(prev => {
        if (!isMore) return rows
        const seen = new Set(prev.map(r => r.user_id))
        const merged = [...prev]
        for (const row of rows) {
          if (!seen.has(row.user_id)) {
            seen.add(row.user_id)
            merged.push(row)
          }
        }
        return merged
      })
      const nc = typeof page?.next_cursor === 'string' ? page.next_cursor.trim() : ''
      const missingCursor = page?.has_more === true && nc === ''
      setNextCursor(nc)
      setHasMore(page?.has_more === true && nc !== '')
      setIncompleteCursor(missingCursor)
      setError('')
      setLoadMoreError('')
    } catch (caught) {
      if (controller.signal.aborted) return
      const msg = caught instanceof Error && caught.message.trim() !== '' ? caught.message : tr('加载名单失败，请重试')
      if (isMore) {
        setLoadMoreError(msg)
      } else {
        setError(msg)
      }
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false)
        setLoadingMore(false)
      }
    }
  }, [target.extensionId])

  useEffect(() => {
    setItems([])
    setTotal(Math.max(0, target.initialCount ?? 0))
    setNextCursor('')
    setHasMore(false)
    setIncompleteCursor(false)
    setLoadMoreError('')
    void loadPage()
    return () => { abortRef.current?.abort() }
  }, [loadPage, target.initialCount])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => { document.removeEventListener('keydown', onKeyDown, true) }
  }, [onClose])

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={tr('正在使用的人')}
      data-miniapp-people-modal={target.extensionId}
      onClick={onClose}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 1300,
        background: 'rgba(15, 23, 42, 0.42)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
      }}
    >
      <div
        onClick={e => e.stopPropagation()}
        style={{
          width: 'min(420px, 100%)',
          maxHeight: 'min(560px, 82vh)',
          borderRadius: 16,
          background: arkmeTheme.layer3,
          border: `1px solid ${arkmeTheme.border}`,
          boxShadow: '0 18px 48px rgba(0, 0, 0, 0.22)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            padding: '14px 16px',
            borderBottom: `1px solid ${arkmeTheme.border}`,
          }}
        >
          <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
            <div style={{ fontSize: 15, fontWeight: 600, color: arkmeTheme.text }}>
              {tr('正在使用的人')}
              {total > 0 ? `（${total}）` : ''}
            </div>
            <div
              style={{
                fontSize: 12,
                color: arkmeTheme.secondary,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={target.name}
            >
              {target.name}
            </div>
          </div>
          <button
            type="button"
            aria-label={tr('关闭')}
            data-miniapp-people-close="true"
            onClick={onClose}
            style={{
              width: 28,
              height: 28,
              borderRadius: 8,
              border: 0,
              background: 'transparent',
              color: arkmeTheme.secondary,
              display: 'grid',
              placeItems: 'center',
              cursor: 'pointer',
              padding: 0,
              flex: 'none',
            }}
          >
            <X size={16} weight="bold" />
          </button>
        </div>

        <div style={{ flex: 1, overflowY: 'auto', padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: 6 }}>
          {loading && items.length === 0 && (
            <div style={{ padding: '28px 12px', textAlign: 'center', fontSize: 13, color: arkmeTheme.secondary }}>
              {tr('正在加载名单…')}
            </div>
          )}

          {!loading && error !== '' && items.length === 0 && (
            <div style={{ padding: '24px 12px', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
              <div style={{ fontSize: 13, color: arkmeTheme.danger }}>{error}</div>
              <button
                type="button"
                onClick={() => { void loadPage() }}
                style={{
                  height: 30,
                  padding: '0 12px',
                  borderRadius: 8,
                  border: `1px solid ${arkmeTheme.border}`,
                  background: arkmeTheme.subtle,
                  color: arkmeTheme.text,
                  font: 'inherit',
                  fontSize: 12,
                  cursor: 'pointer',
                }}
              >
                {tr('重试')}
              </button>
            </div>
          )}

          {!loading && error === '' && items.length === 0 && (
            <div style={{ padding: '32px 12px', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, color: arkmeTheme.tertiary }}>
              <Users size={24} />
              <div style={{ fontSize: 13 }}>{tr('暂无公开在用用户')}</div>
            </div>
          )}

          {items.map(user => {
            const displayName = resolveInstallerDisplayName(user)
            const handle = (user.jotmo_id ?? '').trim()
            const dateText = user.installed_at ? formatMarketplaceDate(user.installed_at) : ''
            return (
              <div
                key={user.user_id}
                data-miniapp-people-row={String(user.user_id)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '8px 10px',
                  borderRadius: 10,
                  background: arkmeTheme.layer1,
                }}
              >
                <ArkmeUserAvatar avatarRef={user.head_img?.trim() || undefined} size={34} label={displayName} lazy />
                <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <div
                    style={{
                      fontSize: 13.5,
                      fontWeight: 600,
                      color: arkmeTheme.text,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {displayName}
                  </div>
                  {handle !== '' && (
                    <div
                      style={{
                        fontSize: 11.5,
                        color: arkmeTheme.tertiary,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      @{handle}
                    </div>
                  )}
                </div>
                {dateText !== '' && (
                  <span style={{ fontSize: 11.5, color: arkmeTheme.tertiary, whiteSpace: 'nowrap', flex: 'none' }}>
                    {dateText}
                  </span>
                )}
              </div>
            )
          })}

          {loadMoreError !== '' && error === '' && (
            <div
              data-miniapp-people-load-more-error="true"
              style={{
                paddingTop: 6,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <div style={{ fontSize: 12, color: arkmeTheme.danger }}>{loadMoreError}</div>
              {hasMore && (
                <button
                  type="button"
                  data-miniapp-people-retry-more="true"
                  disabled={loadingMore}
                  onClick={() => { void loadPage(nextCursor) }}
                  style={{
                    height: 28,
                    padding: '0 12px',
                    borderRadius: 999,
                    border: `1px solid ${arkmeTheme.border}`,
                    background: arkmeTheme.subtle,
                    color: arkmeTheme.text,
                    font: 'inherit',
                    fontSize: 12,
                    cursor: loadingMore ? 'wait' : 'pointer',
                  }}
                >
                  {loadingMore ? tr('加载中…') : tr('重试加载更多')}
                </button>
              )}
            </div>
          )}

          {hasMore && loadMoreError === '' && (
            <div style={{ paddingTop: 6, textAlign: 'center' }}>
              <button
                type="button"
                data-miniapp-people-load-more="true"
                disabled={loadingMore}
                onClick={() => { void loadPage(nextCursor) }}
                style={{
                  height: 30,
                  padding: '0 14px',
                  borderRadius: 999,
                  border: `1px solid ${arkmeTheme.border}`,
                  background: arkmeTheme.subtle,
                  color: arkmeTheme.text,
                  font: 'inherit',
                  fontSize: 12,
                  cursor: loadingMore ? 'wait' : 'pointer',
                }}
              >
                {loadingMore ? tr('加载中…') : tr('加载更多')}
              </button>
            </div>
          )}

          {incompleteCursor && (
            <div
              data-miniapp-people-incomplete="true"
              style={{ paddingTop: 6, textAlign: 'center', fontSize: 12, color: arkmeTheme.tertiary }}
            >
              {tr('其余名单暂时无法加载，请稍后重试')}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
