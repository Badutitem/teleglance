import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { Store } from '../src/store.mjs'

// v1.5 Fase 2: the pairing lifecycle end to end — code, poll, link,
// token delivered once, old session revoked on re-pair, /send requestId
// idempotency. The test server has no Telegram bot token, so the
// Telegram leg is simulated by calling /link directly (and the demo
// self-link path is exercised explicitly).
let server
const SERVER_PORT = 18792
const BASE = `http://127.0.0.1:${SERVER_PORT}`

async function waitHealth(url, tries = 50) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url)
      if (r.ok) return true
    } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, 100))
  }
  throw new Error(`never healthy: ${url}`)
}

before(async () => {
  server = spawn('node', ['src/server.mjs'], {
    cwd: new URL('..', import.meta.url).pathname,
    env: { ...process.env, PORT: String(SERVER_PORT), TELEGLANCE_DB: ':memory:' },
    stdio: 'pipe',
  })
  await waitHealth(`${BASE}/health`)
})

after(async () => {
  server.kill()
})

async function newCode() {
  const r = await fetch(`${BASE}/pairing-code`)
  assert.equal(r.status, 200)
  return r.json() // { code, pollingSecret, expiresInSec }
}

async function linkCode(code, telegramUserId = 'test-user') {
  return fetch(`${BASE}/link`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, telegramUserId }),
  })
}

async function pairFull(telegramUserId = 'test-user') {
  const { code, pollingSecret } = await newCode()
  const link = await linkCode(code, telegramUserId)
  assert.equal(link.status, 200)
  const status = await fetch(`${BASE}/pairing-status?secret=${encodeURIComponent(pollingSecret)}`)
  const data = await status.json()
  assert.equal(data.status, 'linked')
  assert.match(data.sessionToken, /^[0-9a-f]{64}$/)
  return { token: data.sessionToken, pollingSecret }
}

function bearer(token) {
  return token ? { authorization: `Bearer ${token}` } : {}
}

// --- Store-level: expiry + unknown tokens (pure, no HTTP) ---
test('Store: an expired pairing attempt cannot be redeemed', () => {
  const store = new Store(':memory:')
  const { code } = store.createPairingAttempt()
  // Expire it by hand (the store mints 10-minute codes; tests do not wait).
  store.db.prepare('UPDATE pairing_attempts SET expires_at = ? WHERE code = ?')
    .run(Math.floor(Date.now() / 1000) - 1, code)
  assert.equal(store.redeemPairingCode(code, 'u1'), false)
  assert.equal(store.validateSessionToken('nope'), false)
})

test('Store: redeem mints a session token, validates once, unknown fails', () => {
  const store = new Store(':memory:')
  const { code, pollingSecret } = store.createPairingAttempt()
  assert.deepEqual(store.getPairingStatus(pollingSecret), { status: 'pending' })
  const token = store.redeemPairingCode(code, 'u1')
  assert.match(token, /^[0-9a-f]{64}$/)
  assert.equal(store.validateSessionToken(token), true)
  assert.equal(store.validateSessionToken('0'.repeat(64)), false)
  // Redeeming the same code twice fails — the code is spent.
  assert.equal(store.redeemPairingCode(code, 'u1'), false)
})

// --- HTTP: /pairing-status before and after /link ---
test('/pairing-status is pending before /link, linked with a token after — once', async () => {
  const { code, pollingSecret } = await newCode()
  const before = await fetch(`${BASE}/pairing-status?secret=${encodeURIComponent(pollingSecret)}`)
  assert.equal(before.status, 200)
  assert.deepEqual(await before.json(), { status: 'pending' })

  const bad = await linkCode('000000')
  assert.equal(bad.status, 400)
  assert.equal((await bad.json()).linked, false)

  const link = await linkCode(code)
  assert.equal(link.status, 200)
  assert.equal((await link.json()).linked, true)

  const after = await fetch(`${BASE}/pairing-status?secret=${encodeURIComponent(pollingSecret)}`)
  const data = await after.json()
  assert.equal(data.status, 'linked')
  assert.match(data.sessionToken, /^[0-9a-f]{64}$/)

  // Second poll: still linked, but the token is NOT delivered again.
  const again = await fetch(`${BASE}/pairing-status?secret=${encodeURIComponent(pollingSecret)}`)
  const againData = await again.json()
  assert.equal(againData.status, 'linked')
  assert.equal(againData.sessionToken, undefined)
})

test('/pairing-status rejects a missing or unknown secret', async () => {
  assert.equal((await fetch(`${BASE}/pairing-status`)).status, 400)
  const unknown = await fetch(`${BASE}/pairing-status?secret=${'a'.repeat(48)}`)
  assert.equal(unknown.status, 404)
})

// --- HTTP: single-owner — re-pairing revokes the old session ---
test('re-pairing revokes the previous session token', async () => {
  const first = await pairFull()
  const digestOk = await fetch(`${BASE}/digest`, { headers: bearer(first.token) })
  assert.equal(digestOk.status, 200)

  const second = await pairFull()
  assert.notEqual(second.token, first.token)

  const oldNow = await fetch(`${BASE}/digest`, { headers: bearer(first.token) })
  assert.equal(oldNow.status, 401)
  const newNow = await fetch(`${BASE}/digest`, { headers: bearer(second.token) })
  assert.equal(newNow.status, 200)
})

// --- HTTP: demo self-link (no bot on this server) ---
test('/link without telegramUserId works on a bot-less instance (demo path)', async () => {
  const { code, pollingSecret } = await newCode()
  const link = await fetch(`${BASE}/link`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code }),
  })
  assert.equal(link.status, 200)
  assert.equal((await link.json()).linked, true)
  const status = await fetch(`${BASE}/pairing-status?secret=${encodeURIComponent(pollingSecret)}`)
  assert.equal((await status.json()).status, 'linked')
})

// --- HTTP: /send requestId idempotency ---
test('/send with a repeated requestId is refused 409, a fresh one sends', async () => {
  const { token } = await pairFull()
  const headers = { 'content-type': 'application/json', ...bearer(token) }
  const send = (body) => fetch(`${BASE}/send`, { method: 'POST', headers, body: JSON.stringify(body) })

  const first = await send({ itemId: 1, draftIndex: 0, requestId: 'req-demo-1' })
  assert.equal(first.status, 200)
  assert.equal((await first.json()).sent, true)

  const replay = await send({ itemId: 1, draftIndex: 0, requestId: 'req-demo-1' })
  assert.equal(replay.status, 409)
  const replayData = await replay.json()
  assert.equal(replayData.duplicate, true)
  assert.match(replayData.error, /duplicate requestId/i)

  // A fresh requestId still sends (markSent overwrites the demo reply).
  const fresh = await send({ itemId: 1, draftIndex: 0, requestId: 'req-demo-2' })
  assert.equal(fresh.status, 200)

  // No requestId at all: old behaviour, still allowed.
  const noId = await send({ itemId: 1, draftIndex: 0 })
  assert.equal(noId.status, 200)
})
