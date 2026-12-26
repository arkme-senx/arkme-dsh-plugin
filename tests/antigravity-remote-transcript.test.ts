import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

const { openMock } = vi.hoisted(() => ({ openMock: vi.fn<typeof import('node:fs/promises').open>() }))
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  openMock.mockImplementation((...args) => actual.open(...args))
  return { ...actual, open: (...args: Parameters<typeof actual.open>) => openMock(...args) }
})

import { AntigravityRemoteDispatchController } from '../src/antigravity-remote-dispatch.js'

const tempDirs: string[] = []
afterEach(() => {
  openMock.mockClear()
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

it('skips fs.promises.open completely when transcript size/mtime/inode are unchanged', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'agy-transcript-skip-'))
  tempDirs.push(root)
  const homeDir = path.join(root, 'home')
  const stateDir = path.join(root, 'state')
  const convId = 'conv-skip-1'
  const logDir = path.join(homeDir, '.gemini', 'antigravity', 'brain', convId, '.system_generated', 'logs')
  mkdirSync(logDir, { recursive: true })
  mkdirSync(stateDir, { recursive: true })
  writeFileSync(
    path.join(logDir, 'transcript.jsonl'),
    JSON.stringify({ step_index: 0, type: 'USER_INPUT', created_at: '2026-12-25T01:00:00Z', content: '<USER_REQUEST>once</USER_REQUEST>' }) + '\n',
  )
  writeFileSync(path.join(stateDir, 'antigravity-remote-dispatch.json'), JSON.stringify({
    version: 1,
    accounts: {
      'prod:92': {
        enabled: true,
        workspaceTeamId: 92,
        sourceId: 'src_92',
        ingestToken: 'agt_92',
        ingestOwnerUserId: 92,
        ingestEnvironment: 'prod',
        ingestApiOrigin: 'https://team.jotmo.cc',
        dispatchedConversations: [
          { conversationId: convId, title: '跳过测试', createdAt: 1, lastSyncedLineCount: 0, nextSeq: 2 },
        ],
      },
    },
  }))
  const controller = new AntigravityRemoteDispatchController({
    environment: 'prod',
    stateDirectory: stateDir,
    teamBaseUrl: 'https://team.jotmo.cc',
    homeDir,
    platform: 'darwin',
    service: {
      currentAccountScope: async () => ({ scope: 'prod:92', userId: 92 }),
      resolveAccessToken: async () => 'jwt_92',
      listBots: async () => ({ items: [] }),
      createBot: async () => { throw new Error('unused') },
      manageBotProfile: async () => { throw new Error('unused') },
      revealManagedBotToken: async () => { throw new Error('unused') },
    },
    fetchImpl: (async () => new Response(JSON.stringify({ code: 200, data: { accepted: 1 } }), { status: 200 })) as typeof fetch,
    isPidAlive: () => false,
  })
  try {
    await controller.syncAllowlistedConversations('prod:92')
    expect(openMock).toHaveBeenCalledTimes(1)
    await controller.syncAllowlistedConversations('prod:92')
    expect(openMock).toHaveBeenCalledTimes(1)
  } finally {
    controller.dispose()
  }
})
