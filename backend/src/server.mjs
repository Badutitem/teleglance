// TeleGlance backend — Node stdlib only (http + node:sqlite + fetch).
// Endpoints: /health /digest /item/:id /drafts/:id /send /done /pairing-code /pairing-status /link /chats/write /stt
// /stt forwards PCM to the STT sidecar (backend/stt-sidecar.py, free local
// faster-whisper) — the one deliberate exception to "stdlib-only": Node
// cannot run Whisper in-process. If the sidecar is down, /stt answers 503
// honestly; it never invents a transcript.
import { createServer } from 'node:http'
import { Store } from './store.mjs'
import { TelegramBot } from './telegram.mjs'
import { buildDigest, buildDrafts, detectLanguage, toDigestItem } from './scoring.mjs'
import { seed } from './seed.mjs'

const PORT = Number(process.env.PORT || 8787)
const STT_SIDECAR_URL = (process.env.STT_SIDECAR_URL || 'http://127.0.0.1:8791').replace(/\/$/, '')
const STT_MAX_B64 = 8 * 1024 * 1024 // ~6 MB PCM ≈ 3 min of 16 kHz s16le mono
const DB_PATH = process.env.TELEGLANCE_DB || new URL('../data/teleglance.sqlite', import.meta.url).pathname
// Read-only mode: the digest still builds, but /send always refuses.
// Operator-controlled via env so a demo can run hands-off safely.
const READ_ONLY = process.env.TELEGLANCE_READ_ONLY === '1'
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || ''

const store = new Store(DB_PATH)
if (store.countMessages() === 0) {
  const n = seed(store)
  console.log(`Seeded demo digest (${n} messages)`)
}

const bot = BOT_TOKEN ? new TelegramBot(BOT_TOKEN, store, {
  // Ops overrides (defaults are the Fase 3 spec values): a short
  // timeout/backoff is useful on a flaky host; the defaults stay put
  // unless the operator sets these explicitly.
  pollTimeoutMs: process.env.TELEGLANCE_POLL_TIMEOUT_MS ? Number(process.env.TELEGLANCE_POLL_TIMEOUT_MS) : undefined,
  backoffBaseMs: process.env.TELEGLANCE_POLL_BACKOFF_BASE_MS ? Number(process.env.TELEGLANCE_POLL_BACKOFF_BASE_MS) : undefined,
  backoffMaxMs: process.env.TELEGLANCE_POLL_BACKOFF_MAX_MS ? Number(process.env.TELEGLANCE_POLL_BACKOFF_MAX_MS) : undefined,
}) : null
if (bot) bot.pollLoop()

function json(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type, authorization',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
  })
  res.end(JSON.stringify(body))
}

async function readBody(req) {
  const chunks = []
  for await (const c of req) chunks.push(c)
  if (!chunks.length) return {}
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { return {} }
}

// v1.5 Fase 2: per-device session auth. The old shared pairing token
// (baked into the app + public repo) is gone — no header but
// `Authorization: Bearer <session token>` passes. Sessions are minted by
// pairing (see /pairing-code, /pairing-status, /link) and stored hashed.
function authed(req) {
  const header = req.headers['authorization']
  if (typeof header !== 'string') return false
  const match = header.match(/^Bearer\s+(\S+)$/i)
  if (!match) return false
  return store.validateSessionToken(match[1])
}

// Rate limit for GET /pairing-code: a 6-digit code is brute-forceable on a
// public host. Max 5 codes per IP per 10 minutes, then an honest 429.
// In-memory only; a restart resets the buckets (acceptable for a demo).
const PAIRING_CODE_WINDOW_MS = 10 * 60 * 1000
const PAIRING_CODE_MAX = 5
const pairingCodeHits = new Map() // ip -> [epochMs, ...]

function clientIp(req) {
  const fwd = req.headers['x-forwarded-for']
  if (typeof fwd === 'string' && fwd.trim()) return fwd.split(',')[0].trim()
  return req.socket.remoteAddress || 'unknown'
}

function pairingCodeAllowed(req) {
  const ip = clientIp(req)
  const now = Date.now()
  const hits = (pairingCodeHits.get(ip) || []).filter(t => now - t < PAIRING_CODE_WINDOW_MS)
  if (hits.length >= PAIRING_CODE_MAX) {
    pairingCodeHits.set(ip, hits)
    return false
  }
  hits.push(now)
  pairingCodeHits.set(ip, hits)
  // Prune stale buckets so the map does not grow forever.
  for (const [key, times] of pairingCodeHits) {
    if (times.every(t => now - t >= PAIRING_CODE_WINDOW_MS)) pairingCodeHits.delete(key)
  }
  return true
}

// Validate a base64 PCM payload (s16le 16 kHz mono, as the G2 mic emits).
// Returns the decoded Buffer, or null when there is nothing to transcribe.
function decodePcm(audio) {
  if (typeof audio !== 'string' || !audio) return null
  let buf
  try { buf = Buffer.from(audio, 'base64') } catch { return null }
  if (!buf.length || buf.length % 2 !== 0) return null
  return buf
}

async function transcribeViaSidecar(audioB64, language) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 60000)
  try {
    const res = await fetch(`${STT_SIDECAR_URL}/transcribe`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ audio: audioB64, language }),
      signal: ctrl.signal,
    })
    const data = await res.json().catch(() => ({}))
    return { status: res.status, data }
  } finally {
    clearTimeout(timer)
  }
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`)
  const path = url.pathname
  try {
    if (req.method === 'OPTIONS') return json(res, 204, {})

    if (path === '/health') {
      // v1.5 Fase 3: poll diagnostics ride along — the old fields
      // (ok, telegramIngest, readOnly, authMode, messages) are untouched.
      // With no bot configured the poller is 'disabled' with null times.
      const poll = bot ? bot.getPollStatus() : { pollStatus: 'disabled', lastPollAt: null, lastUpdateAt: null, pollErrors: 0 }
      return json(res, 200, { ok: true, telegramIngest: !!bot, readOnly: READ_ONLY, authMode: 'session', messages: store.countMessages(), pollStatus: poll.pollStatus, lastPollAt: poll.lastPollAt, lastUpdateAt: poll.lastUpdateAt, pollErrors: poll.pollErrors })
    }

    if (path === '/digest' && req.method === 'GET') {
      // Read endpoints are gated too: on a public host anyone who knows
      // the URL could otherwise read the whole digest. The app sends its
      // per-device session token on this fetch (see app/src/main.ts
      // loadDigest + app/src/session.ts).
      if (!authed(req)) return json(res, 401, { error: 'bad session token — pair the app first' })
      const digest = buildDigest(store.recentMessages())
      digest.readOnly = READ_ONLY
      // Demo chats bypass the toggle in /send, so report them as enabled.
      for (const item of digest.items) {
        item.writeEnabled = store.isWriteEnabled(item.chatId) || String(item.chatId).startsWith('demo-')
      }
      return json(res, 200, digest)
    }

    const itemMatch = path.match(/^\/item\/(\d+)$/)
    if (itemMatch && req.method === 'GET') {
      if (!authed(req)) return json(res, 401, { error: 'bad session token — pair the app first' })
      const row = store.getMessage(Number(itemMatch[1]))
      if (!row) return json(res, 404, { error: 'item not found' })
      const item = toDigestItem(row)
      item.writeEnabled = store.isWriteEnabled(row.chat_id) || String(row.chat_id || '').startsWith('demo-')
      item.readOnly = READ_ONLY
      return json(res, 200, item)
    }

    const draftsMatch = path.match(/^\/drafts\/(\d+)$/)
    if (draftsMatch && req.method === 'GET') {
      if (!authed(req)) return json(res, 401, { error: 'bad session token — pair the app first' })
      const row = store.getMessage(Number(draftsMatch[1]))
      if (!row) return json(res, 404, { error: 'item not found' })
      return json(res, 200, { itemId: row.id, drafts: buildDrafts(row) })
    }

    if (path === '/pairing-code' && req.method === 'GET') {
      if (!pairingCodeAllowed(req)) return json(res, 429, { error: 'too many pairing codes — try again in a few minutes' })
      const attempt = store.createPairingAttempt()
      return json(res, 200, { code: attempt.code, pollingSecret: attempt.pollingSecret, expiresInSec: 600 })
    }

    // The app polls this with the polling secret from /pairing-code while
    // the user sends /link <code> to the bot. Before that: pending.
    // After: linked + the session token, delivered exactly once.
    if (path === '/pairing-status' && req.method === 'GET') {
      const secret = url.searchParams.get('secret')
      if (!secret) return json(res, 400, { error: 'secret query param required' })
      const status = store.getPairingStatus(secret)
      if (!status) return json(res, 404, { error: 'unknown pairing attempt' })
      return json(res, 200, status)
    }

    if (path === '/link' && req.method === 'POST') {
      const body = await readBody(req)
      if (!body.code) return json(res, 400, { linked: false })
      // Demo self-link: on an instance with NO Telegram bot (the public
      // seed-only Railway demo), the app itself may complete the link —
      // there is no bot to send /link to. On a bot instance this is
      // refused: pairing must come from Telegram, so a stolen code alone
      // cannot mint a session for the real backend.
      if (!body.telegramUserId && BOT_TOKEN) {
        return json(res, 400, { linked: false, error: 'telegramUserId required — send /link <code> to the Telegram bot' })
      }
      const token = store.redeemPairingCode(String(body.code), body.telegramUserId ?? null)
      // The session token itself is NOT returned here — the /link caller
      // is the bot/user in Telegram, not the app. The app picks the token
      // up via /pairing-status polling.
      return json(res, token ? 200 : 400, { linked: !!token })
    }

    if (path === '/chats/write' && req.method === 'POST') {
      const body = await readBody(req)
      if (!authed(req)) return json(res, 401, { error: 'bad session token — pair the app first' })
      store.setWriteEnabled(body.chatId, !!body.enabled)
      return json(res, 200, { chatId: String(body.chatId), writeEnabled: !!body.enabled })
    }

    if (path === '/done' && req.method === 'POST') {
      const body = await readBody(req)
      // Mark-as-done is local triage, not a send: it needs the session
      // token (only the paired user may dismiss items) but deliberately
      // needs NO per-chat write gate and is NOT blocked by read-only mode
      // — nothing is posted to Telegram.
      if (!authed(req)) return json(res, 401, { error: 'bad session token — pair the app first' })
      const itemId = Number(body.itemId)
      if (!Number.isInteger(itemId) || itemId <= 0) return json(res, 400, { error: 'itemId required' })
      if (!store.markDone(itemId)) return json(res, 404, { error: 'item not found' })
      return json(res, 200, { done: true, itemId })
    }

    if (path === '/stt' && req.method === 'POST') {
      const body = await readBody(req)
      if (!authed(req)) return json(res, 401, { error: 'bad session token — pair the app first' })
      if (typeof body.audio === 'string' && body.audio.length > STT_MAX_B64) {
        return json(res, 413, { error: 'audio too long (max ~3 minutes)' })
      }
      const pcm = decodePcm(body.audio)
      if (!pcm) {
        // Empty buffer (e.g. simulator with no live mic): an honest error,
        // never a scripted or invented transcript.
        return json(res, 400, { error: 'no audio captured — nothing to transcribe' })
      }
      // STT language follows the message being answered (bilingual, like
      // the drafts); an explicit body.language overrides it.
      let language = body.language === 'id' || body.language === 'en' ? body.language : null
      if (!language && body.itemId) {
        const row = store.getMessage(Number(body.itemId))
        if (row) language = detectLanguage(row.text || '')
      }
      language = language || 'en'
      const t0 = Date.now()
      let stt
      try {
        stt = await transcribeViaSidecar(body.audio, language)
      } catch {
        return json(res, 503, { error: 'speech service unavailable — start the STT sidecar (backend/start-stt-sidecar.sh)' })
      }
      if (stt.status !== 200) {
        return json(res, stt.status === 422 ? 422 : 502, {
          error: stt.data.error || `speech service failed (HTTP ${stt.status})`,
        })
      }
      if (!stt.data.transcript) {
        return json(res, 422, { error: 'no speech detected in the recording' })
      }
      return json(res, 200, {
        transcript: stt.data.transcript,
        language: stt.data.language || language,
        durationSec: stt.data.durationSec,
        sttMs: Date.now() - t0,
      })
    }

    if (path === '/send' && req.method === 'POST') {
      const body = await readBody(req)
      if (!authed(req)) return json(res, 401, { error: 'bad session token — pair the app first' })
      if (READ_ONLY) return json(res, 403, { error: 'read-only mode is on — sending is disabled' })
      const row = store.getMessage(Number(body.itemId))
      if (!row) return json(res, 404, { error: 'item not found' })
      if (!row.can_reply) {
        return json(res, 422, { error: 'draft-only item: a bot cannot post into a private DM it is not part of' })
      }
      const isDemoChat = String(row.chat_id || '').startsWith('demo-')
      if (!isDemoChat && !store.isWriteEnabled(row.chat_id)) {
        return json(res, 403, { error: 'writes are disabled for this chat (enable per-chat writes first)' })
      }
      // Voice replies send the spoken transcript as custom text; typed
      // drafts keep the existing draftIndex path. Same checks either way.
      let draft
      if (typeof body.text === 'string') {
        draft = body.text.trim()
        if (!draft) return json(res, 400, { error: 'empty reply text' })
        if (draft.length > 500) return json(res, 400, { error: 'reply text too long (max 500 chars)' })
      } else {
        const drafts = buildDrafts(row)
        draft = drafts[Number(body.draftIndex || 0)]
        if (!draft) return json(res, 400, { error: 'draft index out of range' })
      }

      // Idempotency (v1.5 Fase 2, optional for the caller): a requestId
      // the server has already seen means this send already happened —
      // refuse the replay with an honest 409 instead of posting twice.
      // The check runs AFTER all gates, so a rejected first attempt
      // (403/422/400) never burns its requestId.
      const requestId = typeof body.requestId === 'string' && body.requestId ? body.requestId : null
      if (requestId && store.hasSendRequest(requestId)) {
        return json(res, 409, { sent: false, duplicate: true, error: 'duplicate requestId — this send was already recorded' })
      }

      let mode = 'demo-log'
      if (bot && row.chat_id && !isDemoChat) {
        await bot.sendReply(row, draft)
        mode = 'telegram'
      }
      store.markSent(row.id, draft, mode)
      if (requestId) store.recordSendRequest(requestId, row.id)
      return json(res, 200, { sent: true, mode, text: draft, chatTitle: row.chat_title })
    }

    return json(res, 404, { error: 'not found' })
  } catch (e) {
    return json(res, 500, { error: e.message })
  }
})

server.listen(PORT, () => {
  console.log(`TeleGlance backend on http://127.0.0.1:${PORT} (telegram ingest: ${bot ? 'on' : 'off — set TELEGRAM_BOT_TOKEN'})`)
})
