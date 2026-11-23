import {
  RECALL_MODES, RECALL_UNAVAILABLE_CODE, RECALL_UNAVAILABLE_MESSAGE,
  type RecallCommand, type RecallMode, type RecallPolicyEvent, type RecallPolicyState, type RecallSnapshot,
} from '../conversation-recall.js'
import { recordOwnerId } from '../record-owner-id.js'
import { TimelineTokenCodec } from './timeline-token.js'
import { ArkmePluginError, ArkmeUpstreamResponseError, objectValue } from './service.js'

type ChatScope = { kind: 'private_chat' | 'group_chat'; uid: string }
type TeamScope = { kind: 'team'; uid: string; side: 'team' | 'external' }
type Scope = ChatScope | TeamScope
type Post = (path: string, body: Record<string, unknown>, read: boolean) => Promise<unknown>

const proposalLifetime = 7 * 24 * 60 * 60_000
const requestUidPattern = /^[a-z\d_-]{1,128}$/iu
const integer = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const timestamp = (value: unknown): value is number => integer(value) && value > 0
const modeValue = (mode: unknown): mode is RecallMode => RECALL_MODES.includes(mode as RecallMode)
const invalid = () => new ArkmePluginError('recall-request-invalid', '撤回请求无效，请重新打开对话后重试', false, 400)
const invalidResponse = () => new ArkmePluginError('recall-response-invalid', '无法确认撤回服务的结果，请重试', true, 502)
const identities = (scope: Scope) => scope.kind === 'team' ? { conversation_uid: scope.uid, side: scope.side } : { chat_session_uid: scope.uid }
const commandStatus = { set: 'accepted', propose: 'pending', accept: 'accepted', reject: 'rejected' } as const

export function recallUnavailableError(error: unknown): ArkmePluginError | undefined {
  return error instanceof ArkmeUpstreamResponseError && objectValue(error.responseData).reason === 'recall_expired'
    ? new ArkmePluginError(RECALL_UNAVAILABLE_CODE, RECALL_UNAVAILABLE_MESSAGE, false, 409, { cause: error })
    : undefined
}

export function recallChatCodec(key: string, environment: string, userId: number, chatUid: string) {
  return new TimelineTokenCodec(key, JSON.stringify(['conversation-recall-v1', environment, userId, chatUid]))
}

export function recallPolicyEvent(
  raw: unknown, scope: Scope, viewer: number, codec?: TimelineTokenCodec, version?: number,
): RecallPolicyEvent {
  const row = objectValue(raw)
  const status = scope.kind === 'team' ? 'applied' : row.status
  const actor = recordOwnerId(row.actor_user_id)
  if (row[scope.kind === 'team' ? 'conversation_uid' : 'chat_session_uid'] !== scope.uid
    || !actor || !modeValue(row.mode) || !integer(row.version) || !integer(row.base_version) || !timestamp(row.created_at)
    || typeof row.event_uid !== 'string'
    || !(status === 'pending' || status === 'accepted' || status === 'rejected' || status === 'applied')) throw invalidResponse()
  const own = String(actor) === String(viewer)
  const requestUid = row.request_uid
  const pending = status === 'pending' && scope.kind === 'private_chat'
  if (pending && (typeof requestUid !== 'string' || !requestUidPattern.test(requestUid)
    || row.event_uid !== scope.uid + ':' + requestUid)) throw invalidResponse()
  const canDecide = pending && !own && codec && (version === undefined || version === row.base_version)
    && row.created_at <= Date.now() && Date.now() - row.created_at <= proposalLifetime
  return { mode: row.mode, status, version: row.version, createdAtMillis: row.created_at, own,
    ...(canDecide ? { proposalRef: codec.seal(JSON.stringify([requestUid, row.mode, row.base_version]), 'proposal') } : {}) }
}

function openReference(codec: TimelineTokenCodec | undefined, ref: unknown, purpose: string): string {
  if (!codec || typeof ref !== 'string' || !ref || ref.length > 4096) throw invalid()
  try { return codec.open(ref, purpose) } catch { throw invalid() }
}

function policyCommand(input: RecallCommand, scope: Scope, codec?: TimelineTokenCodec) {
  if (input?.action === 'accept' || input?.action === 'reject') {
    const action = input.action
    if (scope.kind !== 'private_chat') throw invalid()
    const [requestUid, mode, expectedVersion] = JSON.parse(openReference(codec, input.proposalRef, 'proposal')) as unknown[]
    if (typeof requestUid !== 'string' || !requestUidPattern.test(requestUid) || !modeValue(mode) || !integer(expectedVersion)) throw invalid()
    return { action, requestUid, mode, expectedVersion }
  }
  if (!input || input.action !== 'propose' && input.action !== 'set') throw invalid()
  if ((scope.kind === 'private_chat' ? input.action !== 'propose' : input.action !== 'set')
    || scope.kind === 'team' && scope.side !== 'team'
    || !modeValue(input.mode) || !integer(input.expectedVersion)
    || typeof input.requestUid !== 'string' || !requestUidPattern.test(input.requestUid)) throw invalid()
  return input
}

export class ConversationRecallOwner {
  constructor(private readonly scope: Scope, private readonly viewer: number, private readonly post: Post,
    private readonly codec?: TimelineTokenCodec) {}

  async policy(): Promise<RecallPolicyState> {
    const raw = objectValue(await this.post('recall-policy/query', identities(this.scope), true))
    const events = raw.events === null ? [] : raw.events
    if (!modeValue(raw.mode) || !integer(raw.version) || !Array.isArray(events) || events.length > 50) throw invalidResponse()
    return { mode: raw.mode, version: raw.version,
      ...(this.scope.kind === 'team' ? { canManage: this.scope.side === 'team' && raw.can_manage === true } : {}),
      events: events.map(event => recallPolicyEvent(event, this.scope, this.viewer, this.codec, raw.version as number)) }
  }

  async change(input: RecallCommand): Promise<RecallPolicyEvent> {
    const command = policyCommand(input, this.scope, this.codec)
    let raw: Record<string, unknown>
    try {
      raw = objectValue(await this.post('recall-policy/change', {
        ...identities(this.scope), mode: command.mode, expected_version: command.expectedVersion,
        request_uid: command.requestUid, ...(this.scope.kind === 'team' ? {} : { action: command.action }),
      }, false))
    } catch (error) {
      if (error instanceof ArkmeUpstreamResponseError && objectValue(error.responseData).reason === 'recall_policy_conflict'
        || error instanceof ArkmePluginError && error.code === 'team-version_conflict') {
        throw new ArkmePluginError('recall-policy-conflict', '撤回规则已变化，请重新选择', false, 409)
      }
      throw error
    }
    const event = recallPolicyEvent(raw, this.scope, this.viewer, this.codec)
    if (event.mode !== command.mode || raw.base_version !== command.expectedVersion
      || raw.event_uid !== this.scope.uid + ':' + command.requestUid
      || event.status !== (this.scope.kind === 'team' ? 'applied' : commandStatus[command.action])) throw invalidResponse()
    return event
  }

  async snapshot(reference: string): Promise<RecallSnapshot> {
    const team = this.scope.kind === 'team'
    const uid = team ? reference : openReference(this.codec, reference, 'snapshot')
    if (!uid) throw invalid()
    const raw = objectValue(await this.post(team ? 'messages/recall-snapshot' : 'recall-snapshot',
      { ...identities(this.scope), [team ? 'message_uid' : 'rel_uid']: uid }, true))
    const recalled = raw[team ? 'recalled_at' : 'withdrawn_at']
    if (raw[team ? 'message_uid' : 'rel_uid'] !== uid || !team && raw.chat_session_uid !== this.scope.uid
      || !timestamp(raw.sent_at) || !timestamp(recalled) || typeof raw.snapshot_available !== 'boolean') throw invalidResponse()
    const dates = { sentAtMillis: raw.sent_at, recalledAtMillis: recalled }
    if (!raw.snapshot_available) return dates
    const snapshot = objectValue(raw.snapshot)
    if (team && (!Array.isArray(snapshot.items) || snapshot.items.length !== 1)) throw invalidResponse()
    return { ...dates, content: snapshotContent(team ? objectValue((snapshot.items as unknown[])[0]) : snapshot) }
  }
}

function snapshotContent(row: Record<string, unknown>): NonNullable<RecallSnapshot['content']> {
  if (typeof row.record_uid !== 'string' || !row.record_uid || !timestamp(row.version)
    || typeof row.text_content !== 'string' || row.text_content.length > 262_144) throw invalidResponse()
  const result: NonNullable<RecallSnapshot['content']> = { text: row.text_content }
  if (row.author_metadata_included !== true) return result
  const selectedCapture = row.edit_capture_context ?? row.capture_context
  const capture = objectValue(selectedCapture)
  const facts = selectedCapture == null ? row : capture
  const device = objectValue(capture.device ?? capture.device_info)
  const location = objectValue(facts.automatic_location ?? facts.location)
  const counts = objectValue(row.engagement_snapshot)
  const text = (value: unknown) => typeof value === 'string' ? value.slice(0, 200).trim() : ''
  const setNumber = (key: 'durationSeconds' | 'views' | 'shares' | 'batteryPercent' | 'startedAtMillis' | 'completedAtMillis', value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER) => {
    if (integer(value) && value >= min && value <= max) result[key] = value
  }
  setNumber('views', counts.view_times)
  setNumber('shares', counts.share_times)
  setNumber('startedAtMillis', row.record_started_at ?? capture.record_started_at ?? capture.record_started_at_millis, 1)
  setNumber('completedAtMillis', row.record_completed_at ?? capture.record_completed_at ?? capture.record_completed_at_millis ?? row.edit_at, 1)
  const started = result.startedAtMillis, completed = result.completedAtMillis
  const durationMillis = [row.record_duration_millis, row.cost_mill_sec,
    row.edit_duration_known === true ? row.edit_duration_millis : undefined].find(integer)
  const duration = durationMillis === undefined
    ? started && completed && completed >= started ? (completed - started) / 1000 : row.record_duration
    : durationMillis / 1000
  if (typeof duration === 'number' && Number.isFinite(duration) && duration >= 0) result.durationSeconds = duration
  setNumber('batteryPercent', facts.electric ?? objectValue(facts.electricity).electric ?? device.battery, 0, 100)
  const name = text(facts.client_name ?? facts.device_name ?? device.name)
  const network = text(facts.network_name ?? facts.network)
  const locationLabel = text(location.name ?? location.address ?? location.position)
  if (name) result.device = name
  if (network) result.network = network
  if (locationLabel) result.locationLabel = locationLabel
  if (row.media_display_items == null || Array.isArray(row.media_display_items)) {
    result.backgroundRecorded = Array.isArray(row.media_display_items)
      && row.media_display_items.some(item => objectValue(item).content_file_role === 4)
  }
  return result
}
