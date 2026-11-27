import { defineTool } from '@deepseek-ai/dsh-tools'
import type { RecallCommand } from '../../../conversation-recall.js'
import { defineArkmeCoreToolModule } from '../../contract/module.js'
import { taggedJSON, TEXT_OUTPUT } from '../../shared/output.js'

const sourceParameters = {
  source_ref: { type: 'string', description: 'Unchanged private or group source reference from Arkme.' },
  conversation_ref: { type: 'string', description: 'Unchanged Team conversation reference from Arkme.' },
} as const

function target(args: { source_ref?: string; conversation_ref?: string }) {
  const { source_ref: chat, conversation_ref: team } = args
  if (Boolean(chat) === Boolean(team)) throw new TypeError('Provide exactly one conversation reference')
  return chat ? { sourceRef: chat } : { conversationRef: team! }
}

export const recallPolicyToolModules = [
  defineArkmeCoreToolModule({
    meta: { id: 'business.conversation.recall-policy.read.v1', toolName: 'arkme_recall_policy', kind: 'business', phase: 'core',
      effect: 'read', profiles: ['business', 'hybrid'] },
    create: ports => defineTool({
      name: 'arkme_recall_policy', description: 'Read the current recall rule and its version in an Arkme conversation. Private conversations can return an opaque reference for an incoming proposal.',
      parameters: sourceParameters, output: TEXT_OUTPUT,
      execute: async (args, exec) => taggedJSON('撤回规则', await ports.recallPolicy(target(args), exec.signal)),
    }),
  }),
  defineArkmeCoreToolModule({
    meta: { id: 'business.conversation.recall-policy.write.v1', toolName: 'arkme_recall_policy_change', kind: 'business', phase: 'core',
      effect: 'write', grant: 'explicit-user-write', profiles: ['business', 'hybrid'] },
    create: ports => defineTool({
      name: 'arkme_recall_policy_change',
      description: 'After explicit human approval for this concrete operation, propose a rule in private chat, set it as group/Team owner, or accept/reject a received proposal. Only future messages use the new rule. Query the current version first, reuse the same requestUid for uncertain outcomes, and never overwrite a conflict automatically.',
      parameters: { ...sourceParameters, command_json: { type: 'string', required: true,
        description: 'JSON command: {action:"propose"|"set",mode:"unread_or_10m"|"disabled"|"2m",expectedVersion,requestUid} or {action:"accept"|"reject",proposalRef}.' } },
      output: TEXT_OUTPUT,
      execute: async (args, exec) => taggedJSON('撤回规则变更', await ports.changeRecallPolicy(target(args), JSON.parse(args.command_json) as RecallCommand, exec.signal)),
    }),
  }),
  defineArkmeCoreToolModule({
    meta: { id: 'business.conversation.recall-snapshot.read.v1', toolName: 'arkme_recall_snapshot', kind: 'business', phase: 'core',
      effect: 'read', profiles: ['business', 'hybrid'] },
    create: ports => defineTool({
      name: 'arkme_recall_snapshot',
      description: 'Read the original text of a recalled message only when the current account authored it and still has access. For Chat use the opaque snapshotRef from an authorized unified timeline window. For Team use the messageRef of the recalled item. Requires explicit human confirmation before exposing the text to the current model.',
      parameters: { ...sourceParameters, snapshot_ref: { type: 'string' }, message_ref: { type: 'string' } },
      output: TEXT_OUTPUT,
      execute: async (args, exec) => {
        const conversation = target(args)
        if ('sourceRef' in conversation ? !args.snapshot_ref : !args.message_ref) throw new TypeError('Provide the matching message reference')
        const { content, ...times } = await ports.recallSnapshot('sourceRef' in conversation
          ? { sourceRef: conversation.sourceRef!, snapshotRef: args.snapshot_ref! }
          : { conversationRef: conversation.conversationRef, messageRef: args.message_ref! }, exec.signal)
        return taggedJSON('撤回消息详情', { ...times, ...(content ? { text: content.text } : {}) })
      },
    }),
  }),
] as const
