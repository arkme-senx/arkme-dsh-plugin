import { link, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FileTransfers, type FileTransferPorts } from '../src/services/file-transfers.js'
import { arkmeCanInlineLocalFile, arkmePickedFileKind, arkmeVisibleUploadFraction } from '../src/file-transfer-contract.js'
import { fileTaskTimelineItem, bindSentFileTaskLocals } from '../src/client/file-send-tasks.js'
import { createArkmeFileTransfers } from '../src/file-transfer-owner.js'
import { ArkmePluginError } from '../src/services/service.js'
import { ArkmeStateStore } from '../src/state-store.js'

// These integration cases stage 256+ real files serially (hash/copy/atomic state writes).
// Allow shared CI disk contention without relaxing the default timeout for other tests.
const bulkFileLifecycleTimeout = 30_000

const directories: string[] = []
afterEach(async () => { await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true }))) })
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'arkme files ')); directories.push(directory)
  let user = 42
  const upload = vi.fn<FileTransferPorts['upload']>(async (_path, metadata) => ({ ...metadata, fileAssetUid: `asset-${metadata.fileName}` }))
  const send = vi.fn<FileTransferPorts['send']>(async input => ({ kind: 'owner_accepted', result: {
    sourceRef: input.sourceRef, itemUid: input.recordUid, status: 1, localState: 'synced',
  } }))
  const validateSource = vi.fn(async () => {})
  const openPath = vi.fn<NonNullable<FileTransferPorts['openPath']>>(async () => {})
  const ports: FileTransferPorts = { currentUser: async () => user, upload, send, validateSource,
    fetchMedia: async () => { throw new Error('unexpected download') }, openPath }
  const owner = new FileTransfers(directory, ports, 1000)
  async function stage(name: string, retention?: 'references') {
    const path = join(directory, name); await writeFile(path, name.padEnd(10, '.').slice(0, 10))
    return owner.stage(path, { fileName: name, mimeType: 'application/pdf', size: 10 }, undefined, retention)
  }
  return { owner, directory, ports, upload, send, validateSource, openPath, stage, setUser: (value: number) => { user = value } }
}
const input = (fileRefs: string[]) => ({ sourceRef: 'source', recordUid: '00000000-0000-4000-8000-000000000001', relationUid: '00000000-0000-4000-8000-000000000002', fileRefs, content: { textContent: 'hello' } })

it.each(['sent', 'failed', 'uncertain'] as const)('notifies a text-only %s outcome after persistence without resending', async state => {
  const f = await fixture()
  if (state === 'failed') f.send.mockResolvedValue({ kind: 'owner_not_accepted', message: 'rejected', retryable: false })
  if (state === 'uncertain') f.send.mockResolvedValue({ kind: 'owner_outcome_unknown' })
  let persisted: Promise<string> | undefined
  const notify = vi.fn(() => { persisted = readFile(join(f.directory, '42', 'text-sends.json'), 'utf8') })
  f.ports.onProgressChange = notify
  const request = input([])
  const task = await f.owner.enqueue(request)
  await f.owner.settled()
  expect(notify).toHaveBeenCalledExactlyOnceWith(42, task.taskRef, expect.objectContaining({ taskRef: task.taskRef, state, revision: 3 }))
  expect(JSON.parse(await persisted!).tasks[0].state).toBe(state)
  expect((await f.owner.tasks())[0]!.state).toBe(state)
  expect(f.send).toHaveBeenCalledOnce()
  if (state === 'sent') {
    await f.owner.enqueue(request); await f.owner.settled()
    expect(f.send).toHaveBeenCalledOnce()
    expect(notify).toHaveBeenCalledOnce()
  }
  f.owner.dispose()
})

it('does not notify a text completion before its final disk write succeeds', async () => {
  const f = await fixture()
  const accepted = f.send.getMockImplementation()!
  let complete!: () => void
  const gate = new Promise<void>(resolve => { complete = resolve })
  f.send.mockImplementation(async (...args) => { await gate; return accepted(...args) })
  const notify = vi.fn(); f.ports.onProgressChange = notify
  await f.owner.enqueue(input([]))
  await vi.waitFor(() => expect(f.send).toHaveBeenCalledOnce())
  expect(notify).not.toHaveBeenCalled()
  const path = join(f.directory, '42', 'text-sends.json')
  await rm(path); await mkdir(path)
  complete(); await expect(f.owner.settled()).rejects.toMatchObject({ code: 'EISDIR' })
  expect(notify).not.toHaveBeenCalled()
  f.owner.dispose()
})

it('keeps a text receipt readable when its notification listener fails', async () => {
  const f = await fixture()
  f.ports.onProgressChange = () => { throw new Error('disconnected listener') }
  await f.owner.enqueue(input([])); await f.owner.settled()
  expect((await f.owner.tasks())[0]!.state).toBe('sent')
  expect(f.send).toHaveBeenCalledOnce()
  f.owner.dispose()
})

it('lets another conversation send while preserving the first conversation queue', async () => {
  const f = await fixture()
  const accepted = f.send.getMockImplementation()!
  const release = new Map<string, () => void>(), started: string[] = []
  f.send.mockImplementation(async (...args) => {
    const id = args[0].recordUid
    started.push(id)
    await new Promise<void>(resolve => { release.set(id, resolve) })
    return accepted(...args)
  })
  const make = (i: number, sourceRef: string) => ({ ...input([]), sourceRef,
    recordUid: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}` })
  const a = make(10, 'a'), nextA = make(11, 'a'), b = make(12, 'b')
  try {
    await f.owner.enqueue(a); await f.owner.enqueue(nextA); await f.owner.enqueue(b)
    await vi.waitFor(() => expect(started).toEqual([a.recordUid, b.recordUid]))
    release.get(a.recordUid)!()
    await vi.waitFor(() => expect(started).toContain(nextA.recordUid))
    release.get(nextA.recordUid)!(); release.get(b.recordUid)!()
    await f.owner.settled()
    expect((await f.owner.tasks()).every(task => task.state === 'sent')).toBe(true)
  } finally { for (const done of release.values()) done(); f.owner.dispose() }
})

it('hands at most five queued text bodies to the ordered owner and retains every durable receipt', async () => {
  const f = await fixture(), accepted = f.send.getMockImplementation()!
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  f.send.mockImplementationOnce(async (...args) => { await gate; return accepted(...args) })
  f.validateSource.mockImplementation(async () => 'private_chat:chat')
  f.ports.orderedSendsReady = () => true
  const sizes: number[] = []
  f.ports.runOrderedSends = async actions => { sizes.push(actions.length); await Promise.all(actions.map(action => action())) }
  try {
    for (let i = 10; i < 20; i++) await f.owner.enqueue({ ...input([]), recordUid: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}` })
    release(); await f.owner.settled()
    expect(sizes).toEqual([5, 4])
    expect(f.send).toHaveBeenCalledTimes(10)
    expect((await f.owner.tasks()).every(task => task.state === 'sent' && (task.revision ?? 0) >= 3)).toBe(true)
  } finally { release(); f.owner.dispose() }
})

it.each([false, true])('holds an unattempted suffix behind an unknown receipt, including restart=%s', async restart => {
  const f = await fixture(), accepted = f.send.getMockImplementation()!
  const persisted = vi.fn()
  f.ports.onProgressChange = persisted
  f.validateSource.mockImplementation(async () => 'private_chat:chat')
  f.ports.orderedSendsReady = () => true
  f.ports.runOrderedSends = async actions => { await Promise.all(actions.map(action => action())) }
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  let suffixCalls = 0
  f.send.mockImplementation(async (...args) => {
    const id = args[0].recordUid
    if (id.endsWith('000000000010')) { await gate; return accepted(...args) }
    if (id.endsWith('000000000011')) return { kind: 'owner_outcome_unknown' }
    if (suffixCalls++ === 0) return { kind: 'owner_not_accepted', code: 'send-order-unattempted', message: 'not submitted', retryable: true }
    return accepted(...args)
  })
  let owner = f.owner
  try {
    for (let i = 10; i < 13; i++) await owner.enqueue({ ...input([]), recordUid: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}` })
    release()
    await vi.waitFor(async () => expect((await owner.tasks()).map(task => task.state)).toEqual(['sent', 'uncertain', 'queued']))
    expect(suffixCalls).toBe(1)
    // tasks() exposes in-memory state before the final atomic write completes.
    // Model a restart after the unattempted receipt has actually been persisted.
    await vi.waitFor(() => expect(persisted).toHaveBeenCalledWith(42, expect.any(String), expect.objectContaining({
      recordUid: '00000000-0000-4000-8000-000000000012', state: 'queued',
    })))
    if (restart) {
      owner.dispose(); owner = new FileTransfers(f.directory, f.ports, 1000)
      await owner.resume()
      expect((await owner.tasks()).map(task => task.state)).toEqual(['sent', 'uncertain', 'queued'])
    }
    expect(suffixCalls).toBe(1)
    const uncertain = (await owner.tasks()).find(task => task.state === 'uncertain')!
    f.ports.reconcile = async task => ({ sourceRef: task.sourceRef, itemUid: task.recordUid, status: 1, localState: 'synced' })
    await owner.reconcile(uncertain.taskRef); await owner.settled()
    expect(suffixCalls).toBe(2)
    expect((await owner.tasks()).every(task => task.state === 'sent')).toBe(true)
    expect(await owner.tasks()).not.toContainEqual(expect.objectContaining({ orderedPipeline: true }))
  } finally { release(); owner.dispose(); f.owner.dispose() }
})

it.each([false, true, 'without-resume'] as const)('waits for every unknown ordered predecessor, including restart=%s', async restart => {
  const f = await fixture(), accepted = f.send.getMockImplementation()!
  f.validateSource.mockImplementation(async () => 'group_chat:chat')
  f.ports.orderedSendsReady = () => true
  f.ports.runOrderedSends = async actions => { await Promise.all(actions.map(action => action())) }
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const started: number[] = []
  f.send.mockImplementation(async (...args) => {
    const id = Number(args[0].recordUid.slice(-12)); started.push(id)
    if (id === 10) await gate
    if (id === 11 || id === 12) return { kind: 'owner_outcome_unknown' }
    return accepted(...args)
  })
  let owner = f.owner
  const make = (i: number) => ({ ...input([]), recordUid: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}` })
  try {
    for (let i = 10; i <= 12; i++) await owner.enqueue(make(i))
    release()
    await vi.waitFor(async () => expect((await owner.tasks()).map(task => task.state)).toEqual(['sent', 'uncertain', 'uncertain']))
    if (restart) {
      owner.dispose(); owner = new FileTransfers(f.directory, f.ports, 1000)
      if (restart !== 'without-resume') await owner.resume()
    }
    await owner.enqueue(make(13))
    f.ports.reconcile = async task => ({ sourceRef: task.sourceRef, itemUid: task.recordUid, status: 1, localState: 'synced' })
    await owner.reconcile((await owner.tasks())[1]!.taskRef)
    expect(started).toEqual([10, 11, 12])
    await owner.reconcile((await owner.tasks())[2]!.taskRef)
    await owner.settled()
    expect(started).toEqual([10, 11, 12, 13])
    expect((await owner.tasks()).every(task => task.state === 'sent')).toBe(true)
  } finally { release(); owner.dispose(); f.owner.dispose() }
})

describe('account-bound file lifecycle', () => {
  it('stores oriented image dimensions with the staged file and restores them after restart', async () => {
    const f = await fixture()
    const { default: sharp } = await import('sharp')
    const image = await sharp({ create: { width: 80, height: 40, channels: 3, background: '#fff' } })
      .jpeg().withMetadata({ orientation: 6 }).toBuffer()
    const file = await f.owner.stageBytes(image.toString('base64'), { fileName: 'rotated.jpg', mimeType: 'image/jpeg' })
    expect(file.imageDimensions).toEqual({ width: 40, height: 80 })
    expect(file.inlinePhotoPreview!.length).toBeLessThanOrEqual(2048)
    const thumbnail = await sharp(Buffer.from(file.inlinePhotoPreview!, 'base64')).metadata()
    expect(thumbnail).toMatchObject({ format: 'jpeg', width: 16, height: 32 })
    const restarted = new FileTransfers(f.directory, f.ports, 1000)
    await expect(restarted.readLocal(file.fileRef)).resolves.toMatchObject({ file })
  })

  it('reclaims expired reference-managed staging after receipts release it, including after restart', async () => {
    const f = await fixture()
    const file = await f.stage('edit.pdf', 'references')
    let retained = [file.fileRef]
    f.ports.retainedFileRefs = async () => retained
    await f.owner.uploadRefs([file.fileRef])
    const restarted = new FileTransfers(f.directory, f.ports, 1000)
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 30 * 24 * 3600_000)
    try {
      await restarted.stageBytes('YQ==', { fileName: 'retained.pdf', mimeType: 'application/pdf' })
      await expect(restarted.readLocal(file.fileRef)).resolves.toMatchObject({ file })
      retained = []
      await restarted.stageBytes('Yg==', { fileName: 'released.pdf', mimeType: 'application/pdf' })
      await expect(restarted.readLocal(file.fileRef)).rejects.toMatchObject({ code: 'file-ref-invalid' })
      expect(await restarted.tasks()).toEqual([])
    } finally { clock.mockRestore() }
  })

  it('does not change shared file retention when a re-edit borrows and uploads it', async () => {
    const f = await fixture()
    const file = await f.stage('shared.pdf')
    f.ports.retainedFileRefs = async () => []
    await f.owner.uploadRefs([file.fileRef])
    const restarted = new FileTransfers(f.directory, f.ports, 1000)
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 30 * 24 * 3600_000)
    try {
      await restarted.stageBytes('YQ==', { fileName: 'next.pdf', mimeType: 'application/pdf' })
      await expect(restarted.readLocal(file.fileRef)).resolves.toMatchObject({ file })
    } finally { clock.mockRestore() }
  })

  it('releases expired abandoned re-edit files even beyond 256 cached attachments', async () => {
    const f = await fixture()
    f.ports.retainedFileRefs = async () => []
    for (let index = 0; index < 257; index++) await f.stage('edit.pdf', 'references')
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 8 * 24 * 3600_000)
    try {
      const next = await f.stage('next.pdf')
      expect(await f.owner.files()).toEqual([next])
    } finally { clock.mockRestore() }
  }, bulkFileLifecycleTimeout)

  it('stages images and files beyond 256 after restart while retaining the byte quota', async () => {
    const f = await fixture()
    for (let index = 0; index < 256; index++) await f.stage('draft.pdf')
    const restarted = new FileTransfers(f.directory, f.ports, 1000)
    const imagePath = join(f.directory, 'pasted.png'); await writeFile(imagePath, 'image')
    await expect(restarted.stage(imagePath, { fileName: 'pasted.png', mimeType: 'image/png', size: 5 }))
      .resolves.toMatchObject({ fileKind: 1 })
    await expect(restarted.stageBytes('YWJj', { fileName: 'next.txt', mimeType: 'text/plain' }))
      .resolves.toMatchObject({ size: 3 })
    expect(await restarted.files()).toHaveLength(258)
    const statePath = join(f.directory, '42', 'state.json')
    const state = JSON.parse(await readFile(statePath, 'utf8'))
    state.files[Object.keys(state.files)[0]!].size = 1024 * 1024 * 1024
    await writeFile(statePath, JSON.stringify(state))
    const full = new FileTransfers(f.directory, f.ports, 1000)
    await expect(full.stageBytes('YQ==', { fileName: 'over.txt', mimeType: 'text/plain' }))
      .rejects.toMatchObject({ code: 'file-cache-full' })
    expect(await full.files()).toHaveLength(258)
  }, bulkFileLifecycleTimeout)

  it('persists cleanup even when the subsequent import fails', async () => {
    const f = await fixture()
    f.ports.retainedFileRefs = async () => []
    await f.stage('edit.pdf', 'references')
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 8 * 24 * 3600_000)
    try {
      await expect(f.owner.stage(join(f.directory, 'missing'), { fileName: 'a.pdf', mimeType: 'application/pdf', size: 10 })).rejects.toThrow()
      const restarted = new FileTransfers(f.directory, f.ports, 1000)
      expect(await restarted.files()).toEqual([])
    } finally { clock.mockRestore() }
  })

  it('keeps bytes and in-memory metadata when cleanup persistence fails', async () => {
    const f = await fixture()
    f.ports.retainedFileRefs = async () => []
    const file = await f.stage('edit.pdf', 'references')
    const path = join(f.directory, '42', 'state.json')
    await rm(path)
    await mkdir(path)
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 8 * 24 * 3600_000)
    try {
      await expect(f.stage('next.pdf')).rejects.toThrow()
      await expect(f.owner.readLocal(file.fileRef)).resolves.toMatchObject({ file })
      expect(await f.owner.files()).toEqual([file])
    } finally { clock.mockRestore() }
  })

  it('serializes reference persistence with removal and cache collection', async () => {
    const f = await fixture()
    const file = await f.stage('edit.pdf', 'references')
    let retained: string[] = []
    f.ports.retainedFileRefs = async () => retained
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 8 * 24 * 3600_000)
    let release!: () => void
    try {
      const saved = f.owner.withReferences([file.fileRef], 42, async () => {
        await new Promise<void>(resolve => { release = resolve })
        retained = [file.fileRef]
        return 'saved'
      })
      await vi.waitFor(() => expect(release).toBeTypeOf('function'))
      const staging = f.stage('next.pdf')
      const removing = expect(f.owner.remove(file.fileRef)).rejects.toMatchObject({ code: 'file-in-use' })
      release()
      expect(await saved).toBe('saved')
      await staging
      await removing
      await expect(f.owner.readLocal(file.fileRef)).resolves.toMatchObject({ file })
      retained = []
      await f.owner.remove(file.fileRef)
      const write = vi.fn()
      await expect(f.owner.withReferences([file.fileRef], 42, write)).rejects.toMatchObject({ code: 'file-ref-invalid' })
      expect(write).not.toHaveBeenCalled()
    } finally { release?.(); clock.mockRestore() }
  })

  it('keeps reference-managed staging while retention evidence is unavailable', async () => {
    const f = await fixture()
    const file = await f.stage('edit.pdf', 'references')
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 8 * 24 * 3600_000)
    try {
      await f.stage('without.pdf')
      await expect(f.owner.readLocal(file.fileRef)).resolves.toMatchObject({ file })
      f.ports.retainedFileRefs = async () => { throw new Error('unavailable') }
      await f.stage('failed.pdf')
      await expect(f.owner.readLocal(file.fileRef)).resolves.toMatchObject({ file })
    } finally { clock.mockRestore() }
  })

  it('never treats a malformed persisted draft as proof of reference release', async () => {
    const f = await fixture()
    const file = await f.stage('edit.pdf', 'references')
    const store = new ArkmeStateStore(f.directory)
    await store.putRecordReeditDraft(42, {
      schemaVersion: 1, sourceIdentityKey: 'identity', lastSourceRef: 'source', itemUid: 'record',
      title: '', textContent: '保留草稿', attachments: [{ fileRef: file.fileRef }],
      baseVersion: 7, baseContentFingerprint: 'a'.repeat(64), editDurationMillis: 0, updatedAtMillis: 1,
    })
    const path = join(f.directory, 'state.json')
    const raw = JSON.parse(await readFile(path, 'utf8'))
    raw.recordReeditDraftsByUser['42']['identity\u0000record'].draftRevision = 'corrupted'
    await writeFile(path, JSON.stringify(raw))
    const restarted = new ArkmeStateStore(f.directory)
    f.ports.retainedFileRefs = userId => restarted.recordReeditFileRefs(userId)
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 8 * 24 * 3600_000)
    try {
      const ordinary = await f.stage('next.pdf')
      await expect(f.owner.readLocal(file.fileRef)).resolves.toMatchObject({ file })
      await f.owner.enqueue(input([ordinary.fileRef]))
      await f.owner.settled()
      expect(f.send).toHaveBeenCalledOnce()
      await restarted.putPending(42, { recordUid: 'ordinary', textContent: '普通消息', createdAtMillis: 1, sendAtMillis: 1, attempts: 0 })
      expect(JSON.parse(await readFile(path, 'utf8')).recordReeditDraftsByUser).toEqual(raw.recordReeditDraftsByUser)
      await expect(new ArkmeStateStore(f.directory).recordReeditFileRefs(42)).rejects.toThrow('草稿')
    } finally { clock.mockRestore() }
  })

  it('never infers reference release from a sent task when the reference provider is absent', async () => {
    const f = await fixture()
    const file = await f.stage('edit.pdf', 'references')
    await f.owner.enqueue(input([file.fileRef]))
    await f.owner.settled()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 8 * 24 * 3600_000)
    try {
      await f.stage('next.pdf')
      await expect(f.owner.readLocal(file.fileRef)).resolves.toMatchObject({ file })
    } finally { clock.mockRestore() }
  })

  it('preserves missing already-owned references for draft recovery but rejects new missing references', async () => {
    const f = await fixture()
    const file = await f.stage('edit.pdf', 'references')
    f.ports.retainedFileRefs = async () => [file.fileRef]
    await rm((await f.owner.readLocal(file.fileRef)).path)
    const persist = vi.fn(async () => 'draft text preserved')
    await expect(f.owner.withReferences([file.fileRef], 42, persist)).resolves.toBe('draft text preserved')
    const unknown = 'arkme-file-v1.00000000-0000-4000-8000-000000000099'
    await expect(f.owner.withReferences([unknown], 42, persist)).rejects.toMatchObject({ code: 'file-ref-invalid' })
    expect(persist).toHaveBeenCalledOnce()
  })

  it('releases the local critical section on persistence failure and rejects account changes', async () => {
    const f = await fixture()
    const file = await f.stage('edit.pdf', 'references')
    await expect(f.owner.withReferences([file.fileRef], 42, async () => { throw new Error('disk failed') })).rejects.toThrow('disk failed')
    await expect(f.stage('next.pdf')).resolves.toBeDefined()
    f.setUser(43)
    const persist = vi.fn()
    await expect(f.owner.withReferences([file.fileRef], 42, persist)).rejects.toMatchObject({ code: 'file-account-changed' })
    expect(persist).not.toHaveBeenCalled()
  })

  it.each(['direct', 'send'] as const)('protects expired reference-managed bytes during %s upload without blocking staging', async mode => {
    const f = await fixture()
    f.ports.retainedFileRefs = async () => []
    const file = await f.stage('edit.pdf', 'references')
    let release!: () => void
    f.upload.mockImplementationOnce(async (_path, metadata) => {
      await new Promise<void>(resolve => { release = resolve })
      return { ...metadata, fileAssetUid: 'asset' }
    })
    const job = mode === 'direct' ? f.owner.uploadRefs([file.fileRef]) : f.owner.enqueue(input([file.fileRef]))
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 8 * 24 * 3600_000)
    try {
      await f.stage('next.pdf')
      await expect(f.owner.readLocal(file.fileRef)).resolves.toMatchObject({ file })
    } finally { release(); await job; await f.owner.settled(); clock.mockRestore() }
  })

  it.each(['owner_not_accepted', 'owner_outcome_unknown'] as const)('protects expired reference-managed files for %s send recovery', async kind => {
    const f = await fixture()
    f.ports.retainedFileRefs = async () => []
    const file = await f.stage('edit.pdf', 'references')
    f.send.mockResolvedValueOnce({ kind, message: 'retry later' })
    await f.owner.enqueue(input([file.fileRef]))
    await f.owner.settled()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 8 * 24 * 3600_000)
    try {
      await f.stage('next.pdf')
      await expect(f.owner.readLocal(file.fileRef)).resolves.toMatchObject({ file })
    } finally { clock.mockRestore() }
  })
  it('keeps ordinary staging and sending available when edit retention evidence is unreadable', async () => {
    const f = await fixture()
    const original = await f.stage('keep.pdf')
    f.ports.retainedFileRefs = async () => { throw new Error('提交状态损坏') }
    const next = await f.stage('next.pdf')
    await f.owner.enqueue(input([next.fileRef]))
    await f.owner.settled()
    expect(f.send).toHaveBeenCalledOnce()
    await expect(f.owner.remove(original.fileRef)).rejects.toThrow('提交状态损坏')
    expect((await f.owner.readLocal(original.fileRef)).file.fileRef).toBe(original.fileRef)
  })

  it('deduplicates queued direct uploads of the same file', async () => {
    const f = await fixture()
    const file = await f.stage('edit.pdf')
    let release!: () => void
    f.upload.mockImplementationOnce(async (_path, metadata) => {
      await new Promise<void>(resolve => { release = resolve })
      return { ...metadata, fileAssetUid: 'edit-asset' }
    })
    const first = f.owner.uploadRefs([file.fileRef])
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    const second = f.owner.uploadRefs([file.fileRef])
    release()
    expect(await second).toEqual(await first)
    expect(f.upload).toHaveBeenCalledOnce()
  })

  it('does not upload a cancelled direct request after its queue predecessor finishes', async () => {
    const f = await fixture()
    const firstFile = await f.stage('first.pdf')
    const nextFile = await f.stage('next.pdf')
    let release!: () => void
    f.upload.mockImplementationOnce(async (_path, metadata) => {
      await new Promise<void>(resolve => { release = resolve })
      return { ...metadata, fileAssetUid: 'first-asset' }
    })
    const first = f.owner.uploadRefs([firstFile.fileRef])
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    const controller = new AbortController()
    const cancelled = f.owner.uploadRefs([nextFile.fileRef], controller.signal)
    const rejected = expect(cancelled).rejects.toThrow()
    controller.abort()
    release()
    await first
    await rejected
    expect(f.upload).toHaveBeenCalledOnce()
    await f.owner.remove(nextFile.fileRef)
  })

  it('keeps ordinary staging and sending responsive during a direct re-edit upload', async () => {
    const f = await fixture()
    const file = await f.stage('edit.pdf')
    let release!: () => void
    f.upload.mockImplementationOnce(async (_path, metadata) => {
      await new Promise<void>(resolve => { release = resolve })
      return { ...metadata, fileAssetUid: 'edit-asset' }
    })
    const editing = f.owner.uploadRefs([file.fileRef])
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    let staged = false
    const ordinary = f.stage('next.pdf').then(value => { staged = true; return value })
    try {
      await vi.waitFor(() => expect(staged).toBe(true), { timeout: 300 })
      await f.owner.enqueue(input([(await ordinary).fileRef]))
      await vi.waitFor(() => expect(f.send).toHaveBeenCalledOnce())
      await expect(f.owner.remove(file.fileRef)).rejects.toMatchObject({ code: 'file-in-use' })
    } finally {
      release()
      await editing
      await ordinary
      await f.owner.settled()
    }
    await f.owner.remove(file.fileRef)
  })

  it('does not reuse a background audio asset for an ordinary re-edit attachment', async () => {
    const f = await fixture()
    const path = join(f.directory, 'audio.m4a'); await writeFile(path, '0123456789')
    const audio = await f.owner.stage(path, { fileName: 'audio.m4a', mimeType: 'audio/mp4', size: 10 })
    await f.owner.enqueue({ ...input([audio.fileRef]), backgroundSound: { fileRefs: [audio.fileRef], amplitudes: [0.3] } })
    await f.owner.settled()
    expect(f.upload.mock.calls.map(call => call[1].fileKind)).toEqual([2])
    const result = await f.owner.uploadRefs([audio.fileRef])
    expect(f.upload.mock.calls.map(call => call[1].fileKind)).toEqual([2, 4])
    expect(result[0]?.fileKind).toBe(4)
  })

  it('protects files referenced by an edit draft until that draft releases them', async () => {
    const f = await fixture()
    const file = await f.stage('edit.pdf')
    f.ports.retainedFileRefs = async userId => userId === 42 ? [file.fileRef] : []
    await expect(f.owner.remove(file.fileRef)).rejects.toMatchObject({ code: 'file-in-use' })
    expect((await f.owner.readLocal(file.fileRef)).file).toEqual(file)
    f.ports.retainedFileRefs = async () => []
    await f.owner.remove(file.fileRef)
    expect(await f.owner.files()).toEqual([])
  })
  it('does not prune an old sent file still selected by an edit draft', async () => {
    const f = await fixture()
    const file = await f.stage('keep.pdf')
    await f.owner.enqueue(input([file.fileRef]))
    await f.owner.settled()
    f.ports.retainedFileRefs = async () => [file.fileRef]
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 8 * 24 * 3600_000)
    try {
      await f.stage('next.pdf')
      expect((await f.owner.readLocal(file.fileRef)).file).toEqual(file)
      f.ports.retainedFileRefs = async () => []
      await f.stage('after.pdf')
      await expect(f.owner.readLocal(file.fileRef)).rejects.toMatchObject({ code: 'file-ref-invalid' })
    } finally { clock.mockRestore() }
  })
  it('resumes cleanup only after unavailable edit retention evidence recovers', async () => {
    const f = await fixture()
    const file = await f.stage('keep.pdf')
    await f.owner.enqueue(input([file.fileRef]))
    await f.owner.settled()
    f.ports.retainedFileRefs = async () => { throw new Error('提交状态损坏') }
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 8 * 24 * 3600_000)
    try {
      await f.stage('during.pdf')
      expect((await f.owner.readLocal(file.fileRef)).file).toEqual(file)
      f.ports.retainedFileRefs = async () => []
      await f.stage('after.pdf')
      await expect(f.owner.readLocal(file.fileRef)).rejects.toMatchObject({ code: 'file-ref-invalid' })
    } finally { clock.mockRestore() }
  })
  it('stages locally without a cloud upload and rejects another account', async () => {
    const f = await fixture(); const file = await f.stage('one.pdf')
    expect(f.upload).not.toHaveBeenCalled()
    expect(JSON.stringify(file)).not.toContain(f.directory)
    expect((await f.owner.readLocal(file.fileRef)).file.size).toBe(10)
    f.setUser(43)
    await expect(f.owner.readLocal(file.fileRef)).rejects.toMatchObject({ code: 'file-ref-invalid' })
  })
  it('normalizes a browser file with missing MIME before classification and policy checks', async () => {
    const f = await fixture()
    const path = join(f.directory, 'photo.jpg')
    await writeFile(path, 'image-data')
    const image = await f.owner.stage(path, { fileName: 'photo.jpg', mimeType: 'application/octet-stream', size: 10 })

    expect(image).toMatchObject({ fileName: 'photo.jpg', mimeType: 'image/jpeg', fileKind: 1 })
    expect((await f.owner.readLocal(image.fileRef)).file).toMatchObject({ mimeType: 'image/jpeg', fileKind: 1 })
  })
  it('opens only the current account local file through the injected Host opener without exposing its path', async () => {
    const f = await fixture(); const file = await f.stage('open.pdf')
    await expect(f.owner.openLocal(file.fileRef)).resolves.toEqual({ opened: true, file })
    expect(f.openPath).toHaveBeenCalledOnce()
    expect(basename(f.openPath.mock.calls[0]![0])).toBe('open.pdf')
    expect(f.openPath.mock.calls[0]![0]).not.toBe((await f.owner.readLocal(file.fileRef)).path)
    expect(JSON.stringify(await f.owner.openLocal(file.fileRef))).not.toContain(f.directory)
    f.setUser(43)
    await expect(f.owner.openLocal(file.fileRef)).rejects.toMatchObject({ code: 'file-ref-invalid' })
  })
  it('opens the containing directory through the host without opening the file or exposing paths', async () => {
    const f = await fixture(); const file = await f.stage('report.pdf')
    await expect(f.owner.openLocalFolder(file.fileRef)).resolves.toEqual({ folderOpened: true })
    const path = f.openPath.mock.calls[0]![0]
    expect(path).toBe(join(f.directory, '42', '.open', file.fileRef))
    expect(await readFile(join(path, 'report.pdf'), 'utf8')).toBe('report.pdf')
    expect(f.upload).not.toHaveBeenCalled()
    expect(f.send).not.toHaveBeenCalled()
    f.setUser(43)
    await expect(f.owner.openLocalFolder(file.fileRef)).rejects.toMatchObject({ code: 'file-ref-invalid' })
    await expect(f.owner.openLocalFolder('../escape')).rejects.toMatchObject({ code: 'file-ref-invalid' })
    expect(f.openPath).toHaveBeenCalledOnce()
  })
  it('rejects missing files and allows retry after host folder failure', async () => {
    const f = await fixture(); const file = await f.stage('report.pdf')
    f.openPath.mockRejectedValueOnce(new Error('host unavailable'))
    await expect(f.owner.openLocalFolder(file.fileRef)).rejects.toMatchObject({ code: 'file-folder-open-failed' })
    await expect(f.owner.openLocalFolder(file.fileRef)).resolves.toEqual({ folderOpened: true })
    await rm((await f.owner.readLocal(file.fileRef)).path)
    await expect(f.owner.openLocalFolder(file.fileRef)).rejects.toMatchObject({ code: 'file-local-missing' })
    expect(f.openPath).toHaveBeenCalledTimes(2)
  })
  it('keeps edits in the opened file separate from the canonical attachment', async () => {
    const f = await fixture(); const file = await f.stage('report.pdf')
    const canonical = (await f.owner.readLocal(file.fileRef)).path
    await f.owner.openLocalFolder(file.fileRef)
    const editable = join(f.openPath.mock.calls[0]![0], 'report.pdf')
    await writeFile(editable, 'USER EDIT!')
    expect(await readFile(canonical, 'utf8')).toBe('report.pdf')
    await f.owner.openLocalFolder(file.fileRef)
    expect(await readFile(editable, 'utf8')).toBe('USER EDIT!')
  })
  it('does not dispatch a folder operation that was already cancelled', async () => {
    const f = await fixture(); const file = await f.stage('report.pdf')
    const controller = new AbortController(); controller.abort()
    await expect(f.owner.openLocalFolder(file.fileRef, controller.signal)).rejects.toBeDefined()
    expect(f.openPath).not.toHaveBeenCalled()
  })
  it('detaches any shared-inode open file and retains independent edits of a different size', async () => {
    const f = await fixture(); const file = await f.stage('report.pdf')
    const canonical = (await f.owner.readLocal(file.fileRef)).path
    const directory = join(f.directory, '42', '.open', file.fileRef)
    const editable = join(directory, file.fileName)
    await mkdir(directory, { recursive: true }); await link(canonical, editable)
    await f.owner.openLocalFolder(file.fileRef)
    expect((await stat(editable)).ino).not.toBe((await stat(canonical)).ino)
    await writeFile(editable, 'longer user-edited document')
    await f.owner.openLocal(file.fileRef)
    expect(await readFile(editable, 'utf8')).toBe('longer user-edited document')
    expect(await readFile(canonical, 'utf8')).toBe('report.pdf')
    await f.owner.uploadRefs([file.fileRef])
    expect(f.upload.mock.calls[0]![0]).toBe(canonical)
    expect(await readdir(directory)).toEqual(['report.pdf'])
    await f.owner.remove(file.fileRef)
    await expect(stat(directory)).rejects.toMatchObject({ code: 'ENOENT' })
  })
  it.each(['request', 'account'] as const)('propagates %s cancellation to the host without holding the local file lock', async reason => {
    const f = await fixture(); const file = await f.stage('report.pdf')
    let started!: () => void
    const entered = new Promise<void>(resolve => { started = resolve })
    let hostSignal!: AbortSignal
    f.openPath.mockImplementation((_path, signal) => new Promise((_resolve, reject) => {
      hostSignal = signal; started()
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    }))
    const controller = new AbortController()
    const opening = f.owner.openLocalFolder(file.fileRef, controller.signal)
    const rejected = expect(opening).rejects.toMatchObject({ code: 'file-folder-open-failed' })
    await entered
    const other = await f.stage('another.pdf')
    expect(other.fileRef).not.toBe(file.fileRef)
    if (reason === 'request') controller.abort()
    else f.owner.cancelActive()
    await rejected
    expect(hostSignal.aborted).toBe(true)
  })
  it('preserves the original extension for native ZIP opening and sanitizes unsafe path characters', async () => {
    const f = await fixture()
    const source = join(f.directory, 'archive-source'); await writeFile(source, '0123456789')
    const file = await f.owner.stage(source, { fileName: '../MBTI:assets?.zip', mimeType: 'application/zip', size: 10 })

    await f.owner.openLocal(file.fileRef)

    expect(basename(f.openPath.mock.calls[0]![0])).toBe('_MBTI_assets_.zip')
    expect(f.openPath.mock.calls[0]![0]).toContain(join('42', '.open', file.fileRef))
  })
  it('keeps media presentation separate from browser inline-preview support', () => {
    expect(arkmePickedFileKind('image/svg+xml', 'diagram.svg')).toBe(1)
    expect(arkmePickedFileKind('image/heic', 'camera.heic')).toBe(1)
    expect(arkmePickedFileKind('video/x-matroska', 'movie.mkv')).toBe(3)
    expect(arkmePickedFileKind('image/png', 'renamed.dmg')).toBe(4)
    expect(arkmePickedFileKind('audio/mp4', 'recording.m4a')).toBe(4)
    expect(arkmePickedFileKind('image/jpeg', 'photo.jpg')).toBe(1)
    expect(arkmePickedFileKind('video/mp4', 'movie.mp4')).toBe(3)
    expect(arkmeCanInlineLocalFile('image/heic', 'camera.heic')).toBe(false)
    expect(arkmeCanInlineLocalFile('image/svg+xml', 'diagram.svg')).toBe(false)
    expect(arkmeCanInlineLocalFile('video/x-matroska', 'movie.mkv')).toBe(false)
    expect(arkmeCanInlineLocalFile('application/pdf', 'report.pdf')).toBe(false)
  })
  it('retains a successful sibling when another upload fails and retries with the same IDs', async () => {
    const f = await fixture(); const a = await f.stage('a.pdf'); const b = await f.stage('b.pdf')
    f.upload.mockImplementationOnce(async (_path, meta) => ({ ...meta, fileAssetUid: 'uploaded-a' }))
      .mockImplementationOnce(async (_path, _metadata, onProgress) => { onProgress({ phase: 'uploading', sentBytes: 8, totalBytes: 10 }); throw new Error('offline') })
    const task = await f.owner.enqueue(input([a.fileRef, b.fileRef]))
    await f.owner.settled()
    expect((await f.owner.tasks())[0]).toMatchObject({ state: 'failed', files: [{ asset: { fileAssetUid: 'uploaded-a' } }, {}] })
    expect(fileTaskTimelineItem((await f.owner.tasks())[0]!).contentBlocks?.every(block => block.uploadProgress === undefined)).toBe(true)
    expect((await f.owner.retry(task.taskRef)).files[1]!.progress).toMatchObject({ phase: 'preparing', sentBytes: 0 })
    await f.owner.settled()
    expect(f.upload).toHaveBeenCalledTimes(3)
    expect(f.send).toHaveBeenCalledTimes(1)
    expect(f.send.mock.calls[0]![0].recordUid).toBe(task.recordUid)
    expect((await f.owner.tasks())[0]!.state).toBe('sent')
  })
  it('uploads staged extension attachments in order and reuses successful siblings after a retry', async () => {
    const f = await fixture(); const a = await f.stage('a.pdf'); const b = await f.stage('b.pdf')
    f.upload.mockImplementationOnce(async (_path, meta) => ({ ...meta, fileAssetUid: 'uploaded-a' }))
      .mockImplementationOnce(async () => { throw new Error('offline') })

    await expect((f.owner as unknown as {
      uploadRefs(fileRefs: readonly string[]): Promise<Array<{ fileAssetUid: string }>>
    }).uploadRefs([a.fileRef, b.fileRef])).rejects.toThrow('offline')

    await expect((f.owner as unknown as {
      uploadRefs(fileRefs: readonly string[]): Promise<Array<{ fileAssetUid: string; fileName: string }>>
    }).uploadRefs([a.fileRef, b.fileRef])).resolves.toEqual([
      expect.objectContaining({ fileAssetUid: 'uploaded-a', fileName: 'a.pdf' }),
      expect.objectContaining({ fileAssetUid: 'asset-b.pdf', fileName: 'b.pdf' }),
    ])
    expect(f.upload).toHaveBeenCalledTimes(3)
    expect(f.send).not.toHaveBeenCalled()
  })
  it('persists one explicit background descriptor and reuses its uploaded asset on retry', async () => {
    const f = await fixture()
    const backgroundPath = join(f.directory, 'background.m4a'); await writeFile(backgroundPath, 'background')
    const background = await f.owner.stage(backgroundPath, { fileName: 'background.m4a', mimeType: 'audio/mp4', size: 10 })
    expect(background.fileKind).toBe(4)
    const normal = await f.stage('normal.pdf')
    f.upload.mockImplementationOnce(async (_path, meta) => ({ ...meta, fileAssetUid: 'uploaded-background' }))
      .mockRejectedValueOnce(new Error('offline'))
    const request = {
      ...input([background.fileRef, normal.fileRef]),
      backgroundSound: { fileRefs: [background.fileRef], amplitudes: [0.1, 0.7] },
    }

    const task = await f.owner.enqueue(request); await f.owner.settled()
    expect((await f.owner.tasks())[0]).toMatchObject({ state: 'failed', backgroundSound: request.backgroundSound })
    await f.owner.retry(task.taskRef); await f.owner.settled()

    expect(f.upload).toHaveBeenCalledTimes(3)
    expect(f.upload.mock.calls[0]![1]).toMatchObject({ fileName: 'background.m4a', fileKind: 2 })
    expect(f.upload.mock.calls[1]![1]).toMatchObject({ fileName: 'normal.pdf', fileKind: 4 })
    expect(f.upload.mock.calls[2]![1]).toMatchObject({ fileName: 'normal.pdf', fileKind: 4 })
    expect(f.send).toHaveBeenCalledWith(
      expect.objectContaining({ backgroundSound: request.backgroundSound }),
      expect.any(Array),
      { assets: [expect.objectContaining({ fileAssetUid: 'uploaded-background' })], amplitudes: [0.1, 0.7] },
      42,
      expect.any(AbortSignal),
    )
    expect((await f.owner.tasks())[0]).toMatchObject({ state: 'sent', backgroundSound: request.backgroundSound })
  })
  it('does not reuse a generic audio asset for the same file when it later has the background role', async () => {
    const f = await fixture()
    const audioPath = join(f.directory, 'dual-role.m4a'); await writeFile(audioPath, 'dual-role.')
    const audio = await f.owner.stage(audioPath, { fileName: 'dual-role.m4a', mimeType: 'audio/mp4', size: 10 })

    await f.owner.enqueue(input([audio.fileRef])); await f.owner.settled()
    await f.owner.enqueue({
      ...input([audio.fileRef]),
      recordUid: '00000000-0000-4000-8000-000000000003',
      relationUid: '00000000-0000-4000-8000-000000000004',
      backgroundSound: { fileRefs: [audio.fileRef], amplitudes: [0.3] },
    }); await f.owner.settled()

    expect(f.upload.mock.calls.map(call => call[1].fileKind)).toEqual([4, 2])
    expect(f.send).toHaveBeenCalledTimes(2)
  })
  it('aligns uploaded assets by local ref before splitting ordinary and background roles', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'arkme files owner ')); directories.push(directory)
    const sendSourceRich = vi.fn(async (sourceRef: string, _input: unknown, options: { recordUid: string }) => ({
      sourceRef, itemUid: options.recordUid, status: 1, localState: 'synced' as const,
    }))
    const saveMessageLocation = vi.fn(async () => undefined)
    const owner = createArkmeFileTransfers({
      directory,
      maxUploadBytes: 1_000,
      runtime: { requireSession: async () => ({ userId: 42 }), authenticatedPost: async () => { throw new ArkmePluginError('unsupported', 'old server', false, 404) }, stateStore: { recordReeditFileRefs: async () => [] } } as never,
      source: { openSourceRef: async () => ({ kind: 'private_chat' }), sourceScopeKey: async () => 'private' } as never,
      media: { uploadLocalFile: async (_path: string, metadata: { fileName: string }) => ({
        ...metadata, fileAssetUid: `asset-${metadata.fileName}`,
      }) } as never,
      chat: { sendSourceRich, saveMessageLocation, readSource: async () => ({ items: [] }) } as never,
    })!
    const backgroundPath = join(directory, 'background.m4a'); await writeFile(backgroundPath, 'background')
    const normalPath = join(directory, 'normal.pdf'); await writeFile(normalPath, 'normal.pdf')
    const background = await owner.stage(backgroundPath, { fileName: 'background.m4a', mimeType: 'audio/mp4', size: 10 })
    const normal = await owner.stage(normalPath, { fileName: 'normal.pdf', mimeType: 'application/pdf', size: 10 })

    await owner.enqueue({
      ...input([background.fileRef, normal.fileRef]),
      backgroundSound: { fileRefs: [background.fileRef], amplitudes: [0.2, 0.9] },
      location: { latitude: 30.52, longitude: 114.31, accuracyMeters: 18, capturedAtMillis: 100 },
    })
    await owner.settled()

    expect(sendSourceRich).toHaveBeenCalledWith('source', expect.objectContaining({
      assets: [expect.objectContaining({ fileAssetUid: 'asset-normal.pdf' })],
      backgroundSound: {
        assets: [expect.objectContaining({ fileAssetUid: 'asset-background.m4a' })],
        amplitudes: [0.2, 0.9],
      },
    }), expect.objectContaining({
      recordUid: '00000000-0000-4000-8000-000000000001',
      relationUid: '00000000-0000-4000-8000-000000000002',
      expectedUserId: 42,
    }))
    expect(saveMessageLocation).toHaveBeenCalledWith(
      'source',
      '00000000-0000-4000-8000-000000000001',
      { latitude: 30.52, longitude: 114.31, accuracyMeters: 18, capturedAtMillis: 100 },
      undefined,
      { signal: expect.any(AbortSignal) },
    )
  })
  it('keeps a confirmed file message sent when only its location post-effect fails', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'arkme files location warning ')); directories.push(directory)
    const owner = createArkmeFileTransfers({
      directory,
      maxUploadBytes: 1_000,
      runtime: { requireSession: async () => ({ userId: 42 }), authenticatedPost: async () => { throw new ArkmePluginError('unsupported', 'old server', false, 404) }, stateStore: { recordReeditFileRefs: async () => [] } } as never,
      source: { openSourceRef: async () => ({ kind: 'send_to_self' }), sourceScopeKey: async () => 'self' } as never,
      media: { uploadLocalFile: async (_path: string, metadata: { fileName: string }) => ({
        ...metadata, fileAssetUid: `asset-${metadata.fileName}`,
      }) } as never,
      chat: {
        sendSourceRich: async (_sourceRef: string, _input: unknown, options: { recordUid: string }) => ({
          sourceRef: 'source', itemUid: options.recordUid, status: 1, localState: 'synced' as const,
        }),
        saveMessageLocation: async () => { throw new ArkmePluginError('location-offline', '位置服务暂不可用', true, 502) },
        readSource: async () => ({ items: [] }),
      } as never,
    })!
    const sourcePath = join(directory, 'normal.pdf'); await writeFile(sourcePath, 'normal.pdf')
    const file = await owner.stage(sourcePath, { fileName: 'normal.pdf', mimeType: 'application/pdf', size: 10 })

    await owner.enqueue({
      ...input([file.fileRef]),
      location: { latitude: 30.52, longitude: 114.31, capturedAtMillis: 100 },
    })
    await owner.settled()

    expect((await owner.tasks())[0]).toMatchObject({
      state: 'sent',
      result: { localState: 'synced', warningText: '消息已发送，但位置快照未写入：位置服务暂不可用' },
    })
  })
  it('rejects invalid amplitudes, cross-task refs, and non-audio background files', async () => {
    const f = await fixture(); const ordinary = await f.stage('a.pdf')
    const foreignRef = 'arkme-file-v1.00000000-0000-4000-8000-000000000099'

    await expect(f.owner.enqueue({
      ...input([ordinary.fileRef]),
      backgroundSound: { fileRefs: [foreignRef], amplitudes: [0.5] },
    })).rejects.toMatchObject({ code: 'background-sound-invalid' })
    await expect(f.owner.enqueue({
      ...input([ordinary.fileRef]),
      backgroundSound: { fileRefs: [ordinary.fileRef], amplitudes: [Number.NaN] },
    })).rejects.toMatchObject({ code: 'background-sound-invalid' })
    await expect(f.owner.enqueue({
      ...input([ordinary.fileRef]),
      backgroundSound: { fileRefs: [ordinary.fileRef], amplitudes: [1.01] },
    })).rejects.toMatchObject({ code: 'background-sound-invalid' })
    await expect(f.owner.enqueue({
      ...input([ordinary.fileRef]),
      backgroundSound: { fileRefs: [ordinary.fileRef], amplitudes: Array.from({ length: 4_097 }, () => 0.5) },
    })).rejects.toMatchObject({ code: 'background-sound-invalid' })
    await expect(f.owner.enqueue({
      ...input([ordinary.fileRef]),
      backgroundSound: { fileRefs: [ordinary.fileRef], amplitudes: [0.5] },
    })).rejects.toMatchObject({ code: 'background-sound-file-invalid' })
    expect(f.upload).not.toHaveBeenCalled()
  })
  it('rejects a background-only file task before source validation, persistence, or upload', async () => {
    const f = await fixture()
    const path = join(f.directory, 'background-only.m4a'); await writeFile(path, 'background')
    const background = await f.owner.stage(path, { fileName: 'background-only.m4a', mimeType: 'audio/mp4', size: 10 })

    await expect(f.owner.enqueue({
      ...input([background.fileRef]),
      content: {},
      backgroundSound: { fileRefs: [background.fileRef], amplitudes: [0.2, 0.6] },
    })).rejects.toMatchObject({ code: 'file-send-background-only-invalid' })
    expect(f.validateSource).not.toHaveBeenCalled()
    expect(f.upload).not.toHaveBeenCalled()
    expect(await f.owner.tasks()).toEqual([])
  })
  it('fences a queued send to the account captured by the composer', async () => {
    const f = await fixture(); const file = await f.stage('a.pdf')
    f.setUser(43)

    await expect(f.owner.enqueue({ ...input([file.fileRef]), expectedUserId: 42 }))
      .rejects.toMatchObject({ code: 'file-account-changed' })
    expect(f.validateSource).not.toHaveBeenCalled()
    expect(f.upload).not.toHaveBeenCalled()
    expect(await f.owner.tasks()).toEqual([])
  })
  it('deduplicates repeated acceptance and restores uncertain submissions without resending', async () => {
    const f = await fixture(); const a = await f.stage('a.pdf')
    f.send.mockResolvedValueOnce({ kind: 'owner_outcome_unknown' })
    const request = input([a.fileRef])
    const task = await f.owner.enqueue(request); await f.owner.settled()
    expect((await f.owner.enqueue(request)).taskRef).toBe(task.taskRef)
    const restored = new FileTransfers(f.directory, f.ports, 1000)
    expect((await restored.tasks())[0]!.state).toBe('uncertain')
    await expect(restored.retry(task.taskRef)).rejects.toMatchObject({ code: 'file-send-uncertain' })
    expect(f.send).toHaveBeenCalledTimes(1)
  })
  it('keeps a definitive provider rejection retryable with its safe error instead of calling it uncertain', async () => {
    const f = await fixture(); const file = await f.stage('a.pdf')
    f.send.mockResolvedValueOnce({
      kind: 'owner_not_accepted', code: 'arkme-code-2002', message: 'json: unknown field "file_type"',
    })
    const task = await f.owner.enqueue(input([file.fileRef])); await f.owner.settled()

    expect((await f.owner.tasks())[0]).toMatchObject({
      state: 'failed', errorCode: 'arkme-code-2002', error: 'json: unknown field "file_type"',
    })
    await f.owner.retry(task.taskRef); await f.owner.settled()
    expect(f.upload).toHaveBeenCalledTimes(1)
    expect(f.send).toHaveBeenCalledTimes(2)
    expect((await f.owner.tasks())[0]).toMatchObject({ state: 'sent' })
    expect((await f.owner.tasks())[0]).not.toHaveProperty('errorCode')
  })
  it('persists terminal permission rejection and does not retry it after restart', async () => {
    const f = await fixture(); const file = await f.stage('a.pdf')
    f.send.mockResolvedValueOnce({ kind: 'owner_not_accepted', code: 'arkme-code-1004', message: '对方已拒收消息', retryable: false })
    const task = await f.owner.enqueue(input([file.fileRef])); await f.owner.settled()
    expect((await f.owner.tasks())[0]).toMatchObject({ state: 'failed', retryable: false })
    const restored = new FileTransfers(f.directory, f.ports, 1000)
    await expect(restored.retry(task.taskRef)).rejects.toMatchObject({ code: 'arkme-code-1004' })
    expect(f.send).toHaveBeenCalledTimes(1)
  })
  it('keeps a retryable send failure uncertain and preserves its safe code for reconciliation', async () => {
    const f = await fixture(); const file = await f.stage('a.pdf')
    f.send.mockResolvedValueOnce({
      kind: 'owner_outcome_unknown', code: 'arkme-timeout', message: 'Arkme 服务请求超时',
    })
    const task = await f.owner.enqueue(input([file.fileRef])); await f.owner.settled()

    expect((await f.owner.tasks())[0]).toMatchObject({
      state: 'uncertain', errorCode: 'arkme-timeout', error: 'Arkme 服务请求超时',
    })
    await expect(f.owner.retry(task.taskRef)).rejects.toMatchObject({ code: 'file-send-uncertain' })
    expect(f.send).toHaveBeenCalledTimes(1)
  })
  it('keeps a preflight send failure recoverable instead of treating it as an unknown acknowledgement', async () => {
    const f = await fixture(); const file = await f.stage('a.pdf')
    f.send.mockResolvedValueOnce({ kind: 'owner_not_accepted', message: '成员校验暂时不可用' })

    const task = await f.owner.enqueue(input([file.fileRef])); await f.owner.settled()

    expect((await f.owner.tasks())[0]).toMatchObject({
      taskRef: task.taskRef,
      state: 'failed',
      error: '成员校验暂时不可用',
    })
    await expect(f.owner.retry(task.taskRef)).resolves.toMatchObject({ state: 'queued' })
    await f.owner.settled()
    expect((await f.owner.tasks())[0]!.state).toBe('sent')
    expect(f.send).toHaveBeenCalledTimes(2)
  })
  it('keeps an explicit owner rejection recoverable after entering the send phase', async () => {
    const f = await fixture(); const file = await f.stage('a.pdf')
    f.send.mockResolvedValueOnce({ kind: 'owner_not_accepted', message: '媒体载荷不合法' })

    const task = await f.owner.enqueue(input([file.fileRef])); await f.owner.settled()

    expect((await f.owner.tasks())[0]).toMatchObject({
      taskRef: task.taskRef,
      state: 'failed',
      error: '媒体载荷不合法',
    })
    await expect(f.owner.retry(task.taskRef)).resolves.toMatchObject({ state: 'queued' })
    await f.owner.settled()
  })
  it('prevents a blind retry only when the owner write result is genuinely unknown', async () => {
    const f = await fixture(); const file = await f.stage('a.pdf')
    f.send.mockResolvedValueOnce({ kind: 'owner_outcome_unknown' })

    const task = await f.owner.enqueue(input([file.fileRef])); await f.owner.settled()

    expect((await f.owner.tasks())[0]).toMatchObject({ taskRef: task.taskRef, state: 'uncertain' })
    await expect(f.owner.retry(task.taskRef)).rejects.toMatchObject({ code: 'file-send-uncertain' })
  })
  it('fails closed when a send port violates the explicit owner-outcome contract', async () => {
    const f = await fixture(); const file = await f.stage('a.pdf')
    f.send.mockRejectedValueOnce(new Error('unexpected adapter failure'))

    const task = await f.owner.enqueue(input([file.fileRef])); await f.owner.settled()

    expect((await f.owner.tasks())[0]).toMatchObject({ taskRef: task.taskRef, state: 'uncertain' })
    await expect(f.owner.retry(task.taskRef)).rejects.toMatchObject({ code: 'file-send-uncertain' })
  })
  it('does not claim completion at the end of a PUT', () => {
    expect(arkmeVisibleUploadFraction({ phase: 'completing', sentBytes: 100, totalBytes: 100 })).toBe(.99)
    expect(arkmeVisibleUploadFraction({ phase: 'ready', sentBytes: 100, totalBytes: 100 })).toBe(1)
  })
  it('reconciles a lost acknowledgement without uploading or sending again', async () => {
    const f = await fixture(); const file = await f.stage('a.pdf')
    f.send.mockResolvedValueOnce({ kind: 'owner_outcome_unknown' })
    const task = await f.owner.enqueue(input([file.fileRef])); await f.owner.settled()
    f.ports.reconcile = vi.fn(async request => ({ sourceRef: request.sourceRef, itemUid: request.recordUid, status: 1, localState: 'synced' }))
    expect((await f.owner.reconcile(task.taskRef)).state).toBe('sent')
    expect(f.upload).toHaveBeenCalledTimes(1); expect(f.send).toHaveBeenCalledTimes(1)
  })
  it('does not interpret absence from a recent page as a rejected send', async () => {
    const f = await fixture(); const file = await f.stage('a.pdf')
    f.send.mockResolvedValueOnce({ kind: 'owner_outcome_unknown' })
    const task = await f.owner.enqueue(input([file.fileRef])); await f.owner.settled()
    f.ports.reconcile = async () => undefined
    expect((await f.owner.reconcile(task.taskRef)).state).toBe('uncertain')
    await expect(f.owner.retry(task.taskRef)).rejects.toMatchObject({ code: 'file-send-uncertain' })
  })
  it('deduplicates concurrent original reception and never promotes partial files', async () => {
    const f = await fixture()
    const ref = 'arkme-media-v1.fixture'
    let finish!: () => void
    f.ports.fetchMedia = vi.fn(async () => {
      await new Promise<void>(resolve => { finish = resolve })
      return { response: new Response('abc', { headers: { 'content-length': '5' } }), descriptor: { fileName: 'a.pdf', mimeType: 'application/pdf', size: 5 } }
    })
    await f.owner.reception(ref, true); await f.owner.reception(ref, true)
    expect(f.ports.fetchMedia).toHaveBeenCalledTimes(1)
    finish(); await f.owner.settled()
    expect(await f.owner.reception(ref)).toMatchObject({ state: 'failed' })
    expect(await f.owner.files()).toEqual([])
    f.ports.fetchMedia = vi.fn(async () => ({ response: new Response('abc'), descriptor: { fileName: 'a.pdf', mimeType: 'application/pdf', size: 3 } }))
    await f.owner.reception(ref, true); await f.owner.settled()
    expect(await f.owner.reception(ref)).toMatchObject({ state: 'ready', file: { size: 3 } })
    await f.owner.reception(ref, true)
    expect(f.ports.fetchMedia).toHaveBeenCalledTimes(1)
    f.setUser(43)
    expect(await f.owner.reception(ref)).toMatchObject({ state: 'missing' })
  })
  it('does not rebind a staged import or queued send to another account', async () => {
    const f = await fixture(); const file = await f.stage('a.pdf')
    const local = await f.owner.readLocal(file.fileRef)
    f.setUser(43)
    await expect(f.owner.stage(local.path, file, 42)).rejects.toMatchObject({ code: 'file-account-changed' })
    expect(await f.owner.files()).toEqual([])
    f.setUser(42)
    f.upload.mockImplementationOnce(async (_path, metadata) => { f.setUser(43); return { ...metadata, fileAssetUid: 'asset-12345678' } })
    await f.owner.enqueue(input([file.fileRef])); await f.owner.settled()
    expect(f.send).not.toHaveBeenCalled()
    f.setUser(42); expect((await f.owner.tasks())[0]!.state).toBe('failed')
  })
  it('accepts bounded bytes instead of arbitrary host paths and validates media headers', async () => {
    const f = await fixture()
    await expect(f.owner.stageBytes('/etc/passwd', { fileName: 'a.txt', mimeType: 'text/plain' })).rejects.toMatchObject({ code: 'file-tool-input-invalid' })
    await expect(f.owner.stageBytes('YWJj', { fileName: 'a.txt', mimeType: 'text/plain\r\nx-test: injected' })).rejects.toMatchObject({ code: 'file-input-invalid' })
    expect(await f.owner.stageBytes('YWJj', { fileName: 'a.txt', mimeType: 'text/plain' })).toMatchObject({ size: 3, fileKind: 4 })
    expect(f.upload).not.toHaveBeenCalled()
  })
  it('guards active references and removes only local tasks and unused files', async () => {
    const f = await fixture(); const file = await f.stage('a.pdf')
    const task = await f.owner.enqueue(input([file.fileRef])); await f.owner.settled()
    await expect(f.owner.remove(file.fileRef)).rejects.toMatchObject({ code: 'file-in-use' })
    await f.owner.discard(task.taskRef); await f.owner.remove(file.fileRef)
    expect(await f.owner.tasks()).toEqual([]); expect(await f.owner.files()).toEqual([])
    expect(f.send).toHaveBeenCalledTimes(1)
  })
  it('does not hide a terminal task in memory when its discard cannot be persisted', async () => {
    const f = await fixture(); const file = await f.stage('a.pdf')
    const task = await f.owner.enqueue(input([file.fileRef])); await f.owner.settled()
    const statePath = join(f.directory, '42', 'state.json')
    await rm(statePath)
    await mkdir(statePath)

    await expect(f.owner.discard(task.taskRef)).rejects.toBeDefined()

    expect(await f.owner.tasks()).toContainEqual(expect.objectContaining({ taskRef: task.taskRef, state: 'sent' }))
  })
})

describe('long article files', () => {
  it.each([10, 21, 100])('uploads %i images in order with at most three in flight and caches retries', async count => {
    const f = await fixture()
    const refs: string[] = []
    for (let i = 0; i < count; i++) {
      const path = join(f.directory, `image-${i}.png`)
      await writeFile(path, `image-${i}`)
      const file = await f.owner.stageLongArticleImage(path, { fileName: `image-${i}.png`, mimeType: 'image/png', size: (await readFile(path)).length })
      refs.push(file.fileRef)
    }
    let running = 0; let peak = 0
    f.upload.mockImplementation(async (_path, file) => {
      peak = Math.max(peak, ++running)
      await new Promise(resolve => setTimeout(resolve, 1))
      running--
      return { ...file, fileAssetUid: `asset-${file.fileName}` }
    })
    const assets = await f.owner.uploadLongArticleImages(refs)
    expect(peak).toBeLessThanOrEqual(3)
    expect(assets.map(asset => asset.fileName)).toEqual(Array.from({length: count}, (_, i) => `image-${i}.png`))
    await f.owner.uploadLongArticleImages(refs)
    expect(f.upload).toHaveBeenCalledTimes(count)
    await expect(f.owner.uploadRefs(refs)).rejects.toMatchObject({code:'file-upload-invalid'})
  })
  it('rejects oversized and empty images before staging and accepts the exact limit', async () => {
    const f = await fixture()
    const path = join(f.directory, 'limit.png')
    await writeFile(path, Buffer.alloc(1000))
    await expect(f.owner.stageLongArticleImage(path, {fileName:'limit.png',mimeType:'image/png',size:1000})).resolves.toMatchObject({size:1000})
    await writeFile(path, Buffer.alloc(1001))
    await expect(f.owner.stageLongArticleImage(path, {fileName:'limit.png',mimeType:'image/png',size:1001})).resolves.toMatchObject({size:1001})
    await expect(f.owner.stageLongArticleImage(path, {fileName:'limit.png',mimeType:'image/png',size:50 * 1024 * 1024 + 1})).rejects.toMatchObject({code:'file-input-invalid'})
    await expect(f.owner.stageLongArticleImage(path, {fileName:'limit.png',mimeType:'image/png',size:0})).rejects.toMatchObject({code:'file-input-invalid'})
  })
})

it('keeps long article and ordinary staging independent after restart', async () => {
  const f = await fixture()
  const path = join(f.directory, 'tiny.png')
  await writeFile(path, 'x')
  for (let i = 0; i < 257; i++) await f.owner.stageLongArticleImage(path, { fileName:`${i}.png`,mimeType:'image/png',size:1 })
  expect(await f.owner.files()).toHaveLength(257)
  const restarted = new FileTransfers(f.directory, f.ports, 1000)
  expect(await restarted.files()).toHaveLength(257)
  await expect(f.stage('ordinary.pdf')).resolves.toMatchObject({fileName:'ordinary.pdf'})
}, bulkFileLifecycleTimeout)

it('identifies the exact long article image when upload or fixed-limit validation fails', async () => {
  const f=await fixture(); const path=join(f.directory,'failed.png'); await writeFile(path,'image bytes')
  const file=await f.owner.stageLongArticleImage(path,{fileName:'failed.png',mimeType:'image/png',size:11})
  f.upload.mockRejectedValue(new ArkmePluginError('upstream-upload-rejected','upload failed',true,503))
  await expect(f.owner.uploadLongArticleImages([file.fileRef])).rejects.toMatchObject({code:'upstream-upload-rejected',imageFailures:[{fileRef:file.fileRef,fileName:'failed.png',phase:'upload'}]})
  const statePath=join(f.directory,'42','state.json'); const state=JSON.parse(await readFile(statePath,'utf8'))
  state.files[file.fileRef].size=50 * 1024 * 1024 + 1; await writeFile(statePath,JSON.stringify(state))
  const restarted=new FileTransfers(f.directory,f.ports,1000)
  await expect(restarted.uploadLongArticleImages([file.fileRef])).rejects.toMatchObject({imageFailures:[{fileRef:file.fileRef,fileName:'failed.png',phase:'validation'}]})
})

it('preserves cloud and local attachment order through the durable file owner', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'arkme mixed composer ')); directories.push(directory)
  const sendSourceRich = vi.fn(async (_ref: string, _content: unknown, options: { recordUid: string }) => ({ sourceRef: 'source', itemUid: options.recordUid, status: 1, localState: 'synced' as const }))
  const owner = createArkmeFileTransfers({ directory, maxUploadBytes: 1000,
    runtime: { requireSession: async () => ({ userId: 42 }), authenticatedPost: async () => { throw new ArkmePluginError('unsupported', 'old server', false, 404) }, stateStore: { recordReeditFileRefs: async () => [], arkoFileRefs: async () => [] } } as never,
    source: { openSourceRef: async () => ({ kind: 'send_to_self' }), sourceScopeKey: async () => 'self' } as never,
    media: { uploadLocalFile: async (_path: string, metadata: object) => ({ ...metadata, fileAssetUid: 'uploaded-local' }) } as never,
    chat: { sendSourceRich, readSource: async () => ({ items: [] }) } as never,
  })!
  const file = await owner.stageBytes(Buffer.from('file').toString('base64'), { fileName: '本地.pdf', mimeType: 'application/pdf' })
  const cloud = { fileAssetUid: 'cloud-asset', fileName: '云端.pdf', mimeType: 'application/pdf', size: 10, fileKind: 4 as const }
  const command = { ...input([file.fileRef]), content: { textContent: '一起发送', assets: [cloud] }, attachmentOrder: [file.fileRef, cloud.fileAssetUid] }
  await owner.enqueue(command); await owner.settled()
  expect(sendSourceRich).toHaveBeenCalledWith('source', expect.objectContaining({ assets: [expect.objectContaining({ fileAssetUid: 'uploaded-local' }), cloud] }), expect.anything())
  await expect(owner.enqueue({ ...command, attachmentOrder: [...command.attachmentOrder].reverse() })).rejects.toMatchObject({ code: 'file-send-conflict' })
})

it('retains local previews for both pending and ready blocks as progressive uploads settle', async () => {
  const f = await fixture(), file = await f.stage('paper.pdf')
  const task = await f.owner.enqueue(input([file.fileRef])); await f.owner.settled()
  const finished = (await f.owner.tasks())[0]!
  finished.delivery = 'progressive'
  finished.files[0]!.attachmentUid = 'slot'
  const item = { ...fileTaskTimelineItem(finished), contentBlocks: [
    { kind: 'file' as const, mediaRef: '', attachmentUid: 'slot', attachmentState: 'pending' as const, fileName: file.fileName, mimeType: file.mimeType, size: file.size, sortOrder: 0 },
    { kind: 'file' as const, mediaRef: 'remote', fileAssetUid: finished.files[0]!.asset!.fileAssetUid, fileName: file.fileName, mimeType: file.mimeType, size: file.size, sortOrder: 1 },
  ] }
  expect(bindSentFileTaskLocals(item, [finished]).contentBlocks?.map(block => block.localFileRef)).toEqual([file.fileRef, file.fileRef])
  expect(bindSentFileTaskLocals(item, [])).toBe(item)
})

it('binds same-name pending previews by attachment identity after remote reordering', async () => {
  const f = await fixture(), a = await f.stage('same.pdf'), b = await f.stage('same.pdf')
  await f.owner.enqueue(input([a.fileRef, b.fileRef])); await f.owner.settled()
  const task = (await f.owner.tasks())[0]!
  task.delivery = 'progressive'
  Object.assign(task.files[0]!, { attachmentUid: 'slot-a' })
  Object.assign(task.files[1]!, { attachmentUid: 'slot-b' })
  const item = { ...fileTaskTimelineItem(task), contentBlocks: [
    { kind: 'file' as const, mediaRef: '', attachmentUid: 'slot-b', attachmentState: 'pending' as const, fileName: b.fileName, mimeType: b.mimeType, size: b.size, sortOrder: 0 },
  ] }
  const block = bindSentFileTaskLocals(item, [task]).contentBlocks![0]!
  expect(block.localFileRef).toBe(b.fileRef)
  expect(block.sortOrder).toBe(0)
})

it('refreshes stale sendAtMillis (>5m) when retrying a failed send_to_self plain-text queue task', async () => {
  const baseTime = 1_700_000_000_000
  const retryTime = baseTime + 6 * 60 * 1000
  let now = baseTime
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
  try {
    const dir = await mkdtemp(join(tmpdir(), 'arkme-file-transfer-stale-sendat-'))
    let attempt = 0
    const sentTimes: number[] = []
    const sendSourceRich = vi.fn(async (_sourceRef: string, content: { sendAtMillis?: number }) => {
      attempt += 1
      if (typeof content.sendAtMillis === 'number') sentTimes.push(content.sendAtMillis)
      if (attempt === 1) {
        throw new ArkmePluginError('network-offline', '网络已断开', true, 503)
      }
      return { sourceRef: 'source', itemUid: 'record-stale-1', status: 1, localState: 'synced' as const }
    })
    const owner = createArkmeFileTransfers({
      directory: dir,
      maxUploadBytes: 1024 * 1024,
      runtime: {
        orderedChatSendsReady: () => true,
        runOrderedChatSends: async (actions: Array<() => Promise<void>>) => { for (const action of actions) await action() },
        requireSession: async () => ({ userId: 42 }),
        stateStore: { recordReeditFileRefs: async () => [], arkoFileRefs: async () => [] },
      } as never,
      source: { openSourceRef: async () => ({ kind: 'send_to_self' }), sourceScopeKey: async () => 'self' } as never,
      media: {} as never,
      chat: { sendSourceRich, confirmSourceSend: vi.fn(async () => false) } as never,
    })!
    const command = {
      sourceRef: 'source',
      recordUid: 'ccfe56ca-4d7a-4c95-b383-fce1c65a635b',
      relationUid: '11fe56ca-4d7a-4c95-b383-fce1c65a635b',
      fileRefs: [],
      content: { textContent: 'offline quick note', sendAtMillis: baseTime },
    }
    const queued = await owner.enqueue(command)
    await owner.settled()
    expect(sentTimes).toEqual([baseTime])

    now = retryTime
    await owner.retry(queued.taskRef)
    await owner.settled()

    expect(sentTimes).toEqual([baseTime, retryTime])
    const finalTask = (await owner.tasks()).find(t => t.taskRef === queued.taskRef)!
    expect(finalTask.state).toBe('sent')
    expect(finalTask.createdAtMillis).toBe(baseTime)
    expect(finalTask.content.sendAtMillis).toBe(baseTime)
    // Idempotent re-call with original sendAtMillis does not throw file-send-conflict
    const replay = await owner.enqueue(command)
    expect(replay.taskRef).toBe(queued.taskRef)

    // When server already saved the record (e.g. 50001 partial projection failure),
    // >5m retry preserves original baseTime so idempotent create replay avoids 40001 conflict.
    now = baseTime
    const partialSentTimes: number[] = []
    let partialAttempt = 0
    const partialOwner = createArkmeFileTransfers({
      directory: await mkdtemp(join(tmpdir(), 'arkme-file-transfer-50001-')),
      maxUploadBytes: 1024 * 1024,
      runtime: {
        orderedChatSendsReady: () => true,
        runOrderedChatSends: async (actions: Array<() => Promise<void>>) => { for (const action of actions) await action() },
        requireSession: async () => ({ userId: 42 }),
        stateStore: { recordReeditFileRefs: async () => [], arkoFileRefs: async () => [] },
      } as never,
      source: { openSourceRef: async () => ({ kind: 'send_to_self' }), sourceScopeKey: async () => 'self' } as never,
      media: {} as never,
      chat: {
        sendSourceRich: vi.fn(async (_sourceRef: string, content: { sendAtMillis?: number }) => {
          partialAttempt += 1
          if (typeof content.sendAtMillis === 'number') partialSentTimes.push(content.sendAtMillis)
          if (partialAttempt === 1) throw new ArkmePluginError('arkme-code-50001', 'projection busy', true, 502)
          return { sourceRef: 'source', itemUid: 'record-50001', status: 1, localState: 'synced' as const }
        }),
        confirmSourceSend: vi.fn(async () => ({ sourceRef: 'source', itemUid: 'record-50001', status: 1, localState: 'synced' as const })),
      } as never,
    })!
    const partialTask = await partialOwner.enqueue({
      sourceRef: 'source',
      recordUid: '22fe56ca-4d7a-4c95-b383-fce1c65a635b',
      relationUid: '33fe56ca-4d7a-4c95-b383-fce1c65a635b',
      fileRefs: [],
      content: { textContent: '50001 partial note', sendAtMillis: baseTime },
    })
    await partialOwner.settled()
    now = retryTime
    await partialOwner.retry(partialTask.taskRef)
    await partialOwner.settled()
    expect(partialSentTimes).toEqual([baseTime, baseTime])
  } finally {
    clock.mockRestore()
  }
})
