import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'

// v1.5 Fase 2: the shared pairing token is gone. Tests pair the real way
// (code -> /link -> /pairing-status -> Bearer session token) and then
// exercise the gated endpoints with that token.
const WRONG = 'definitely-not-a-session-token'

// --- HTTP integration tests against the real server ---
// Own port: each test file spawns its own server, so the in-memory
// /pairing-code rate-limit buckets never leak across files.
let server
let sessionToken
const SERVER_PORT = 18791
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

// Full pairing flow, exactly as the app does it (minus the Telegram leg —
// the test server has no bot, so /link is called directly with a user id).
async function pair() {
  const codeRes = await fetch(`${BASE}/pairing-code`)
  assert.equal(codeRes.status, 200)
  const { code, pollingSecret } = await codeRes.json()
  assert.match(code, /^\d{6}$/)
  assert.equal(typeof pollingSecret, 'string')
  const link = await fetch(`${BASE}/link`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, telegramUserId: 'test-user' }),
  })
  assert.equal(link.status, 200)
  assert.equal((await link.json()).linked, true)
  const status = await fetch(`${BASE}/pairing-status?secret=${encodeURIComponent(pollingSecret)}`)
  assert.equal(status.status, 200)
  const data = await status.json()
  assert.equal(data.status, 'linked')
  assert.match(data.sessionToken, /^[0-9a-f]{64}$/)
  return data.sessionToken
}

before(async () => {
  server = spawn('node', ['src/server.mjs'], {
    cwd: new URL('..', import.meta.url).pathname,
    env: { ...process.env, PORT: String(SERVER_PORT), TELEGLANCE_DB: ':memory:' },
    stdio: 'pipe',
  })
  await waitHealth(`${BASE}/health`)
  sessionToken = await pair()
})

after(async () => {
  server.kill()
})

function bearer(token) {
  return token ? { authorization: `Bearer ${token}` } : {}
}

function get(path, token = sessionToken) {
  return fetch(`${BASE}${path}`, { headers: bearer(token) })
}

test('/digest requires a session token', async () => {
  const noToken = await get('/digest', null)
  assert.equal(noToken.status, 401)
  assert.match((await noToken.json()).error, /session token/i)

  const wrongToken = await get('/digest', WRONG)
  assert.equal(wrongToken.status, 401)

  // The old shared-token header must NOT pass any more.
  const oldHeader = await fetch(`${BASE}/digest`, { headers: { 'x-pairing-token': 'teleglance-dev' } })
  assert.equal(oldHeader.status, 401)

  const ok = await get('/digest')
  assert.equal(ok.status, 200)
  const data = await ok.json()
  assert.equal(data.counts.urgent, 1) // seed demo digest still intact
})

test('/item/:id requires a session token', async () => {
  assert.equal((await get('/item/1', null)).status, 401)
  assert.equal((await get('/item/1', WRONG)).status, 401)

  const ok = await get('/item/1')
  assert.equal(ok.status, 200)
  assert.equal((await ok.json()).id, 1)

  const missing = await get('/item/999')
  assert.equal(missing.status, 404)
})

test('/drafts/:id requires a session token', async () => {
  assert.equal((await get('/drafts/1', null)).status, 401)
  assert.equal((await get('/drafts/1', WRONG)).status, 401)

  const ok = await get('/drafts/1')
  assert.equal(ok.status, 200)
  const data = await ok.json()
  assert.equal(data.itemId, 1)
  assert.equal(data.drafts.length, 3)

  const missing = await get('/drafts/999')
  assert.equal(missing.status, 404)
})

test('/health stays open (healthchecks need no token)', async () => {
  const r = await fetch(`${BASE}/health`)
  assert.equal(r.status, 200)
  assert.equal((await r.json()).ok, true)
})
