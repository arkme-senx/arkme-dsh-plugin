// PARITY_SPEC: docs/feature-parity/miniapp-desktop-window.md
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { ArkmeMiniAppWindow } from './ArkmeMiniAppWindow.js'
import { installArkmeRedesignStyles } from './redesign/styles.js'

/** Replace the Harness shell in detached miniapp windows so the player owns the entire viewport. */
export function registerMiniAppWindowRoot(ctx: Pick<ClientContext, 'effect' | 'slots'>): void {
  ctx.effect(installArkmeRedesignStyles, 'dsh-arkme: miniapp window styles')
  ctx.slots.register({ name: 'root', priority: -100 }, ArkmeMiniAppWindow)
}
