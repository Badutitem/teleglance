import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'

// The /pairing-code rate limit lives in its own file (own server, own
// port) because the bucket is per-IP: any other pairing-code call in the
// same server would eat into the 5-code allowance.
let server
const SERVER_PORT = 18793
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

test('/pairing-code rate limit: 5 codes, then an honest 429', async () => {
  for (let i = 0; i < 5; i++) {
    const r = await fetch(`${BASE}/pairing-code`)
    assert.equal(r.status, 200, `call ${i + 1} should succeed`)
    const data = await r.json()
    assert.match(data.code, /^\d{6}$/)
    assert.equal(typeof data.pollingSecret, 'string')
    assert.equal(data.expiresInSec, 600)
  }
  const limited = await fetch(`${BASE}/pairing-code`)
  assert.equal(limited.status, 429)
  assert.match((await limited.json()).error, /too many/i)
})
