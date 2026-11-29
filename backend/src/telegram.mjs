// Telegram Bot API client + long-polling ingest.
// Bot API only: the bot sees chats it belongs to and messages forwarded to it.
// It can never read a user's private DMs — that boundary is by design.
//
// v1.5 Fase 3 — polling recovery (26 Nov the loop stalled ~4 min with the
// backend still up; a restart swallowed the stuck update). The loop now:
//  * single-flight: never two getUpdates in flight at once (pollOnce
//    returns null when a poll is already running);
//  * bounded waits: getUpdates long-poll 25 s, HTTP abort at 35 s —
//    nothing hangs forever;
//  * backoff on error: 3 s, doubling, capped at 60 s, reset on success;
//  * durable state: telegram_state (last poll/update, error counters) +
//    processed_updates (every handled update_id) in SQLite, so a restart
//    neither loses nor duplicates an update;
//  * structured one-line JSON logs, only on activity / error / recovery —
//    an empty 25 s long-poll stays silent.
const POLL_LONG_TIMEOUT_SEC = 25
const POLL_HTTP_TIMEOUT_MS = 35000
const POLL_BACKOFF_BASE_MS = 3000
const POLL_BACKOFF_MAX_MS = 60000
const POLL_BACKOFF_FACTOR = 2
const PROCESSED_KEEP = 1000
// Breather after an empty poll. A real long-poll already waits ~25 s
// server-side, so this is normally invisible — but if the API ever
// answers instantly (outage, timeout: 0), it stops the loop spinning
// hot and starving the event loop.
const POLL_IDLE_DELAY_MS = 1000

export class TelegramBot {
  constructor(token, store, opts = {}) {
    this.token = token
    this.store = store
    this.base = `https://api.telegram.org/bot${token}`
    // Injectable for tests: fetchImpl (stub the Bot API), pollTimeoutMs,
    // backoffBaseMs / backoffMaxMs (shrink the waits so failure tests
    // run in milliseconds, not minutes). Production defaults per spec.
    this.fetchImpl = opts.fetchImpl || fetch
    this.pollTimeoutMs = opts.pollTimeoutMs ?? POLL_HTTP_TIMEOUT_MS
    this.backoffBaseMs = opts.backoffBaseMs ?? POLL_BACKOFF_BASE_MS
    this.backoffMaxMs = opts.backoffMaxMs ?? POLL_BACKOFF_MAX_MS
    this._pollInFlight = false
    this._loopPromise = null
    this.stopped = false
    // Diagnostics, restored from durable state so a restart keeps the
    // last known poll/update times instead of reporting a blank slate.
    this._lastPollAt = store.getPollState('last_poll_at') || null
    this._lastUpdateAt = store.getPollState('last_update_at') || null
    this._pollErrors = Number(store.getPollState('poll_errors') || 0)
    this._totalPolls = Number(store.getPollState('total_polls') || 0)
    this._totalUpdates = Number(store.getPollState('total_updates') || 0)
    this._lastError = store.getPollState('last_error') || null
  }

  // Backoff for the n-th consecutive failure (n starts at 1): 3 s, 6 s,
  // 12 s, 24 s, 48 s, then capped at 60 s.
  backoffMsFor(failures) {
    return Math.min(
      this.backoffBaseMs * POLL_BACKOFF_FACTOR ** Math.max(0, failures - 1),
      this.backoffMaxMs,
    )
  }

  // One structured log line per poll event. Empty polls stay silent.
  logPoll(event, fields = {}) {
    console.log(JSON.stringify({ service: 'telegram-poll', event, ...fields }))
  }

  // Diagnostics for /health. pollStatus: 'disabled' is reported by the
  // server when there is no bot at all; here: 'polling' while a getUpdates
  // is in flight, 'error' while the consecutive-error streak is > 0,
  // 'ok' once a poll has succeeded, 'idle' before the first poll.
  getPollStatus() {
    const pollStatus = this._pollInFlight
      ? 'polling'
      : this._pollErrors > 0
        ? 'error'
        : this._lastPollAt
          ? 'ok'
          : 'idle'
    return {
      pollStatus,
      lastPollAt: this._lastPollAt,
      lastUpdateAt: this._lastUpdateAt,
      pollErrors: this._pollErrors,
      totalPolls: this._totalPolls,
      totalUpdates: this._totalUpdates,
      lastError: this._lastError,
    }
  }

  async api(method, body = {}, opts = {}) {
    const timeoutMs = opts.timeoutMs ?? POLL_HTTP_TIMEOUT_MS
    const res = await this.fetchImpl(`${this.base}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      // AbortSignal.timeout: the request can never hang past this, even
      // if the network stalls mid-long-poll (the 26 Nov failure mode).
      signal: AbortSignal.timeout(timeoutMs),
    })
    const data = await res.json().catch(() => ({}))
    if (!data.ok) throw new Error(`Telegram ${method} failed: ${data.description || res.status}`)
    return data.result
  }

  senderName(from) {
    if (!from) return 'Unknown'
    return [from.first_name, from.last_name].filter(Boolean).join(' ') || from.username || 'Unknown'
  }

  /** Map one Bot API update into a stored message. Returns true if stored. */
  handleUpdate(update) {
    const msg = update.message || update.channel_post
    if (!msg) return false
    const text = (msg.text || msg.caption || '').trim()
    if (!text) return false
    const chat = msg.chat || {}

    // Pairing: "/link 123456" sent to the bot binds that Telegram user
    // and mints the app's session token (delivered via /pairing-status).
    // A bare "/link" gets the usage reply instead of landing in the digest.
    if (text === '/link' || text.startsWith('/link ')) {
      const code = text.split(/\s+/)[1]
      const token = code && this.store.redeemPairingCode(code, msg.from?.id ?? chat.id)
      const ok = !!token
      this.api('sendMessage', {
        chat_id: chat.id,
        text: !code
          ? 'Usage: /link <6-digit code> — generate the code in the TeleGlance app under [Pair this app].'
          : ok
            ? 'TeleGlance linked. Your glasses app can now read the digest from chats this bot belongs to.'
            : 'That pairing code is invalid or expired. Generate a new one in the TeleGlance app.',
      }).catch(() => {})
      return false
    }
    if (text === '/start') {
      this.api('sendMessage', {
        chat_id: chat.id,
        text: 'TeleGlance bot is live. Add me to a group (or make me admin of a channel) and I will build your glasses digest. Send /link <code> to pair the app.',
      }).catch(() => {})
      return false
    }

    const forwarded = !!(msg.forward_origin || msg.forward_from || msg.forward_from_chat)
    const isGroupLike = ['group', 'supergroup', 'channel'].includes(chat.type)
    return this.store.addMessage({
      updateKey: `tg-${update.update_id}`,
      chatId: forwarded ? `inbox-${chat.id}` : chat.id,
      tgMessageId: msg.message_id,
      chatTitle: forwarded ? 'Forwarded inbox' : (chat.title || 'Private chat'),
      sender: this.senderName(msg.from),
      text,
      dateUnix: msg.date || Math.floor(Date.now() / 1000),
      // A bot cannot post into a private DM it is not part of, so forwarded
      // inbox items are draft-only. Group/channel items can be replied to.
      canReply: isGroupLike && !forwarded,
    })
  }

  // One long-poll round. Returns the number of updates processed, or
  // null when another poll is already in flight (single-flight guard).
  // Throws on fetch/timeout failure — the caller (pollLoop) backs off
  // and retries; diagnostics are updated here either way.
  async pollOnce() {
    if (this._pollInFlight) return null
    this._pollInFlight = true
    try {
      const offset = Number(this.store.getSetting('tg_offset') || 0)
      const updates = await this.api('getUpdates', {
        offset,
        timeout: POLL_LONG_TIMEOUT_SEC,
        allowed_updates: ['message', 'channel_post'],
      }, { timeoutMs: this.pollTimeoutMs })
      const wasErroring = this._pollErrors > 0
      this._lastPollAt = new Date().toISOString()
      this._pollErrors = 0
      this._lastError = null
      this._totalPolls += 1
      this.store.setPollState('last_poll_at', this._lastPollAt)
      this.store.setPollState('poll_errors', '0')
      this.store.setPollState('last_error', '')
      this.store.setPollState('total_polls', String(this._totalPolls))
      let stored = 0
      for (const u of updates) {
        const id = u.update_id
        // Restart redelivery: Telegram may resend updates whose offset
        // was never persisted (crash mid-batch). Skip what the ledger
        // already holds, but still advance the offset past it.
        if (Number.isInteger(id) && this.store.hasProcessedUpdate(id)) {
          this.store.setSetting('tg_offset', id + 1)
          continue
        }
        try { if (this.handleUpdate(u)) stored += 1 } catch (e) { console.error('ingest error', e.message) }
        if (Number.isInteger(id)) {
          this.store.recordProcessedUpdate(id)
          this.store.setSetting('tg_offset', id + 1)
        }
      }
      if (updates.length > 0) {
        this._lastUpdateAt = new Date().toISOString()
        this._totalUpdates += updates.length
        this.store.setPollState('last_update_at', this._lastUpdateAt)
        this.store.setPollState('total_updates', String(this._totalUpdates))
        this.store.pruneProcessedUpdates(PROCESSED_KEEP)
        this.logPoll('poll_ok', { updates: updates.length, stored, recovered: wasErroring })
      } else if (wasErroring) {
        this.logPoll('poll_ok', { updates: 0, stored: 0, recovered: true })
      }
      return updates.length
    } catch (e) {
      this._pollErrors += 1
      this._lastError = e.message
      this.store.setPollState('poll_errors', String(this._pollErrors))
      this.store.setPollState('last_error', e.message)
      this.logPoll('poll_error', { error: e.message, consecutiveErrors: this._pollErrors })
      throw e
    } finally {
      this._pollInFlight = false
    }
  }

  // The loop: one poll at a time, forever until stop() is called.
  // Idempotent — a second call returns the running loop's promise
  // instead of starting a second loop. On error, wait the backoff for
  // the current consecutive-failure count, then retry.
  pollLoop() {
    if (this._loopPromise) return this._loopPromise
    this._loopPromise = (async () => {
      this.logPoll('poll_start', {})
      while (!this.stopped) {
        try {
          const n = await this.pollOnce()
          // Empty poll: breathe before the next round so a fast-answering
          // API can never spin the loop hot (see POLL_IDLE_DELAY_MS).
          if (n === 0 && !this.stopped) {
            await new Promise(r => setTimeout(r, POLL_IDLE_DELAY_MS))
          }
        } catch {
          if (this.stopped) break
          const delay = this.backoffMsFor(this._pollErrors)
          this.logPoll('poll_retry', { delayMs: delay, consecutiveErrors: this._pollErrors })
          await new Promise(r => setTimeout(r, delay))
        }
      }
      this.logPoll('poll_stop', {})
      // Allow a fresh pollLoop() call later (e.g. tests that stop and
      // restart the loop on the same bot instance).
      this._loopPromise = null
      this.stopped = false
    })()
    return this._loopPromise
  }

  // Ask the loop to finish after the in-flight poll (if any) settles.
  // The loop promise resolves; a later pollLoop() call starts a fresh one.
  stop() {
    this.stopped = true
  }

  async sendReply(item, text) {
    return this.api('sendMessage', {
      chat_id: item.chat_id,
      text,
      reply_to_message_id: item.tg_message_id || undefined,
    })
  }
}
