import { createReadStream } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { pipeline } from 'node:stream/promises'
import { ArkmePluginError } from '../services/service.js'
import type { LocalRecorderOwner } from './owner.js'
import type { LocalCaseOwner } from '../local-case/owner.js'
import type { LocalRecorderSnapshot } from './contract.js'

function mergeCaseSnapshot(
  rec: LocalRecorderSnapshot,
  caseSnap: { supported: boolean; cases: NonNullable<LocalRecorderSnapshot['cases']>; casePortsPresent?: boolean },
): LocalRecorderSnapshot {
  return {
    ...rec,
    supported: rec.supported || caseSnap.supported,
    cases: caseSnap.cases,
    ...(caseSnap.casePortsPresent !== undefined ? { casePortsPresent: caseSnap.casePortsPresent } : {}),
  }
}

export async function callLocalRecorder(
  owner: LocalRecorderOwner,
  operation: string,
  params: Record<string, unknown>,
  signal: AbortSignal,
  caseOwner?: LocalCaseOwner,
): Promise<unknown> {
  const id = typeof params.deviceId === 'string' ? params.deviceId : ''
  const caseId = typeof params.caseId === 'string' ? params.caseId : ''
  const recording = typeof params.recordingId === 'string' ? params.recordingId : ''
  try {
    const expectedAccountKey = typeof params.expectedAccountKey === 'string' ? params.expectedAccountKey.trim() : ''
    if (expectedAccountKey && typeof owner.currentAccountUserId === 'function') {
      const currentUserId = String(await owner.currentAccountUserId())
      const expectedUserId = expectedAccountKey.includes(':')
        ? expectedAccountKey.slice(expectedAccountKey.lastIndexOf(':') + 1)
        : expectedAccountKey
      if (expectedUserId && expectedUserId !== currentUserId) {
        throw new ArkmePluginError('account-changed', '登录账号已切换，请重新打开设备页', false, 409)
      }
    }
    switch (operation) {
      case 'recorders.local.snapshot': {
        for (let attempt = 0; attempt < 2; attempt++) {
          const userBefore = typeof owner.currentAccountUserId === 'function' ? await owner.currentAccountUserId() : null
          const rec = await owner.snapshot()
          if (!caseOwner) return rec
          const caseSnap = await caseOwner.snapshot()
          const userAfter = typeof owner.currentAccountUserId === 'function' ? await owner.currentAccountUserId() : null
          if (userBefore === null || userBefore === userAfter) {
            return mergeCaseSnapshot(rec, caseSnap)
          }
        }
        throw new ArkmePluginError('account-changed', '登录账号已切换，请重新刷新设备状态', true, 409)
      }
      case 'recorders.local.discover': {
        if (!caseOwner) return await owner.discover(signal)
        let rec: LocalRecorderSnapshot | undefined
        let recErr: unknown
        try {
          rec = await owner.discover(signal)
        } catch (err) {
          recErr = err
        }
        let caseResult: Awaited<ReturnType<LocalCaseOwner['discover']>> | undefined
        let caseErr: unknown
        try {
          caseResult = await caseOwner.discover(signal)
        } catch (err) {
          caseErr = err
        }
        if (rec && caseResult) {
          const hasConnectedRecorder = rec.devices.some(d => d.connected)
          if (caseResult.unavailableError && caseResult.discovered === 0 && !hasConnectedRecorder) {
            throw new ArkmePluginError('local-case-unavailable', caseResult.unavailableError, true, 409)
          }
          return mergeCaseSnapshot(rec, caseResult)
        }
        if (caseResult && caseResult.discovered > 0) {
          const recSnap = await owner.snapshot().catch(() => ({ supported: caseResult.supported, devices: [] }))
          return mergeCaseSnapshot(recSnap, caseResult)
        }
        if (rec && rec.devices.some(d => d.connected)) {
          const caseSnap = await caseOwner.snapshot().catch(() => ({ supported: rec.supported, cases: [] }))
          return mergeCaseSnapshot(rec, caseSnap)
        }
        throw recErr ?? caseErr
      }
      case 'recorders.local.sync': return await owner.sync(id)
      case 'recorders.local.stop': return await owner.stop(id)
      case 'recorders.local.recordings': return await owner.recordings(id, Number(params.offset), Number(params.revision))
      case 'recorders.local.prepare': return await owner.prepare(id, recording)
      case 'recorders.local.import': return await owner.importAudio(
        id,
        recording,
        Number(params.startAtMillis),
        String(params.ownership),
        params.timeZone === undefined ? undefined : String(params.timeZone),
        { signal },
      )
      case 'recorders.local.import-batch': {
        const rawItems = Array.isArray(params.items) ? params.items : []
        const items = rawItems.map(entry => {
          const item = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>
          return {
            recordingId: typeof item.recordingId === 'string' ? item.recordingId : '',
            startAtMillis: Number(item.startAtMillis),
            ownership: (item.ownership === 'other' ? 'other' : 'self') as 'self' | 'other',
            ...(typeof item.timeZone === 'string' ? { timeZone: item.timeZone } : {}),
          }
        })
        return await owner.importAudioBatch(id, items, { signal })
      }
      case 'recorders.local.pendant.probe': {
        const recorderId = typeof params.recorderId === 'string' ? params.recorderId : ''
        const recSnap = await owner.probeBoundPendant(recorderId, signal)
        if (!caseOwner) return recSnap
        const caseSnap = await caseOwner.snapshot()
        return mergeCaseSnapshot(recSnap, caseSnap)
      }
      case 'recorders.local.pendant.sync': {
        const recorderId = typeof params.recorderId === 'string' ? params.recorderId : ''
        const tzOffsetMs = typeof params.tzOffsetMs === 'number' && Number.isFinite(params.tzOffsetMs)
          ? Math.trunc(params.tzOffsetMs)
          : undefined
        const recSnap = await owner.startBoundPendantSync(recorderId, tzOffsetMs)
        if (!caseOwner) return recSnap
        const caseSnap = await caseOwner.snapshot()
        return mergeCaseSnapshot(recSnap, caseSnap)
      }
      case 'recorders.local.pendant.stop': {
        const recorderId = typeof params.recorderId === 'string' ? params.recorderId : ''
        const recSnap = await owner.stopBoundPendantSync(recorderId)
        if (!caseOwner) return recSnap
        const caseSnap = await caseOwner.snapshot()
        return mergeCaseSnapshot(recSnap, caseSnap)
      }
      case 'recorders.local.pendant.sync-time': {
        const recorderId = typeof params.recorderId === 'string' ? params.recorderId : ''
        const res = await owner.syncBoundPendantTime(recorderId, signal)
        if (!caseOwner) return res
        const caseSnap = await caseOwner.snapshot()
        return { serverTimeMs: res.serverTimeMs, snapshot: mergeCaseSnapshot(res.snapshot, caseSnap) }
      }
      case 'recorders.local.pendant.reclaim': {
        const recorderId = typeof params.recorderId === 'string' ? params.recorderId : ''
        const allowDeleted = params.allowDeleted === true
        const res = await owner.reclaimBoundPendantSpace(recorderId, { allowDeleted }, signal)
        if (!caseOwner) return res
        const caseSnap = await caseOwner.snapshot()
        return {
          acceptedBlocks: res.acceptedBlocks,
          reclaimedBlocks: res.reclaimedBlocks,
          started: res.started,
          snapshot: mergeCaseSnapshot(res.snapshot, caseSnap),
        }
      }
      case 'recorders.local.case.refresh': {
        if (!caseOwner) throw new ArkmePluginError('local-case-unavailable', '请升级桌面端以支持充电盒设备', false, 501)
        const caseSnap = await caseOwner.refresh(caseId, signal)
        const recSnap = await owner.snapshot()
        return mergeCaseSnapshot(recSnap, caseSnap)
      }
      case 'recorders.local.case.upgrade': {
        if (!caseOwner) throw new ArkmePluginError('local-case-unavailable', '请升级桌面端以支持充电盒设备', false, 501)
        const rawConfirmed = params.confirmedTargets
        let confirmedTargets: import('../local-case/contract.js').CaseUpgradeConfirmConstraints | undefined
        if (rawConfirmed && typeof rawConfirmed === 'object' && !Array.isArray(rawConfirmed)) {
          const obj = rawConfirmed as Record<string, unknown>
          const rawPendants = Array.isArray(obj.pendants) ? obj.pendants : []
          confirmedTargets = {
            caseAction: typeof obj.caseAction === 'string' ? obj.caseAction as import('../local-case/contract.js').CaseUsbPlanAction : null,
            caseTargetVersion: typeof obj.caseTargetVersion === 'string' ? obj.caseTargetVersion : null,
            pendants: rawPendants
              .filter((p): p is Record<string, unknown> => Boolean(p && typeof p === 'object'))
              .map(p => ({
                pendantRef: typeof p.pendantRef === 'string' ? p.pendantRef : '',
                ...(typeof p.shortId === 'string' && p.shortId.trim() !== '' ? { shortId: p.shortId.trim() } : {}),
                targetVersion: typeof p.targetVersion === 'string' ? p.targetVersion : null,
              }))
              .filter(p => p.pendantRef.length > 0),
          }
        }
        const caseSnap = confirmedTargets
          ? await caseOwner.startUpgrade(caseId, confirmedTargets)
          : await caseOwner.startUpgrade(caseId)
        const recSnap = await owner.snapshot()
        return mergeCaseSnapshot(recSnap, caseSnap)
      }
      case 'recorders.local.case.diagnostics': {
        if (!caseOwner) throw new ArkmePluginError('local-case-unavailable', '请升级桌面端以支持充电盒设备', false, 501)
        return await caseOwner.exportDiagnostics(caseId)
      }
      case 'recorders.local.case.wifi.list': {
        if (!caseOwner) throw new ArkmePluginError('local-case-unavailable', '请升级桌面端以支持充电盒设备', false, 501)
        return await caseOwner.wifiList(caseId, signal)
      }
      case 'recorders.local.case.wifi.scan': {
        if (!caseOwner) throw new ArkmePluginError('local-case-unavailable', '请升级桌面端以支持充电盒设备', false, 501)
        return await caseOwner.wifiScan(caseId, signal)
      }
      case 'recorders.local.case.wifi.set': {
        if (!caseOwner) throw new ArkmePluginError('local-case-unavailable', '请升级桌面端以支持充电盒设备', false, 501)
        const ssid = typeof params.ssid === 'string' ? params.ssid : ''
        const password = typeof params.password === 'string' ? params.password : ''
        return await caseOwner.wifiSet(caseId, ssid, password, signal)
      }
      case 'recorders.local.case.wifi.delete': {
        if (!caseOwner) throw new ArkmePluginError('local-case-unavailable', '请升级桌面端以支持充电盒设备', false, 501)
        const ssid = typeof params.ssid === 'string' ? params.ssid : ''
        const rawName = typeof params.rawName === 'string' ? params.rawName : undefined
        return await caseOwner.wifiDelete(caseId, ssid, rawName, signal)
      }
      case 'recorders.local.case.sd.auto-clean': {
        if (!caseOwner) throw new ArkmePluginError('local-case-unavailable', '请升级桌面端以支持充电盒设备', false, 501)
        if (typeof params.enabled !== 'boolean') {
          throw new ArkmePluginError('invalid-params', '请指定上传后自动清理开关状态', false, 400)
        }
        return await caseOwner.setSdAutoClean(caseId, params.enabled, signal)
      }
      case 'recorders.local.case.sd.clean': {
        if (!caseOwner) throw new ArkmePluginError('local-case-unavailable', '请升级桌面端以支持充电盒设备', false, 501)
        return await caseOwner.startSdClean(caseId, signal)
      }
      case 'recorders.local.case.sd.clean-status': {
        if (!caseOwner) throw new ArkmePluginError('local-case-unavailable', '请升级桌面端以支持充电盒设备', false, 501)
        const opId = typeof params.opId === 'string' ? params.opId : undefined
        const allowReopen = typeof params.allowReopen === 'boolean' ? params.allowReopen : undefined
        return await caseOwner.sdCleanStatus(caseId, opId, signal, allowReopen === undefined ? undefined : { allowReopen })
      }
      default: throw new ArkmePluginError('invalid-operation', '未知本地设备操作', false, 400)
    }
  } catch (error) {
    if (error instanceof ArkmePluginError) throw error
    throw new ArkmePluginError('local-recorder-failed', '设备操作未完成，请检查连接或重新同步', true, 409, { cause: error })
  }
}

/** Opaque account-owned media refs, local same-origin reads and bounded Range streaming. */
export function createLocalRecorderMediaHandler(owner: LocalRecorderOwner, port: number) {
  return async (req: IncomingMessage, res: ServerResponse) => {
    try {
      if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '')
        || ![`localhost:${port}`, `127.0.0.1:${port}`].includes(req.headers.host ?? '')) throw new Error('local origin required')
      const source = req.headers.origin ?? req.headers.referer
      if (!source || new URL(source).host !== req.headers.host || !['http:', 'https:'].includes(new URL(source).protocol)) throw new Error('same origin required')
      if (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') throw new Error('same origin required')
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return }
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`)
      const media = await owner.resolveAudio(url.searchParams.get('ref') ?? '')
      let start = 0, end = media.size - 1, partial = false
      if (req.headers.range) {
        const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range)
        if (!range || !range[1] && !range[2]) { res.writeHead(416, { 'Content-Range': `bytes */${media.size}` }); res.end(); return }
        if (!range[1]) start = Math.max(0, media.size - Number(range[2]))
        else { start = Number(range[1]); if (range[2]) end = Math.min(end, Number(range[2])) }
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || start >= media.size) {
          res.writeHead(416, { 'Content-Range': `bytes */${media.size}` }); res.end(); return
        }
        partial = true
      }
      res.writeHead(partial ? 206 : 200, { 'Content-Type': 'audio/wav', 'Content-Length': end - start + 1,
        'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin',
        ...(partial ? { 'Content-Range': `bytes ${start}-${end}/${media.size}` } : {}),
        ...(url.searchParams.get('download') === '1' ? { 'Content-Disposition': `attachment; filename="${media.fileName}"` } : {}) })
      if (req.method === 'HEAD') { res.end(); return }
      await pipeline(createReadStream(media.path, { start, end }), res, { signal: media.signal })
    } catch (error) {
      if (res.headersSent) { res.destroy(); return }
      res.writeHead(error instanceof ArkmePluginError ? error.httpStatus : 403, { 'Cache-Control': 'no-store' }); res.end()
    }
  }
}
