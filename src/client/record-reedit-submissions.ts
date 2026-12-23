// PARITY_SPEC: docs/feature-parity/non-blocking-record-reedit.md
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { ArkmeRecordReeditSubmissionView } from '../record-reedit-contract.js'
import type { ArkmeTimelineItem } from '../types.js'
import { callArkme } from './api.js'
import { localFileBlock } from './file-send-tasks.js'
import { recordReeditBackground, type RecordReeditPresentationView } from './record-reedit-background.js'

/** Shared by display handoff and receipt acknowledgement; newer edits always win. */
export function recordReeditProjectionSettled(item: ArkmeTimelineItem, job: ArkmeRecordReeditSubmissionView): boolean {
  if (!job.result || item.itemUid !== job.itemUid) return false
  const version = item.recordVersion ?? item.version ?? 0
  return version > job.result.version || (version === job.result.version
    && (item.status !== 1 || item.mediaUnavailable !== true))
}

export function projectRecordReedit(item: ArkmeTimelineItem, jobs: readonly RecordReeditPresentationView[]): ArkmeTimelineItem {
  const job = jobs.find(value => value.itemUid === item.itemUid)
  const version = item.recordVersion ?? item.version ?? 0
  if (!job || item.status !== 1 || job.result?.appliedToCurrent === false || (job.result ? recordReeditProjectionSettled(item, job) : version > (job.projectionBaseVersion ?? job.baseVersion))) return item
  const voiceBlock = job.voiceFileAssetUid
    ? [...(item.contentBlocks ?? []), ...(job.voiceBlock ? [job.voiceBlock] : [])]
      .find(block => block.kind === 'audio' && block.fileAssetUid === job.voiceFileAssetUid)
    : undefined
  return {
    ...item, title: job.title, textContent: job.textContent,
    // Click targets belong to the canonical projection; old ranges cannot follow an edited candidate.
    ...(job.mentions === undefined ? {} : { mentions: [] }),
    // The candidate supplies the complete media selection, including explicit removal.
    mediaUnavailable: Boolean(job.voiceFileAssetUid && !voiceBlock),
    contentBlocks: [
      ...(voiceBlock ? [voiceBlock] : []),
      ...job.attachments.flatMap((attachment, index) => {
        const block = attachment.localFile ? localFileBlock(attachment.localFile, index)
          : (item.contentBlocks ?? []).find(value => value.fileAssetUid === attachment.asset.fileAssetUid) ?? attachment.block ?? {
          kind: 'file' as const, mediaRef: '', fileName: attachment.asset.fileName,
          mimeType: attachment.asset.mimeType, size: attachment.asset.size, sortOrder: index,
        }
        return block ? [{ ...block, sortOrder: index }] : []
      }),
    ],
  }
}

/** Activates Host recovery explicitly and hands receipts off to the canonical timeline. */
export function useRecordReeditSubmissions(
  sourceRef: string | undefined,
  accountKey: string | undefined,
  active: boolean,
  items: readonly ArkmeTimelineItem[],
  refreshCurrentWindow: () => Promise<void>,
  sourceKey: string,
) {
  const key = JSON.stringify([sourceKey, accountKey, active])
  const scope = useRef({ key, sourceRef, generation: 0, requestGeneration: 0 })
  if (scope.current.key !== key || scope.current.sourceRef !== sourceRef) scope.current = {
    key, sourceRef,
    generation: scope.current.generation + (scope.current.key === key ? 0 : 1),
    requestGeneration: scope.current.requestGeneration + 1,
  }
  const { generation, requestGeneration } = scope.current
  const revision = useRef(0)
  const resumedGeneration = useRef(-1)
  const fastPollPending = useRef(false)
  const [acceptSequence, setAcceptSequence] = useState(0)
  const autoReconcileState = useRef(new Map<string, { attempts: number; nextAt: number }>())
  const projectionWindow = useRef({ items, refreshCurrentWindow })
  projectionWindow.current = { items, refreshCurrentWindow }
  const [snapshot, setSnapshot] = useState<{ key: string; generation: number; requestGeneration: number; jobs: RecordReeditPresentationView[] }>({ key, generation, requestGeneration: -1, jobs: [] })
  const backgroundRevision = useSyncExternalStore(recordReeditBackground.subscribe, recordReeditBackground.getRevision, recordReeditBackground.getRevision)
  const jobs = useMemo(() => {
    const remote = snapshot.key === key && snapshot.generation === generation ? snapshot.jobs : []
    const preparing = active ? recordReeditBackground.views(accountKey, sourceKey) : []
    return [...remote.filter(job => !preparing.some(local => local.itemUid === job.itemUid)), ...preparing]
  }, [snapshot, key, generation, active, accountKey, sourceKey, backgroundRevision])
  useEffect(() => {
    if (snapshot.key === key && snapshot.generation === generation) recordReeditBackground.observe(accountKey, sourceKey, snapshot.jobs)
  }, [snapshot, key, generation, accountKey, sourceKey, backgroundRevision])
  const needsDiscovery = snapshot.key !== key || snapshot.generation !== generation || snapshot.requestGeneration !== requestGeneration
  const needsPolling = needsDiscovery || jobs.some(job => job.state === 'pending' || job.state === 'committing' || job.state === 'uncertain'
      || job.result && items.some(item => item.itemUid === job.itemUid))
  const refresh = useCallback(async (reconcile = false) => {
    if (!sourceRef || !accountKey || !active) return
    const started = revision.current
    const readEpoch = recordReeditBackground.currentEpoch()
    if (reconcile) await callArkme('source.record-reedit.resume', { sourceRef, reconcile: true })
    const jobs = await callArkme<ArkmeRecordReeditSubmissionView[]>('source.record-reedit.submissions', { sourceRef })
    if (scope.current.requestGeneration !== requestGeneration || scope.current.generation !== generation
      || scope.current.key !== key || started !== revision.current || !Array.isArray(jobs)) return
    const local = recordReeditBackground.views(accountKey, sourceKey)
    const settledItemUids = new Set<string>()
    for (const view of local) {
      const baseline = view.projectionBaseVersion ?? view.baseVersion
      const item = projectionWindow.current.items.find(candidate => candidate.itemUid === view.itemUid)
      if (!item) continue
      const version = item.recordVersion ?? item.version ?? 0
      if (item.status !== 1 || version > baseline) settledItemUids.add(view.itemUid)
    }
    recordReeditBackground.observe(accountKey, sourceKey, jobs, reconcile, readEpoch, settledItemUids)
    setSnapshot(previous => {
      const known = [...(previous.key === key && previous.generation === generation ? previous.jobs : []),
        ...local]
      const byId = new Map(known.map(job => [job.submissionId, job]))
      const uncertainByItem = new Map(known.filter(job => job.state === 'uncertain').map(job => [job.itemUid, job]))
      return { key, generation, requestGeneration, jobs: jobs.map(job => {
        const uncertain = uncertainByItem.get(job.itemUid)
        const prior = byId.get(job.submissionId) ?? (uncertain?.baseVersion === job.baseVersion
          && uncertain.title === job.title && uncertain.textContent === job.textContent ? uncertain : undefined)
        return prior?.projectionBaseVersion === undefined ? job : { ...job, projectionBaseVersion: prior.projectionBaseVersion }
      }) }
    })
  }, [sourceRef, accountKey, active, key, generation, requestGeneration, sourceKey])
  const jobsRef = useRef(jobs)
  jobsRef.current = jobs
  useEffect(() => {
    const now = Date.now()
    const uncertainIds = new Set(jobs.filter(job => job.state === 'uncertain').map(job => job.submissionId))
    for (const id of autoReconcileState.current.keys()) {
      if (!uncertainIds.has(id)) autoReconcileState.current.delete(id)
    }
    for (const id of uncertainIds) {
      if (!autoReconcileState.current.has(id)) {
        autoReconcileState.current.set(id, { attempts: 0, nextAt: now + 2000 })
      }
    }
  }, [jobs])
  useEffect(() => {
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    const autoReconcileBackoff = [2000, 5000, 10000, 20000] as const
    const shouldAutoReconcile = () => {
      const now = Date.now()
      const uncertainJobs = jobsRef.current.filter(job => job.state === 'uncertain')
      const activeIds = new Set(uncertainJobs.map(job => job.submissionId))
      for (const id of autoReconcileState.current.keys()) {
        if (!activeIds.has(id)) autoReconcileState.current.delete(id)
      }
      let trigger = false
      for (const job of uncertainJobs) {
        const tracked = autoReconcileState.current.get(job.submissionId)
        if (!tracked) {
          autoReconcileState.current.set(job.submissionId, { attempts: 0, nextAt: now + autoReconcileBackoff[0] })
        } else if (tracked.attempts < autoReconcileBackoff.length && now >= tracked.nextAt) {
          const nextAttempt = tracked.attempts + 1
          const nextDelay = autoReconcileBackoff[Math.min(nextAttempt, autoReconcileBackoff.length - 1)]!
          autoReconcileState.current.set(job.submissionId, { attempts: nextAttempt, nextAt: now + nextDelay })
          trigger = true
        }
      }
      return trigger
    }
    const poll = async () => {
      if (resumedGeneration.current !== requestGeneration) {
        try {
          await callArkme('source.record-reedit.resume', { sourceRef })
          if (!disposed) resumedGeneration.current = requestGeneration
        } catch { /* Retry activation without hiding already available receipts. */ }
      }
      if (disposed) return
      const reconcile = shouldAutoReconcile()
      try {
        await refresh(reconcile)
      } catch { /* Retain known receipts when the read is temporarily unavailable. */ }
      if (!disposed) timer = setTimeout(() => { void poll() }, 1500)
    }
    if (active && sourceRef && accountKey && needsPolling) {
      if (needsDiscovery) {
        fastPollPending.current = false
        void poll()
      } else {
        const delay = fastPollPending.current ? 200 : 1500
        fastPollPending.current = false
        timer = setTimeout(() => { void poll() }, delay)
      }
    }
    return () => { disposed = true; clearTimeout(timer) }
  }, [refresh, active, sourceRef, accountKey, needsPolling, needsDiscovery, requestGeneration, acceptSequence])
  const accepted = useCallback((job: RecordReeditPresentationView) => {
    if (scope.current.key !== key || scope.current.generation !== generation) return
    revision.current += 1
    fastPollPending.current = true
    setAcceptSequence(seq => seq + 1)
    setSnapshot(previous => ({ ...previous, key, generation, jobs: [...(previous.key === key && previous.generation === generation ? previous.jobs : []).filter(value => value.itemUid !== job.itemUid), job] }))
  }, [key, generation])
  useEffect(() => {
    if (!active || !sourceRef || !accountKey || scope.current.key !== key || scope.current.generation !== generation) return
    const current = projectionWindow.current
    for (const job of jobs) {
      if (job.result && current.items.some(item => recordReeditProjectionSettled(item, job))) {
        void callArkme('source.record-reedit.acknowledge', {
          sourceRef, submissionId: job.submissionId, version: job.result.version,
        }).catch(() => undefined)
      }
    }
    const awaitingProjection = jobs.some(job => job.result && current.items.some(item => item.itemUid === job.itemUid
      && !recordReeditProjectionSettled(item, job)))
    if (awaitingProjection) void current.refreshCurrentWindow().catch(() => undefined)
    // Receipt polling remains the retry cadence; window reads must not trigger more reads.
  }, [jobs, sourceRef, accountKey, active, key, generation])
  return { jobs, accepted, refresh }
}
