// SQLite store (Node built-in node:sqlite — no external dependencies).
import { DatabaseSync } from 'node:sqlite'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { scoreMessage } from './scoring.mjs'

// Session auth (v1.5 Fase 2): the old shared pairing token baked into the
// app is gone. Pairing mints ONE per-device session token (SHA-256 hashed
// in app_sessions); the raw token is returned exactly once, via
// /pairing-status polling, and never stored long-term. Single-owner: a new
// pairing revokes every previous session.
function hashToken(token) {
  return createHash('sha256').update(token).digest('hex')
}

export class Store {
  constructor(path) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
    this.db = new DatabaseSync(path)
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        update_key TEXT UNIQUE,
        chat_id TEXT,
        tg_message_id INTEGER,
        chat_title TEXT NOT NULL,
        sender TEXT,
        text TEXT NOT NULL,
        date_unix INTEGER NOT NULL,
        bucket TEXT NOT NULL,
        score INTEGER NOT NULL,
        can_reply INTEGER NOT NULL DEFAULT 0,
        sent_reply TEXT,
        sent_mode TEXT,
        done INTEGER NOT NULL DEFAULT 0,
        done_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS chat_settings (
        chat_id TEXT PRIMARY KEY,
        write_enabled INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS pairings (
        code TEXT PRIMARY KEY,
        telegram_user_id TEXT,
        expires_at INTEGER NOT NULL,
        used_at INTEGER
      );
      -- v1.5 Fase 2: pairing_attempts SUPERSEDES pairings (kept above only
      -- so old DB files still open). One row per pairing attempt: the
      -- 6-digit code the user types in Telegram + the polling secret the
      -- app holds while it waits for /link. session_token holds the raw
      -- token ONLY between redeem and its first delivery via
      -- /pairing-status, then is cleared; the durable record is the hash
      -- in app_sessions. (DB-file access already owns the whole backend,
      -- so a transient plaintext copy here adds no new blast radius.)
      CREATE TABLE IF NOT EXISTS pairing_attempts (
        polling_secret TEXT PRIMARY KEY,
        code TEXT NOT NULL UNIQUE,
        expires_at INTEGER NOT NULL,
        telegram_user_id TEXT,
        used_at INTEGER,
        session_token TEXT,
        token_delivered_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS app_sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        token_hash TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL,
        last_seen_at INTEGER,
        revoked INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS send_requests (
        request_id TEXT PRIMARY KEY,
        item_id INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT
      );
      -- v1.5 Fase 3: polling recovery state. telegram_state holds the
      -- last poll/update timestamps + error counters (survives restart,
      -- feeds /health diagnostics). processed_updates records every
      -- update_id the loop has handled, so a restart that redelivers
      -- updates (offset not yet persisted, crash mid-batch) never
      -- stores or replays the same update twice.
      CREATE TABLE IF NOT EXISTS telegram_state (
        key TEXT PRIMARY KEY,
        value TEXT
      );
      CREATE TABLE IF NOT EXISTS processed_updates (
        update_id INTEGER PRIMARY KEY,
        processed_at INTEGER NOT NULL
      );
    `)
    // Migration for DBs created before mark-as-done (2026-11-26): the
    // CREATE TABLE above is IF NOT EXISTS, so add the columns explicitly.
    // ALTER fails if the column already exists — that is the expected
    // steady state, not an error.
    for (const col of ['done INTEGER NOT NULL DEFAULT 0', 'done_at INTEGER']) {
      try { this.db.exec(`ALTER TABLE messages ADD COLUMN ${col}`) } catch { /* already there */ }
    }
  }

  addMessage(m) {
    const { score, bucket } = scoreMessage(m)
    const info = this.db.prepare(`
      INSERT OR IGNORE INTO messages
        (update_key, chat_id, tg_message_id, chat_title, sender, text, date_unix, bucket, score, can_reply)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      m.updateKey ?? null,
      m.chatId != null ? String(m.chatId) : null,
      m.tgMessageId ?? null,
      m.chatTitle,
      m.sender ?? '',
      m.text,
      m.dateUnix,
      bucket,
      score,
      m.canReply ? 1 : 0,
    )
    return info.changes > 0
  }

  recentMessages(hours = 24) {
    const since = Math.floor(Date.now() / 1000) - hours * 3600
    return this.db.prepare(
      // Done items are dismissed from the digest (and its counts) — they
      // still exist in the table and are still reachable via getMessage.
      'SELECT * FROM messages WHERE date_unix >= ? AND done = 0 ORDER BY date_unix DESC',
    ).all(since)
  }

  getMessage(id) {
    return this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id)
  }

  // Mark-as-done: local triage state, not a send. Idempotent — marking an
  // already-done item returns true. Returns false only when the id does
  // not exist (the endpoint answers 404 honestly in that case).
  markDone(id) {
    const row = this.getMessage(id)
    if (!row) return false
    this.db.prepare('UPDATE messages SET done = 1, done_at = ? WHERE id = ?')
      .run(Math.floor(Date.now() / 1000), id)
    return true
  }

  markSent(id, reply, mode) {
    this.db.prepare('UPDATE messages SET sent_reply = ?, sent_mode = ? WHERE id = ?')
      .run(reply, mode, id)
  }

  countMessages() {
    return this.db.prepare('SELECT COUNT(*) AS n FROM messages').get().n
  }

  setWriteEnabled(chatId, enabled) {
    this.db.prepare(`
      INSERT INTO chat_settings (chat_id, write_enabled) VALUES (?, ?)
      ON CONFLICT(chat_id) DO UPDATE SET write_enabled = excluded.write_enabled
    `).run(String(chatId), enabled ? 1 : 0)
  }

  isWriteEnabled(chatId) {
    if (chatId == null) return false
    const row = this.db.prepare('SELECT write_enabled FROM chat_settings WHERE chat_id = ?')
      .get(String(chatId))
    return !!row?.write_enabled
  }

  // v1.5 Fase 2: mint one pairing attempt — a 6-digit code for Telegram
  // plus a polling secret the app holds. Returns both; the code expires
  // in 10 minutes, same as before.
  createPairingAttempt() {
    for (let attempt = 0; attempt < 3; attempt++) {
      const code = String(Math.floor(100000 + Math.random() * 900000))
      const pollingSecret = randomBytes(24).toString('hex')
      const expires = Math.floor(Date.now() / 1000) + 10 * 60
      try {
        this.db.prepare(
          'INSERT INTO pairing_attempts (polling_secret, code, expires_at) VALUES (?, ?, ?)',
        ).run(pollingSecret, code, expires)
        return { code, pollingSecret }
      } catch {
        // 6-digit code collision (rare): retry with a fresh code.
      }
    }
    throw new Error('could not mint a pairing code')
  }

  // Redeem a code (from Telegram /link or the demo self-link). On success
  // returns the raw session token; on failure false. Single-owner: the
  // new session revokes every previous one. telegramUserId may be null
  // (demo self-link on a bot-less instance); the server decides whether
  // that is allowed — the store does not.
  redeemPairingCode(code, telegramUserId) {
    const row = this.db.prepare('SELECT * FROM pairing_attempts WHERE code = ?').get(code)
    if (!row || row.used_at || row.expires_at < Math.floor(Date.now() / 1000)) return false
    const token = randomBytes(32).toString('hex')
    this.db.prepare('UPDATE app_sessions SET revoked = 1').run()
    this.db.prepare('INSERT INTO app_sessions (token_hash, created_at) VALUES (?, ?)')
      .run(hashToken(token), Math.floor(Date.now() / 1000))
    this.db.prepare(
      'UPDATE pairing_attempts SET telegram_user_id = ?, used_at = ?, session_token = ? WHERE code = ?',
    ).run(telegramUserId == null ? null : String(telegramUserId), Math.floor(Date.now() / 1000), token, code)
    return token
  }

  // Polling side: what the app sees for its polling secret. The session
  // token is handed out exactly ONCE — the first poll after /link gets
  // it, later polls just say linked. Unknown secret -> null (404).
  getPairingStatus(pollingSecret) {
    if (typeof pollingSecret !== 'string' || !pollingSecret) return null
    const row = this.db.prepare('SELECT * FROM pairing_attempts WHERE polling_secret = ?')
      .get(pollingSecret)
    if (!row) return null
    const now = Math.floor(Date.now() / 1000)
    if (!row.used_at && row.expires_at < now) return { status: 'expired' }
    if (!row.used_at) return { status: 'pending' }
    if (row.session_token && !row.token_delivered_at) {
      const token = row.session_token
      this.db.prepare(
        'UPDATE pairing_attempts SET session_token = NULL, token_delivered_at = ? WHERE polling_secret = ?',
      ).run(now, pollingSecret)
      return { status: 'linked', sessionToken: token }
    }
    return { status: 'linked' }
  }

  // Bearer session check. Hashes the presented token and compares in
  // constant time against the stored hash; revoked sessions never pass.
  validateSessionToken(token) {
    if (typeof token !== 'string' || !token) return false
    const hash = hashToken(token)
    const row = this.db.prepare(
      'SELECT * FROM app_sessions WHERE token_hash = ? AND revoked = 0',
    ).get(hash)
    if (!row) return false
    const a = Buffer.from(row.token_hash, 'utf8')
    const b = Buffer.from(hash, 'utf8')
    if (a.length !== b.length || !timingSafeEqual(a, b)) return false
    this.db.prepare('UPDATE app_sessions SET last_seen_at = ? WHERE id = ?')
      .run(Math.floor(Date.now() / 1000), row.id)
    return true
  }

  // /send idempotency: a requestId that was already recorded means the
  // send already happened — the server must refuse the replay, not
  // re-send. Only recorded after a successful send.
  hasSendRequest(requestId) {
    if (typeof requestId !== 'string' || !requestId) return false
    return !!this.db.prepare('SELECT 1 FROM send_requests WHERE request_id = ?').get(requestId)
  }

  recordSendRequest(requestId, itemId) {
    this.db.prepare(
      'INSERT OR IGNORE INTO send_requests (request_id, item_id, created_at) VALUES (?, ?, ?)',
    ).run(requestId, itemId, Math.floor(Date.now() / 1000))
  }

  getSetting(key) {
    return this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? null
  }

  // v1.5 Fase 3: polling recovery state (telegram_state table).
  // Keys the poller uses: last_poll_at, last_update_at (ISO strings),
  // poll_errors (consecutive errors), total_polls, total_updates.
  getPollState(key) {
    return this.db.prepare('SELECT value FROM telegram_state WHERE key = ?').get(key)?.value ?? null
  }

  setPollState(key, value) {
    this.db.prepare(`
      INSERT INTO telegram_state (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(key, String(value))
  }

  // v1.5 Fase 3: processed-update ledger. An update is recorded AFTER
  // its message (or /link handling) is done, so a redelivery after a
  // crash is recognised and skipped instead of stored twice.
  recordProcessedUpdate(updateId) {
    this.db.prepare(
      'INSERT OR IGNORE INTO processed_updates (update_id, processed_at) VALUES (?, ?)',
    ).run(updateId, Math.floor(Date.now() / 1000))
  }

  hasProcessedUpdate(updateId) {
    if (!Number.isInteger(updateId)) return false
    return !!this.db.prepare('SELECT 1 FROM processed_updates WHERE update_id = ?').get(updateId)
  }

  // Keep the ledger bounded: only the most recent `keep` update_ids
  // matter (Telegram never redelivers anything older than the offset
  // window in practice). Called once per poll batch.
  pruneProcessedUpdates(keep = 1000) {
    const row = this.db.prepare('SELECT MAX(update_id) AS maxId FROM processed_updates').get()
    if (row?.maxId == null) return
    this.db.prepare('DELETE FROM processed_updates WHERE update_id <= ?')
      .run(row.maxId - keep)
  }

  setSetting(key, value) {
    this.db.prepare(`
      INSERT INTO settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(key, String(value))
  }
}
