// PARITY_SPEC: docs/feature-parity/contact-remark-unified.md (跨端对齐必读：统一联系人备注、40字素簇、墓碑防复活与隐私隔离)
import { defineTool } from '@deepseek-ai/dsh-tools'
import {
  formatContactRemarkChangeSummary,
  validateContactRemarkWrite,
  type ContactRemarkAction,
  type ContactRemarkSourceKind,
} from '../../../contact-remark.js'
import { defineArkmeCoreToolModule } from '../../contract/module.js'
import { withArkmeConfirmationContext } from '../../shared/conversational-confirmation.js'
import { taggedJSON, TEXT_OUTPUT } from '../../shared/output.js'
import { stableUidForToolCall } from '../../shared/stable-id.js'

interface PreparedContactRemarkUpdate {
  targetUserId: number
  nickname: string
  previousRemark: string
  action: ContactRemarkAction
  remark: string
  sourceKind?: ContactRemarkSourceKind
  sourceRef?: string
}

const VALID_SOURCE_KINDS = new Set<ContactRemarkSourceKind>([
  'direct_chat',
  'contact',
  'group_member',
  'team_visitor',
  'team_colleague',
])

function normalizeOptionalSourceKind(value: unknown): ContactRemarkSourceKind | undefined {
  if (typeof value !== 'string' || value.trim() === '') return undefined
  const trimmed = value.trim() as ContactRemarkSourceKind
  if (!VALID_SOURCE_KINDS.has(trimmed)) {
    throw new TypeError(`不支持的 source_kind: ${trimmed}`)
  }
  return trimmed
}

function normalizeTargetUserId(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError('target_user_id 必须为正整数')
  }
  return value
}

export const contactRemarkUpdateToolModule = defineArkmeCoreToolModule({
  meta: {
    id: 'business.contact.remark-update.v1',
    toolName: 'arkme_contact_remark_update',
    kind: 'business',
    phase: 'core',
    effect: 'write',
    grant: 'explicit-user-write',
    profiles: ['business', 'hybrid'],
  },
  create(ports) {
    return withArkmeConfirmationContext<PreparedContactRemarkUpdate>(
      defineTool({
        name: 'arkme_contact_remark_update',
        description: 'Set or clear a viewer-only personal remark for one registered Arkme user (shared across private chat, group chat, team channel side=team, and contact card without creating empty chats). Requires explicit current-conversation human authorization and final conversational confirmation. Provide target_user_id (positive integer) or opaque contact_ref from arkme_directory_list. To clear, explicitly pass action="clear" with remark="" (or omitted); empty remark with action="set" is rejected. New remarks are limited to 40 Unicode extended grapheme clusters without control characters.',
        parameters: {
          target_user_id: {
            type: 'integer',
            description: 'Positive registered Arkme user ID (not self). Required unless contact_ref is supplied.',
          },
          contact_ref: {
            type: 'string',
            description: 'Optional opaque contact_ref returned by arkme_directory_list when target_user_id is not directly available.',
          },
          action: {
            type: 'string',
            enum: ['set', 'clear'],
            required: true,
            description: 'Explicitly set or clear the personal remark.',
          },
          remark: {
            type: 'string',
            description: 'Remark text (trimmed, <= 40 extended grapheme clusters, no control chars). Omit or pass empty string when action="clear".',
          },
          source_kind: {
            type: 'string',
            enum: ['direct_chat', 'contact', 'group_member', 'team_visitor', 'team_colleague'],
            description: 'Optional context hint for server-side permission checks.',
          },
          source_ref: {
            type: 'string',
            description: 'Optional conversation_uid hint (for team_visitor / team_colleague authorization).',
          },
        },
        output: TEXT_OUTPUT,
        async execute() {
          throw new Error('arkme_contact_remark_update must execute through conversational confirmation')
        },
      }),
      {
        async prepare(args, exec) {
          const input = (typeof args === 'object' && args !== null ? args : {}) as Record<string, unknown>
          const action = input.action
          const rawRemark = input.remark === undefined ? '' : input.remark
          const validated = validateContactRemarkWrite({ action, remark: rawRemark })
          if (!validated.ok) throw new Error(validated.message)
          const targetUserId = normalizeTargetUserId(input.target_user_id)
          const contactRef = typeof input.contact_ref === 'string' && input.contact_ref.trim() !== ''
            ? input.contact_ref.trim()
            : undefined
          if (targetUserId === undefined && contactRef === undefined) {
            throw new TypeError('必须提供 target_user_id 或 contact_ref')
          }
          if (targetUserId !== undefined && contactRef !== undefined) {
            throw new TypeError('target_user_id 与 contact_ref 只需提供一个')
          }
          const sourceKind = normalizeOptionalSourceKind(input.source_kind)
          const sourceRef = typeof input.source_ref === 'string' && input.source_ref.trim() !== ''
            ? input.source_ref.trim()
            : undefined
          const preview = await ports.previewContactRemarkTarget(
            contactRef !== undefined
              ? { kind: 'contact', contactRef }
              : {
                kind: 'user',
                userId: targetUserId!,
                ...(sourceKind === undefined ? {} : { sourceKind }),
                ...(sourceRef === undefined ? {} : { sourceRef }),
              },
            exec.signal,
          )
          return {
            targetUserId: preview.targetUserId,
            nickname: preview.nickname,
            previousRemark: preview.remark,
            action: validated.action,
            remark: validated.remark,
            ...((sourceKind ?? preview.sourceKind) === undefined ? {} : { sourceKind: sourceKind ?? preview.sourceKind }),
            ...((sourceRef ?? preview.sourceRef) === undefined ? {} : { sourceRef: sourceRef ?? preview.sourceRef }),
          }
        },
        question(_args, prepared) {
          const prevLabel = prepared.previousRemark.trim() || '无'
          if (prepared.action === 'clear') {
            return `是否确认清除「${prepared.nickname}」（当前备注：${prevLabel}）的个人备注？（仅自己可见）`
          }
          return `是否确认将「${prepared.nickname}」（当前备注：${prevLabel}）的个人备注修改为“${prepared.remark}”？（仅自己可见）`
        },
        async execute(_args, exec, prepared) {
          const result = await ports.updateContactRemark(
            {
              targetUserId: prepared.targetUserId,
              action: prepared.action,
              remark: prepared.remark,
              ...(prepared.sourceKind === undefined ? {} : { sourceKind: prepared.sourceKind }),
              ...(prepared.sourceRef === undefined ? {} : { sourceRef: prepared.sourceRef }),
              requestId: stableUidForToolCall('contact-remark', String(exec.callId)),
            },
            exec.signal,
          )
          const summary = formatContactRemarkChangeSummary(
            prepared.nickname,
            prepared.previousRemark,
            result.item.remark,
          )
          return taggedJSON('Arkme 个人备注更新结果', {
            outcome: result.outcome,
            summary,
            item: {
              ...result.item,
              nickname: prepared.nickname,
              previousRemark: prepared.previousRemark,
            },
          })
        },
      },
    )
  },
})
