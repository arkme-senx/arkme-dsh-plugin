import { describe, expect, it, vi } from 'vitest'
import { sharedRecordingDetailToolModule } from '../src/tools/business/conversation/shared-recording-detail.js'
import { parseDayRecapInput } from '../src/day-recap.js'

const start = Date.parse('2026-10-10T09:00:00+08:00')
const opts = () => ({ signal: new AbortController().signal })
const detail = { sourceDigest: 'digest-1', title: '产品讨论', summary: '讨论计划', transcript: '甲：先完成权限校验。\n乙：明天联调。', sharedByUserId: 7, sharedAtMillis: start + 86400000, displayAtMillis: start, endAtMillis: start + 3600000, timeRangeText: '09:00–10:00', transcriptAvailable: true, participants: [] }

describe('shared recording Agent reads', () => {
  it('paginates complete text without splitting emoji and reauthorizes every chunk', async () => {
    const sharedRecordingDetail = vi.fn(async () => ({ ...detail, transcript: '甲😀乙丙' }))
    const tool = sharedRecordingDetailToolModule.create({ sharedRecordingDetail } as never)
    const result = await tool.execute({ detail_ref: 'sealed', limit: 2 }, opts() as never) as string
    expect(result).toContain('甲😀')
    expect(result).toContain('"next_offset": 2')
    expect(await tool.execute({ detail_ref: 'sealed', limit: 2, offset: 2 }, opts() as never)).toContain('乙丙')
    sharedRecordingDetail.mockRejectedValueOnce(new Error('revoked'))
    await expect(tool.execute({ detail_ref: 'sealed', offset: 2 }, opts() as never)).rejects.toThrow('revoked')
    expect(sharedRecordingDetail).toHaveBeenCalledTimes(3)
    expect(sharedRecordingDetailToolModule.meta.effect).toBe('read')
  })
  it('rejects invalid bounds before reading and does not turn missing text into a full transcript', async () => {
    const sharedRecordingDetail = vi.fn(async () => ({ ...detail, transcript: undefined }))
    const tool = sharedRecordingDetailToolModule.create({ sharedRecordingDetail } as never)
    await expect(tool.execute({ detail_ref: 'sealed', offset: -1 }, opts() as never)).rejects.toThrow()
    expect(sharedRecordingDetail).not.toHaveBeenCalled()
    expect(await tool.execute({ detail_ref: 'sealed' }, opts() as never)).toContain('"transcriptAvailable": false')
  })
})

describe('day recap input contract', () => {
  it('accepts valid shared recording recap items and strips URLs/coordinates', () => {
    const parsed = parseDayRecapInput({
      accountScope: 'test:42',
      bucketDate: '2026-10-10',
      timezone: 'Asia/Shanghai',
      consent: true,
      items: [{
        id: 'a1',
        time: '09:00',
        kind: '录音',
        title: '产品讨论',
        excerpt: '见 https://example.com 坐标 30.1234,114.5678',
        scope: '小林共享的录音',
      }],
    })
    expect(parsed.items[0]?.excerpt).toBe('见 [链接] 坐标 [坐标已省略]')
  })
})
