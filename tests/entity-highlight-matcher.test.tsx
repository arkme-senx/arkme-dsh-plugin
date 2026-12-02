// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import {
  matchRecordEntitySpans,
  removeEntityFromRecordPayload,
  sha256HexUtf8,
  updateEntityInRecordPayload,
} from '../src/client/entity-highlight-matcher.js'
import { ArkmeRichText } from '../src/client/ArkmeRichText.js'
import { RecordEntityStrip } from '../src/client/RecordEntityPopover.js'
import { createRecordingEntityUnderliner } from '../src/client/recordings/recording-entity-underlines.js'
import type { RecordEntitiesPayload, RecordEntityMentionItem } from '../src/explore-contract.js'

describe('entity-highlight-matcher (Canonical Entity Hub Phase 3.1)', () => {
  it('computes UTF-8 SHA-256 identical to Node crypto across ASCII, CJK and 4-byte emoji', () => {
    const samples = [
      '',
      'hello world',
      '🚀今天和唐璐璐评审Supabase架构',
      '长文本测试：https://example.com @唐璐璐 #设计评审 🎉',
    ]
    for (const sample of samples) {
      const expected = createHash('sha256').update(sample, 'utf8').digest('hex')
      expect(sha256HexUtf8(sample)).toBe(expected)
    }
  })

  it('maps UTF-8 rune offsets across 4-byte surrogate-pair emoji to exact UTF-16 ranges', () => {
    const text = '🚀今天和唐璐璐评审Supabase架构'
    const sha = sha256HexUtf8(text)
    const mentions: RecordEntityMentionItem[] = [
      {
        mentionId: 'm2',
        key: 'k_brand',
        ref: 'ref_brand',
        canonicalName: 'Supabase',
        entityType: 8,
        category: '产品/品牌',
        lifecycleState: 'active',
        runeStart: 9,
        runeEnd: 17,
        surfaceText: 'Supabase',
        confidence: 0.95,
      },
      {
        mentionId: 'm1',
        key: 'k_person',
        ref: 'ref_person',
        canonicalName: '唐璐璐',
        entityType: 1,
        category: '人物',
        lifecycleState: 'active',
        runeStart: 4,
        runeEnd: 7,
        surfaceText: '唐璐璐',
        confidence: 0.98,
      },
    ]

    const spans = matchRecordEntitySpans(text, sha, mentions)
    expect(spans).toHaveLength(2)
    expect(text.slice(spans[0]!.start, spans[0]!.end)).toBe('唐璐璐')
    expect(spans[0]!.start).toBe(5)
    expect(spans[0]!.end).toBe(8)
    expect(text.slice(spans[1]!.start, spans[1]!.end)).toBe('Supabase')
    expect(spans[1]!.start).toBe(10)
    expect(spans[1]!.end).toBe(18)
  })

  it('returns empty spans when SHA-256 mismatches or surfaceText mismatches (no fuzzy fallback)', () => {
    const text = '今天和唐璐璐开会'
    const mention: RecordEntityMentionItem = {
      mentionId: 'm1',
      key: 'k1',
      ref: 'r1',
      canonicalName: '唐璐璐',
      entityType: 1,
      category: '人物',
      lifecycleState: 'active',
      runeStart: 3,
      runeEnd: 6,
      surfaceText: '唐璐璐',
    }
    expect(matchRecordEntitySpans(text, sha256HexUtf8('已修改文案'), [mention])).toEqual([])
    expect(matchRecordEntitySpans(text, '', [mention])).toEqual([])
    expect(
      matchRecordEntitySpans(text, sha256HexUtf8(text), [{ ...mention, surfaceText: '王小明' }]),
    ).toEqual([])
  })

  it('hides candidate mentions by default and reveals them when includeCandidates=true with active overlap priority', () => {
    const text = '森果云科技团队'
    const sha = sha256HexUtf8(text)
    const mentions: RecordEntityMentionItem[] = [
      {
        mentionId: 'm_cand_long',
        key: 'k_cand',
        ref: 'r_cand',
        canonicalName: '森果云科技',
        entityType: 2,
        category: '组织',
        lifecycleState: 'candidate',
        runeStart: 0,
        runeEnd: 5,
        surfaceText: '森果云科技',
      },
      {
        mentionId: 'm_act_short',
        key: 'k_act',
        ref: 'r_act',
        canonicalName: '森果云',
        entityType: 2,
        category: '组织',
        lifecycleState: 'active',
        runeStart: 0,
        runeEnd: 3,
        surfaceText: '森果云',
      },
      {
        mentionId: 'm_cand_sep',
        key: 'k_team',
        ref: 'r_team',
        canonicalName: '团队',
        entityType: 2,
        category: '组织',
        lifecycleState: 'candidate',
        runeStart: 5,
        runeEnd: 7,
        surfaceText: '团队',
      },
    ]

    expect(matchRecordEntitySpans(text, sha, mentions, false).map(s => s.mention.key)).toEqual(['k_act'])
    expect(matchRecordEntitySpans(text, sha, mentions, true).map(s => s.mention.key)).toEqual(['k_act', 'k_team'])
  })

  it('optimistically removes and updates entities in RecordEntitiesPayload', () => {
    const payload: RecordEntitiesPayload = {
      recordUid: 'rec_1',
      recordVersion: 2,
      textSha256: 'abc',
      isAnalyzed: true,
      entities: [
        { key: 'k1', ref: 'r1', title: 'Supabase', type: 8, category: '产品/品牌' },
        { key: 'k2', ref: 'r2', title: '噪声词', type: 6, category: '项目' },
      ],
      mentions: [
        {
          mentionId: 'm1', key: 'k1', ref: 'r1', canonicalName: 'Supabase',
          entityType: 8, category: '产品/品牌', lifecycleState: 'active',
          runeStart: 0, runeEnd: 8, surfaceText: 'Supabase',
        },
        {
          mentionId: 'm2', key: 'k2', ref: 'r2', canonicalName: '噪声词',
          entityType: 6, category: '项目', lifecycleState: 'candidate',
          runeStart: 9, runeEnd: 12, surfaceText: '噪声词',
        },
      ],
    }

    const afterRemove = removeEntityFromRecordPayload(payload, 'k2')
    expect(afterRemove.entities.map(e => e.key)).toEqual(['k1'])
    expect(afterRemove.mentions.map(m => m.key)).toEqual(['k1'])

    const afterUpdate = updateEntityInRecordPayload(afterRemove, 'k1', { name: 'Supabase Cloud', entityType: 2 })
    expect(afterUpdate.entities[0]!.title).toBe('Supabase Cloud')
    expect(afterUpdate.entities[0]!.category).toBe('组织')
    expect(afterUpdate.mentions[0]!.canonicalName).toBe('Supabase Cloud')
    expect(afterUpdate.mentions[0]!.entityType).toBe(2)
  })

  it('renders dotted underlines in ArkmeRichText without overriding links/@mentions and triggers click handler', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const text = '看 https://supabase.com 和 @唐璐璐 讨论 Supabase 架构'
    const sha = sha256HexUtf8(text)
    const points = Array.from(text)
    const linkStart = points.indexOf('h')
    const plainSupabaseStart = text.lastIndexOf('Supabase')
    const plainSupabaseRuneStart = Array.from(text.slice(0, plainSupabaseStart)).length
    const mentions: RecordEntityMentionItem[] = [
      {
        mentionId: 'm_inside_url',
        key: 'k_url',
        ref: 'r_url',
        canonicalName: 'supabase',
        entityType: 8,
        category: '产品/品牌',
        lifecycleState: 'active',
        runeStart: linkStart + 8,
        runeEnd: linkStart + 16,
        surfaceText: 'supabase',
      },
      {
        mentionId: 'm_plain',
        key: 'k_supa',
        ref: 'r_supa',
        canonicalName: 'Supabase',
        entityType: 8,
        category: '产品/品牌',
        lifecycleState: 'active',
        runeStart: plainSupabaseRuneStart,
        runeEnd: plainSupabaseRuneStart + 8,
        surfaceText: 'Supabase',
      },
    ]
    const spans = matchRecordEntitySpans(text, sha, mentions)
    const onEntityClick = vi.fn()
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(
          <>
            <ArkmeRichText
              text={text}
              highlightMentions
              entitySpans={spans}
              onEntityMentionClick={onEntityClick}
            />
            <RecordEntityStrip
              payload={{
                recordUid: 'rec_1',
                recordVersion: 1,
                textSha256: sha,
                isAnalyzed: true,
                entities: [{ key: 'k_supa', ref: 'r_supa', title: 'Supabase', type: 8, category: '产品/品牌' }],
                mentions: [mentions[1]!],
              }}
              includeCandidates={false}
              onSelect={onEntityClick}
            />
          </>,
        )
      })

      const highlighted = host.querySelectorAll<HTMLElement>('[data-arkme-entity-mention]')
      expect(highlighted).toHaveLength(1)
      expect(highlighted[0]?.textContent).toBe('Supabase')
      expect(highlighted[0]?.getAttribute('data-arkme-entity-mention')).toBe('k_supa')

      await act(async () => { highlighted[0]!.click() })
      expect(onEntityClick).toHaveBeenCalledTimes(1)
      expect(onEntityClick.mock.calls[0]?.[0]?.key).toBe('k_supa')

      const chip = host.querySelector<HTMLButtonElement>('[data-arkme-detail-entity-chip="k_supa"]')
      expect(chip).not.toBeNull()
      await act(async () => { chip!.click() })
      expect(onEntityClick).toHaveBeenCalledTimes(2)
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
      vi.unstubAllGlobals()
    }
  })

  it('prefers verified occurrence offsets in createRecordingEntityUnderliner and never fails open on invalid verified spans', () => {
    const underliner = createRecordingEntityUnderliner(
      [{ key: 'e1', name: '安宝' }],
      new Map([
        ['item-1', [{ start: 3, length: 2, entityKey: 'e1', name: '安宝', observedText: '安保' }]],
        ['item-stale', [{ start: 3, length: 2, entityKey: 'e1', name: '安宝', observedText: '不存在词' }]],
      ]),
    )
    expect(underliner('今天和安保聊天', 'item-1')).toEqual([{ start: 3, length: 2, entityKey: 'e1', name: '安宝' }])
    // Provided verified spans mismatched text -> must NOT fail-open to fuzzy name match even though "安宝" appears.
    expect(underliner('今天和安宝聊天', 'item-stale')).toEqual([])
    // Unmapped item falls back to boundary-checked name match.
    expect(underliner('今天和安宝聊天', 'item-unmapped')).toEqual([{ start: 3, length: 2, entityKey: 'e1', name: '安宝' }])
  })

  it('does not resurrect candidate or inactive entities in RecordEntityStrip when includeCandidates=false', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    try {
      await act(async () => {
        root.render(
          <RecordEntityStrip
            payload={{
              recordUid: 'rec_cand_only',
              recordVersion: 1,
              textSha256: 'abc',
              isAnalyzed: true,
              entities: [{ key: 'k_cand', ref: 'r_cand', title: '候选词', type: 6, category: '项目' }],
              mentions: [{
                mentionId: 'm_cand',
                key: 'k_cand',
                ref: 'r_cand',
                canonicalName: '候选词',
                entityType: 6,
                category: '项目',
                lifecycleState: 'candidate',
                runeStart: 0,
                runeEnd: 3,
                surfaceText: '候选词',
              }],
            }}
            includeCandidates={false}
            onSelect={() => {}}
          />,
        )
      })
      expect(host.querySelector('[data-arkme-detail-entity-strip]')).toBeNull()
    } finally {
      await act(async () => { root.unmount() })
      host.remove()
      vi.unstubAllGlobals()
    }
  })
})
