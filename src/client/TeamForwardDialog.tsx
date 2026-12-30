// PARITY_SPEC: docs/feature-parity/unified-forward-target-directory.md (跨端对齐必读：统一转发目标目录、个人 Bot 规则与防漂移红线)
import { UnifiedForwardDialog, type UnifiedForwardAttempt } from './UnifiedForwardDialog.js'
import { forwardTargetKey, type ResolvedForwardTarget } from './unified-forward-targets.js'
import type { TeamForwardAttempt } from './team-forward-attempt.js'
import { useMemo } from 'react'

export function TeamForwardDialog({ accountKey, attempt, previewTitle, previewSubtitle, onClose, onComplete }: {
  accountKey: string; attempt: TeamForwardAttempt; previewTitle: string; previewSubtitle: string;
  onClose(): void; onComplete(targets: readonly ResolvedForwardTarget[]): void;
}) {
  const delivery = useMemo<UnifiedForwardAttempt>(() => ({
    get commentText() { return attempt.commentText },
    hasAttempt: key => attempt.hasAttempt(key),
    hasSent: key => attempt.hasSent(key),
    send: (target, comment, signal, representation, speakAsPersonal) => attempt.send(forwardTargetKey(target), target.kind === 'team'
      ? { kind: 'team', conversationRef: target.conversation.ref }
      : { kind: 'source', sourceRef: target.source.sourceRef }, comment, signal, representation, speakAsPersonal),
  }), [attempt])
  return <UnifiedForwardDialog fixed accountKey={accountKey} attempt={delivery} previewTitle={previewTitle}
    previewSubtitle={previewSubtitle} onClose={onClose} onComplete={onComplete}/>
}
