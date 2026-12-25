import { afterEach, expect, it, vi } from 'vitest'
import { runArkmeBrowserMediaSlot, runArkmeBrowserRequest as run } from '../src/sdk/browser-request-admission.js'

afterEach(() => vi.unstubAllGlobals())
function browser() {
  const root: any = { location: { protocol: 'http:', origin: 'http://localhost:1234' } }
  root.parent = root
  vi.stubGlobal('window', root)
  return root
}
it('keeps SDK calls usable in non-browser hosts with a partial window shim', async () => {
  vi.stubGlobal('window', {})
  const work = vi.fn(async () => 'ok')
  await expect(run('files.send', undefined, work)).resolves.toBe('ok')
  expect(work).toHaveBeenCalledOnce()
})
it('reserves delivery capacity and admits it before queued reads across same-origin frames', async () => {
  const root = browser(), releases: Array<() => void> = [], entered: string[] = []
  const read = (label: string) => async () => { entered.push(label); await new Promise<void>(r => releases.push(r)); return label }
  const controller = new AbortController()
  const ordinary = Array.from({ length: 5 }, (_, i) => run('source.timeline', controller.signal, read(`read-${i}`)))
  const results = Promise.allSettled(ordinary)
  await vi.waitFor(() => expect(entered).toHaveLength(4))
  vi.stubGlobal('window', { location: root.location, parent: root })
  const delivery = [run('files.send', controller.signal, read('send')), run('files.send.tasks', controller.signal, read('receipt'))]
  await vi.waitFor(() => expect(entered).toEqual(['read-0', 'read-1', 'read-2', 'read-3', 'send']))
  releases[0]!()
  await vi.waitFor(() => expect(entered.at(-1)).toBe('receipt'))
  controller.abort(); releases.forEach(r => r())
  await Promise.allSettled(delivery); await results
  expect(entered).toHaveLength(6)
  expect(await run('source.timeline', undefined, async () => 'released')).toBe('released')
})
it('holds a slot until the complete response is consumed and never retries a write', async () => {
  browser()
  const release: Array<() => void> = [], calls: number[] = []
  const active = Array.from({ length: 4 }, (_, i) => run('sources.list', undefined, async () => {
    calls.push(i); await new Promise<void>(r => release.push(r)); return i
  }))
  await vi.waitFor(() => expect(calls).toHaveLength(4))
  const next = run('source.timeline', undefined, async () => { calls.push(4); return 4 })
  await Promise.resolve(); expect(calls).toHaveLength(4)
  release[0]!(); expect(await next).toBe(4)
  release.forEach(r => r()); await Promise.all(active)
  const failed = vi.fn(async () => { throw new Error('unknown write outcome') })
  await expect(run('files.send', undefined, failed)).rejects.toThrow('unknown write outcome')
  expect(failed).toHaveBeenCalledOnce()
})
it('admits archive writes in the reserved write lane even while all 4 read/image slots are busy', async () => {
  browser()
  const releases: Array<() => void> = [], entered: string[] = []
  const work = (label: string) => async () => { entered.push(label); await new Promise<void>(r => releases.push(r)); return label }
  const reads = Array.from({ length: 4 }, (_, i) => run('source.timeline', undefined, work(`read-${i}`)))
  await vi.waitFor(() => expect(entered).toHaveLength(4))
  const archiveOp = run('archives.records.archive', undefined, async () => { entered.push('archive-record'); return 'ok' })
  await expect(archiveOp).resolves.toBe('ok')
  const unarchiveOp = run('archives.records.unarchive', undefined, async () => { entered.push('unarchive-record'); return 'ok' })
  await expect(unarchiveOp).resolves.toBe('ok')
  const topicArchiveOp = run('archives.set', undefined, async () => { entered.push('archive-topic'); return 'ok' })
  await expect(topicArchiveOp).resolves.toBe('ok')
  expect(entered).toEqual(['read-0', 'read-1', 'read-2', 'read-3', 'archive-record', 'unarchive-record', 'archive-topic'])
  releases.forEach(r => r())
  await Promise.all(reads)
})
it('routes local SQLite/metadata fast operations to the reserved write lane without starving behind 4 slow image reads', async () => {
  browser()
  const releases: Array<() => void> = [], entered: string[] = []
  let inFlight = 0
  let maxInFlight = 0
  const slowRead = (label: string) => async () => {
    inFlight += 1
    maxInFlight = Math.max(maxInFlight, inFlight)
    entered.push(label)
    await new Promise<void>(r => releases.push(r))
    inFlight -= 1
    return label
  }
  const slowImages = Array.from({ length: 4 }, (_, i) => run('media.avatar.read', undefined, slowRead(`img-${i}`)))
  await vi.waitFor(() => expect(entered).toHaveLength(4))
  // Queue a 5th ordinary read that MUST wait behind the 4 slow image reads.
  const queuedOrdinary = run('source.timeline', undefined, async () => { entered.push('queued-read'); return 'queued' })
  await Promise.resolve()
  expect(entered).toEqual(['img-0', 'img-1', 'img-2', 'img-3'])
  // Local fast operations bypass the saturated 4-slot read/image pool immediately while respecting maxConcurrent: 5.
  for (const op of ['directory.preferences.read', 'directory.preferences.migrate', 'directory.preferences.set', 'conversation.viewport.read', 'provider.instance']) {
    const result = await run(op, undefined, async () => {
      inFlight += 1
      maxInFlight = Math.max(maxInFlight, inFlight)
      entered.push(op)
      inFlight -= 1
      return op
    })
    expect(result).toBe(op)
  }
  expect(maxInFlight).toBe(5)
  expect(entered).toEqual([
    'img-0', 'img-1', 'img-2', 'img-3',
    'directory.preferences.read', 'directory.preferences.migrate', 'directory.preferences.set',
    'conversation.viewport.read', 'provider.instance',
  ])
  releases.forEach(r => r())
  await Promise.all([...slowImages, queuedOrdinary])
  expect(entered.at(-1)).toBe('queued-read')
})
it('caps image reads at 2 slots so slow avatars cannot starve interactive world previews or writes', async () => {
  browser()
  const releases: Array<() => void> = [], entered: string[] = []
  const work = (label: string) => async () => { entered.push(label); await new Promise<void>(r => releases.push(r)); return label }
  const images = Array.from({ length: 5 }, (_, i) => run('image.read', undefined, work(`img-${i}`)))
  await vi.waitFor(() => expect(entered).toEqual(['img-0', 'img-1']))

  const previews = [
    run('world.record.previews', undefined, work('preview-0')),
    run('world.record.previews', undefined, work('preview-1')),
    run('world.record.previews', undefined, work('preview-2')),
  ]
  await vi.waitFor(() => expect(entered).toEqual(['img-0', 'img-1', 'preview-0', 'preview-1']))

  const writeOp = run('files.send', undefined, async () => { entered.push('send'); return 'sent' })
  await expect(writeOp).resolves.toBe('sent')
  expect(entered).toEqual(['img-0', 'img-1', 'preview-0', 'preview-1', 'send'])

  // Releasing one slot must admit queued interactive preview-2 ahead of queued img-2..img-4.
  releases.shift()!()
  await vi.waitFor(() => expect(entered.at(-1)).toBe('preview-2'))

  await vi.waitFor(() => {
    while (releases.length > 0) releases.shift()!()
    expect(entered).toHaveLength(9)
  })
  while (releases.length > 0) releases.shift()!()
  await Promise.all([...images, ...previews])
})

it('admits foreground localFast cacheOnly timeline reads immediately and caps team avatar batches at 2 image slots', async () => {
  browser()
  const releases: Array<() => void> = [], entered: string[] = []
  const work = (label: string) => async () => { entered.push(label); await new Promise<void>(r => releases.push(r)); return label }

  const teamAvatars = Array.from({ length: 4 }, (_, i) => run('team.app.image-cache.batch', undefined, work(`avatar-${i}`)))
  await vi.waitFor(() => expect(entered).toEqual(['avatar-0', 'avatar-1']))

  const remoteReads = [
    run('team.app.workspace', undefined, work('workspace-0')),
    run('team.app.sources.cards', undefined, work('cards-0')),
  ]
  await vi.waitFor(() => expect(entered).toEqual(['avatar-0', 'avatar-1', 'workspace-0', 'cards-0']))

  // All 4 interactive/image slots are now saturated; foreground cacheOnly reads still bypass immediately via localFast.
  await expect(run('team.app.timeline', undefined, async () => { entered.push('dm-cache'); return 'dm' }, { localFast: true })).resolves.toBe('dm')
  await expect(run('source.timeline', undefined, async () => { entered.push('group-cache'); return 'group' }, { localFast: true })).resolves.toBe('group')
  expect(entered).toEqual(['avatar-0', 'avatar-1', 'workspace-0', 'cards-0', 'dm-cache', 'group-cache'])

  while (releases.length > 0) releases.shift()!()
  await vi.waitFor(() => {
    while (releases.length > 0) releases.shift()!()
    expect(entered).toHaveLength(8)
  })
  await Promise.all([...teamAvatars, ...remoteReads])
})

it('admits source.message-extension.extend immediately through the reserved write lane when read and image slots are saturated', async () => {
  browser()
  const releases: Array<() => void> = [], entered: string[] = []
  const work = (label: string) => async () => { entered.push(label); await new Promise<void>(r => releases.push(r)); return label }

  const images = Array.from({ length: 3 }, (_, i) => run('image.read', undefined, work(`img-${i}`)))
  const reads = Array.from({ length: 3 }, (_, i) => run('world.record.previews', undefined, work(`preview-${i}`)))
  await vi.waitFor(() => expect(entered).toEqual(['img-0', 'img-1', 'preview-0', 'preview-1']))

  const extendOp = run('source.message-extension.extend', undefined, async () => { entered.push('extend'); return 'extended' })
  await expect(extendOp).resolves.toBe('extended')
  expect(entered).toEqual(['img-0', 'img-1', 'preview-0', 'preview-1', 'extend'])

  while (releases.length > 0) releases.shift()!()
  await vi.waitFor(() => {
    while (releases.length > 0) releases.shift()!()
    expect(entered).toHaveLength(7)
  })
  await Promise.all([...images, ...reads])
})

it('shares the 2-slot image lane and 4-slot oss budget across media.asset.read <img> slots and image.read without starving sends or localFast', async () => {
  browser()
  const releases: Array<() => void> = [], entered: string[] = []
  const work = (label: string) => async () => { entered.push(label); await new Promise<void>(r => releases.push(r)); return label }

  const mediaSlots = [
    runArkmeBrowserMediaSlot(undefined, work('img-dom-0')),
    run('image.read', undefined, work('avatar-0')),
    runArkmeBrowserMediaSlot(undefined, work('img-dom-1')),
  ]
  await vi.waitFor(() => expect(entered).toEqual(['img-dom-0', 'avatar-0']))

  const reads = [
    run('world.record.previews', undefined, work('preview-0')),
    run('source.timeline', undefined, work('timeline-0')),
    run('sources.list', undefined, work('list-0')),
  ]
  await vi.waitFor(() => expect(entered).toEqual(['img-dom-0', 'avatar-0', 'preview-0', 'timeline-0']))

  // Slot 5 stays reserved for sends and local-fast SQLite reads even when media slots + interactive reads saturate all 4 oss slots.
  await expect(run('source.send-text', undefined, async () => { entered.push('send-text'); return 'sent' })).resolves.toBe('sent')
  await expect(run('directory.preferences.read', undefined, async () => { entered.push('prefs-read'); return 'prefs' })).resolves.toBe('prefs')
  expect(entered).toEqual(['img-dom-0', 'avatar-0', 'preview-0', 'timeline-0', 'send-text', 'prefs-read'])

  while (releases.length > 0) releases.shift()!()
  await vi.waitFor(() => {
    while (releases.length > 0) releases.shift()!()
    expect(entered).toHaveLength(8)
  })
  await Promise.all([...mediaSlots, ...reads])
})
