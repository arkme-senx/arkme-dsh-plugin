import type { DatabaseSync } from 'node:sqlite'
import { ArkmePluginError } from './services/service-error.js'

export interface ChatReadTarget { scope: string; chatUid: string; kind: 'private_chat' | 'group_chat' }
export interface ChatReadIntent extends ChatReadTarget { readSequence: number; readAt: number; ackId: string }

const COLUMNS = 'scope, chat_uid AS chatUid, kind, read_sequence AS readSequence, read_at AS readAt, ack_id AS ackId'
const CAPACITY = 1024

/** One monotone pending cursor per account and chat. Holds no message bodies or authorization tokens. */
export class LocalChatReadIntents {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS chat_read_intents (
      scope TEXT NOT NULL, chat_uid TEXT NOT NULL, kind TEXT NOT NULL, read_sequence INTEGER NOT NULL,
      read_at INTEGER NOT NULL, ack_id TEXT NOT NULL, tried_at INTEGER NOT NULL, PRIMARY KEY(scope,chat_uid))`)
  }

  get(scope: string, uid: string): ChatReadIntent | undefined {
    return this.db.prepare(`SELECT ${COLUMNS} FROM chat_read_intents WHERE scope=? AND chat_uid=?`)
      .get(scope, uid) as unknown as ChatReadIntent | undefined
  }

  list(scope: string): ChatReadIntent[] {
    return this.db.prepare(`SELECT ${COLUMNS} FROM chat_read_intents WHERE scope=? ORDER BY tried_at,read_at,chat_uid LIMIT 16`)
      .all(scope) as unknown as ChatReadIntent[]
  }

  retain(intent: ChatReadIntent): ChatReadIntent {
    const { scope, chatUid, kind, readSequence, readAt, ackId } = intent
    // Admission and replacement are atomic across connections; never evict another unread intent.
    const result = this.db.prepare(`INSERT INTO chat_read_intents
      SELECT ?,?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM chat_read_intents) < ? OR EXISTS
      (SELECT 1 FROM chat_read_intents WHERE scope=? AND chat_uid=?)
      ON CONFLICT(scope,chat_uid) DO UPDATE SET read_sequence=excluded.read_sequence,read_at=excluded.read_at,
      ack_id=excluded.ack_id,tried_at=excluded.tried_at WHERE excluded.read_sequence>chat_read_intents.read_sequence`)
      .run(scope, chatUid, kind, readSequence, readAt, ackId, Date.now(), CAPACITY, scope, chatUid)
    if (result.changes === 1) return intent
    const retained = this.get(scope, chatUid)
    if (!retained) throw new ArkmePluginError('source-read-queue-full', '离线阅读记录已满，请联网后重试', true, 503)
    return retained
  }

  tried(intent: ChatReadIntent): void {
    this.db.prepare('UPDATE chat_read_intents SET tried_at=? WHERE scope=? AND chat_uid=? AND ack_id=?')
      .run(Date.now(), intent.scope, intent.chatUid, intent.ackId)
  }

  remove(intent: ChatReadIntent): void {
    this.db.prepare('DELETE FROM chat_read_intents WHERE scope=? AND chat_uid=? AND ack_id=?')
      .run(intent.scope, intent.chatUid, intent.ackId)
  }

  clear(scope: string): void { this.db.prepare('DELETE FROM chat_read_intents WHERE scope=?').run(scope) }
}
