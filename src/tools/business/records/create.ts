// PARITY_SPEC: docs/feature-parity/dsh-file-staging-and-markdown-write.md (跨端对齐必读：产品红线、已下线项与实测避坑清单)
import { defineTool } from '@deepseek-ai/dsh-tools'
import { defineArkmeCoreToolModule } from '../../contract/module.js'
import { formatWriteResult, TEXT_OUTPUT } from '../../shared/output.js'
import { recordUidForToolCall } from '../../shared/stable-id.js'

export const createRecordToolModule = defineArkmeCoreToolModule({
  meta: {
    id: 'business.records.create.v1',
    toolName: 'arkme_record_create',
    kind: 'business',
    phase: 'core',
    effect: 'write',
    grant: 'explicit-user-write',
    profiles: ['business', 'hybrid'],
  },
  create(ports) {
    return defineTool({
      name: 'arkme_record_create',
      description: 'Save text (plain by default, or Markdown when text_format="markdown") to the signed-in user\'s Arkme default category. Call only after an explicit human request in the current conversation. External image URLs in Markdown quick notes are not rendered as inline images; to import images, stage them with arkme_file_stage and send with arkme_files_send. The write is cached locally before remote sync.',
      parameters: {
        role_id: {type:'string',description:'Optional role ID explicitly selected by the user from arkme_self_roles_list.'},
        expected_user_id: {type:'integer',description:'Required with role_id; the currently selected account user ID.'},
        text: { type: 'string', required: true, description: 'Exact content the user explicitly asked to save to Arkme.' },
        text_format: { type: 'string', enum: ['plain', 'markdown'], description: 'Optional body format: plain (default) or markdown when saving Markdown-formatted content (requires markdownQuickNotes capability).' },
      },
      output: TEXT_OUTPUT,
      async execute(args, exec) {
        if (args.text_format !== undefined && args.text_format !== 'plain' && args.text_format !== 'markdown') {
          throw new TypeError('text_format 仅支持 plain 或 markdown')
        }
        const recordUid = recordUidForToolCall(String(exec.callId))
        if (args.role_id !== undefined) {
          if (!args.expected_user_id) throw new Error('选择角色时必须提供当前账号 expected_user_id')
          const target = await ports.selfTarget()
          await ports.bindSelfRole(args.expected_user_id, target.sourceRef, recordUid, args.role_id)
        }
        const result = args.text_format === undefined
          ? await ports.createTextForConversation(recordUid, args.text)
          : await ports.createTextForConversation(recordUid, args.text, { textFormat: args.text_format })
        return formatWriteResult(result)
      },
    })
  },
})
