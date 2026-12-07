import { recordingImportBatchID } from '../src/recording-workflow-contract.js'
const testBatchID = recordingImportBatchID()
import { createServer, request, type Server } from 'node:http'
import { mkdtemp, readFile, readdir, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createArkmeRecordingImportHandler,
  scavengeRecordingImportTemporaryFiles,
  type ArkmeRecordingImportRouteOptions,
} from '../src/recording-import-routes.js'

const servers: Server[] = []
afterEach(async () => await Promise.all(servers.splice(0).map(async server => await new Promise<void>(resolve => server.close(() => resolve())))))

async function rawRequest(port: number, options: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  return await new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request({
      hostname: '127.0.0.1', port, path: '/recording/import', method: options.method ?? 'POST', headers: options.headers,
    }, response => {
      const chunks: Buffer[] = []
      response.on('data', chunk => { chunks.push(Buffer.from(chunk)) })
      response.on('end', () => { resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }) })
    })
    req.on('error', reject)
    if (options.body !== undefined) req.write(options.body)
    req.end()
  })
}

function routeService(acceptRecordingImport: (...args: never[]) => unknown) {
  return {
    async recordingImportUserId() { return 42 },
    acceptRecordingImport,
  }
}

describe('recording import route', () => {
  it('checks an account-scoped receipt without reading the source or creating an upload file', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-receipt-'))
    const taskId = recordingImportBatchID()
    const acceptRecordingImport = vi.fn()
    const recordingImportReceipt = vi.fn(async () => ({ importRef: 'already-accepted', phase: 'accepted' }))
    const options: ArkmeRecordingImportRouteOptions = { expectedPort: 0, allowNonLoopback: false, temporaryDirectory: root }
    const handler = createArkmeRecordingImportHandler({ ...routeService(acceptRecordingImport), recordingImportReceipt } as never, options)
    const server = createServer((req, res) => { void handler(req, res) })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('missing port')
    options.expectedPort = address.port
    const headers = { origin: `http://127.0.0.1:${address.port}`, 'x-arkme-import-task': taskId, 'x-arkme-import-lookup': '1' }
    const response = await rawRequest(address.port, { headers })
    expect(response.status).toBe(200)
    expect(JSON.parse(response.body)).toMatchObject({ ok: true, value: { importRef: 'already-accepted' } })
    expect(recordingImportReceipt).toHaveBeenCalledWith(taskId, 42)
    await expect(rawRequest(address.port, { headers: { ...headers, 'x-arkme-import-task': 'invalid' } })).resolves.toMatchObject({ status: 409 })
    await expect(rawRequest(address.port, { headers: { ...headers, origin: 'https://other.example' } })).resolves.toMatchObject({ status: 403 })
    expect(recordingImportReceipt).toHaveBeenCalledTimes(1)
    expect(acceptRecordingImport).not.toHaveBeenCalled()
    expect(await readdir(root)).toEqual([])
  })

  it('streams an account-scoped temporary file into the recording service', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-route-'))
    const acceptRecordingImport = vi.fn(async (path: string) => {
      expect(await readFile(path, 'utf8')).toBe('recording-bytes')
      return { importRef: 'opaque', revision: 1, phase: 'prepared', progress: 0 }
    })
    const options: ArkmeRecordingImportRouteOptions = {
      expectedPort: 0, allowNonLoopback: false, temporaryDirectory: root,
    }
    const handler = createArkmeRecordingImportHandler(routeService(acceptRecordingImport) as never, options)
    const server = createServer((req, res) => { void handler(req, res) })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('missing port')
    options.expectedPort = address.port

    const response = await fetch(`http://127.0.0.1:${String(address.port)}/recording/import`, {
      method: 'POST',
      headers: {
        'content-type': 'audio/wav',
        origin: `http://127.0.0.1:${String(address.port)}`,
        'x-arkme-file-name': encodeURIComponent('会议.wav'),
        'x-arkme-start-at': '1725000000000',
        'x-arkme-belong-user': '42',
        'x-arkme-recording-kind': '1',
        'x-arkme-import-batch': encodeURIComponent(JSON.stringify({ batchId: testBatchID, itemIndex: 1, itemCount: 2, timeZone: 'Asia/Shanghai' })),
      },
      body: Buffer.from('recording-bytes'),
    })
    expect(response.status).toBe(202)
    await expect(response.json()).resolves.toMatchObject({ ok: true, value: { importRef: 'opaque' } })
    expect(acceptRecordingImport).toHaveBeenCalledWith(expect.stringMatching(/\.upload$/), expect.objectContaining({
      batch: { batchId: testBatchID, itemIndex: 1, itemCount: 2, timeZone: 'Asia/Shanghai' },
      fileName: '会议.wav', mimeType: 'audio/wav', fileSize: 15,
      startAtMillis: 1_725_000_000_000, recordingKind: 1, sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    }), 42)
    const temporaryPath = acceptRecordingImport.mock.calls[0]?.[0]
    expect((await stat(temporaryPath!)).mode & 0o777).toBe(0o600)
  })

  it('passes the desktop Unix epoch import lower bound through to the recording service', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-route-epoch-'))
    const acceptRecordingImport = vi.fn(async () => ({
      importRef: 'opaque', revision: 1, phase: 'prepared', progress: 0,
    }))
    const options: ArkmeRecordingImportRouteOptions = {
      expectedPort: 0, allowNonLoopback: false, temporaryDirectory: root,
    }
    const handler = createArkmeRecordingImportHandler(routeService(acceptRecordingImport) as never, options)
    const server = createServer((req, res) => { void handler(req, res) })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('missing port')
    options.expectedPort = address.port
    const lowerBound = 0

    const response = await fetch(`http://127.0.0.1:${String(address.port)}/recording/import`, {
      method: 'POST',
      headers: {
        'content-type': 'audio/wav', origin: `http://127.0.0.1:${String(address.port)}`,
        'x-arkme-file-name': 'voice.wav', 'x-arkme-start-at': String(lowerBound), 'x-arkme-belong-user': '0',
      },
      body: Buffer.from('recording-bytes'),
    })

    expect(response.status).toBe(202)
    expect(acceptRecordingImport).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      startAtMillis: lowerBound, recordingKind: 0,
    }), 42)
  })

  it('rejects unsupported metadata before writing an owner job', async () => {
    const acceptRecordingImport = vi.fn()
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-route-'))
    const options: ArkmeRecordingImportRouteOptions = {
      expectedPort: 0, allowNonLoopback: false, temporaryDirectory: root,
    }
    const handler = createArkmeRecordingImportHandler(routeService(acceptRecordingImport) as never, options)
    const server = createServer((req, res) => { void handler(req, res) })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('missing port')
    options.expectedPort = address.port

    const response = await fetch(`http://127.0.0.1:${String(address.port)}/recording/import`, {
      method: 'POST',
      headers: {
        'content-type': 'video/mp4', origin: `http://127.0.0.1:${String(address.port)}`,
        'x-arkme-file-name': 'movie.mp4', 'x-arkme-start-at': '1725000000000', 'x-arkme-belong-user': '42',
      },
      body: Buffer.from('bad'),
    })
    expect(response.status).toBe(400)
    expect(acceptRecordingImport).not.toHaveBeenCalled()
  })

  it('rejects wrong methods, missing length and declared oversize before creating a temporary file', async () => {
    const acceptRecordingImport = vi.fn()
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-route-'))
    const options: ArkmeRecordingImportRouteOptions = {
      expectedPort: 0, allowNonLoopback: false, temporaryDirectory: root,
    }
    const handler = createArkmeRecordingImportHandler(routeService(acceptRecordingImport) as never, options)
    const server = createServer((req, res) => { void handler(req, res) })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('missing port')
    options.expectedPort = address.port
    const baseHeaders = {
      origin: `http://127.0.0.1:${String(address.port)}`,
      'content-type': 'audio/wav',
      'x-arkme-file-name': 'voice.wav',
      'x-arkme-start-at': '1725000000000',
      'x-arkme-belong-user': '42',
    }

    await expect(rawRequest(address.port, { method: 'GET' })).resolves.toMatchObject({ status: 405 })
    await expect(rawRequest(address.port, { headers: baseHeaders })).resolves.toMatchObject({ status: 400 })
    await expect(rawRequest(address.port, {
      headers: { ...baseHeaders, 'content-length': '5', 'x-arkme-start-at': '' }, body: 'voice',
    })).resolves.toMatchObject({ status: 400 })
    await expect(rawRequest(address.port, {
      headers: { ...baseHeaders, 'content-length': '5', 'x-arkme-belong-user': '' }, body: 'voice',
    })).resolves.toMatchObject({ status: 400 })
    await expect(rawRequest(address.port, {
      headers: { ...baseHeaders, 'content-length': '5', 'x-arkme-recording-kind': '2' }, body: 'voice',
    })).resolves.toMatchObject({ status: 400 })
    await expect(rawRequest(address.port, {
      headers: { ...baseHeaders, 'content-length': String(1024 * 1024 * 1024 + 1) },
    })).resolves.toMatchObject({ status: 400 })
    expect(acceptRecordingImport).not.toHaveBeenCalled()
    expect(await readdir(root)).toEqual([])
  })

  it('reports a bounded internal error when its private temporary directory cannot be created', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-route-'))
    const blocked = join(root, 'not-a-directory')
    await writeFile(blocked, 'occupied')
    const options: ArkmeRecordingImportRouteOptions = {
      expectedPort: 0, allowNonLoopback: false, temporaryDirectory: blocked,
    }
    const handler = createArkmeRecordingImportHandler(routeService(vi.fn()) as never, options)
    const server = createServer((req, res) => { void handler(req, res) })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('missing port')
    options.expectedPort = address.port

    const response = await fetch(`http://127.0.0.1:${String(address.port)}/recording/import`, {
      method: 'POST',
      headers: {
        'content-type': 'audio/wav', origin: `http://127.0.0.1:${String(address.port)}`,
        'x-arkme-file-name': 'voice.wav', 'x-arkme-start-at': '1725000000000', 'x-arkme-belong-user': '42',
      },
      body: Buffer.from('recording-bytes'),
    })
    expect(response.status).toBe(500)
    await expect(response.json()).resolves.toMatchObject({
      ok: false,
      error: { code: 'recording-import-internal-error', retryable: true },
    })
  })

  it('requires the same loopback Origin for the raw-file mutation route', async () => {
    const acceptRecordingImport = vi.fn()
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-route-'))
    const options: ArkmeRecordingImportRouteOptions = {
      expectedPort: 0, allowNonLoopback: false, temporaryDirectory: root,
    }
    const handler = createArkmeRecordingImportHandler(routeService(acceptRecordingImport) as never, options)
    const server = createServer((req, res) => { void handler(req, res) })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('missing port')
    options.expectedPort = address.port

    for (const origin of [undefined, 'https://attacker.example']) {
      const response = await fetch(`http://127.0.0.1:${String(address.port)}/recording/import`, {
        method: 'POST',
        headers: {
          'content-type': 'audio/wav',
          ...(origin === undefined ? {} : { origin }),
          'x-arkme-file-name': 'voice.wav', 'x-arkme-start-at': '1725000000000', 'x-arkme-belong-user': '42',
        },
        body: Buffer.from('voice'),
      })
      expect(response.status).toBe(403)
    }
    expect(acceptRecordingImport).not.toHaveBeenCalled()
  })

  it('cleans the private temporary file when owner acceptance fails', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-route-'))
    const options: ArkmeRecordingImportRouteOptions = {
      expectedPort: 0, allowNonLoopback: false, temporaryDirectory: root,
    }
    const handler = createArkmeRecordingImportHandler(routeService(async () => {
      throw new Error('owner unavailable')
    }) as never, options)
    const server = createServer((req, res) => { void handler(req, res) })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (address === null || typeof address === 'string') throw new Error('missing port')
    options.expectedPort = address.port

    const response = await fetch(`http://127.0.0.1:${String(address.port)}/recording/import`, {
      method: 'POST',
      headers: {
        'content-type': 'audio/wav', origin: `http://127.0.0.1:${String(address.port)}`,
        'x-arkme-file-name': 'voice.wav', 'x-arkme-start-at': '1725000000000', 'x-arkme-belong-user': '42',
      },
      body: Buffer.from('recording-bytes'),
    })
    expect(response.status).toBe(500)
    expect(await readdir(root)).toEqual([])
  })

  it('scavenges only stale recording upload files after an abnormal exit', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-route-'))
    const stale = join(root, 'stale.upload')
    const fresh = join(root, 'fresh.upload')
    const unrelated = join(root, 'keep.txt')
    await Promise.all([writeFile(stale, 'stale'), writeFile(fresh, 'fresh'), writeFile(unrelated, 'keep')])
    await utimes(stale, new Date(1_000), new Date(1_000))

    await expect(scavengeRecordingImportTemporaryFiles(root, 100_000, 10_000)).resolves.toBe(1)
    expect((await readdir(root)).sort()).toEqual(['fresh.upload', 'keep.txt'])
  })

  it('never scavenges a stale file that is still referenced by a resumable job', async () => {
    const root = await mkdtemp(join(tmpdir(), 'arkme-recording-route-'))
    const protectedUpload = join(root, 'protected.upload')
    const orphan = join(root, 'orphan.upload')
    await Promise.all([writeFile(protectedUpload, 'active'), writeFile(orphan, 'orphan')])
    await Promise.all([
      utimes(protectedUpload, new Date(1_000), new Date(1_000)),
      utimes(orphan, new Date(1_000), new Date(1_000)),
    ])

    await expect(scavengeRecordingImportTemporaryFiles(
      root, 100_000, 10_000, new Set([protectedUpload]),
    )).resolves.toBe(1)
    expect(await readdir(root)).toEqual(['protected.upload'])
  })
})

it.each([
  [{kind:'archive-time-zone-v1',timeZone:'Asia/Shanghai'},202],
  [{kind:'archive-time-zone-v1',timeZone:'invalid'},400],
  [{kind:'archive-time-zone-v1',timeZone:'Asia/Shanghai',batchId:'broken'},400],
  [{timeZone:'Asia/Shanghai'},400],
])('keeps the native v1 archive-zone envelope distinct from a damaged workflow batch: %j',async(transport,status)=>{
  const root=await mkdtemp(join(tmpdir(),'arkme-archive-envelope-')),accept=vi.fn(async()=>({importRef:'local-test'}))
  const options={expectedPort:0,allowNonLoopback:false,temporaryDirectory:root}
  const handler=createArkmeRecordingImportHandler(routeService(accept) as never,options)
  const server=createServer((req,res)=>{void handler(req,res)});servers.push(server)
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  const port=(server.address() as {port:number}).port;options.expectedPort=port
  const response=await rawRequest(port,{headers:{origin:`http://127.0.0.1:${port}`,'content-type':'audio/wav','content-length':'5',
    'x-arkme-file-name':'test.wav','x-arkme-start-at':'1796256000000','x-arkme-belong-user':'42','x-arkme-recording-kind':'3',
    'x-arkme-import-batch':encodeURIComponent(JSON.stringify(transport))},body:'bytes'})
  expect(response.status).toBe(status)
  if(status===202){expect(accept.mock.calls[0]![1]).toMatchObject({timeZone:'Asia/Shanghai'});expect(accept.mock.calls[0]![1]).not.toHaveProperty('batch')}
  else{expect(accept).not.toHaveBeenCalled();expect(await readdir(root)).toEqual([])}
})
