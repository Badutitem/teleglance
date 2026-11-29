import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../src/store.mjs'
import { TelegramBot } from '../src/telegram.mjs'

// v1.5 Fase 3: polling recovery — the 26 Nov stall (~4 min with the
// backend still up; a restart swallowed the stuck update). All tests run
// against stubbed Bot API fetch calls and temp DBs: no Telegram token,
// no live backend, no real network.

// --- Stub Bot API -------------------------------------------------------
// Scripted behaviours, consumed in order (the last one repeats):
//   { kind: 'updates', updates } — a normal getUpdates round
//   { kind: 'slow', ms, updates } — same, but resolves after ms
//   { kind: 'error', message } — the fetch itself throws
//   { kind: 'hang' } — never resolves until the abort signal fires
// sendMessage (pairing replies) always answers ok.
function stubFetchFactory(script) {
  const calls = [] // { method, at }
  let i = 0
  const fetchImpl = async (url, init = {}) => {
    const method = url.split('/').pop()
    calls.push({ method, at: Date.now() })
    if (method === 'sendMessage') return { json: async () => ({ ok: true, result: {} }) }
    const behavior = script[Math.min(i++, script.length - 1)]
    if (behavior.kind === 'error') throw new Error(behavior.message || 'boom')
    if (behavior.kind === 'hang') {
      return new Promise((_, reject) => {
        const signal = init.signal
        const abort = () => reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }))
        if (!signal) return // no signal: hangs forever (never in tests)
        if (signal.aborted) return abort()
        signal.addEventListener('abort', abort, { once: true })
      })
    }
    if (behavior.kind === 'slow') {
      await new Promise(r => setTimeout(r, behavior.ms || 50))
    }
    return { json: async () => ({ ok: true, result: behavior.updates || [] }) }
  }
  return { fetch: fetchImpl, calls }
}

const upd = (id, text, chatId = -1001) => ({
  update_id: id,
  message: {
    message_id: id,
    date: Math.floor(Date.now() / 1000),
    text,
    chat: { id: chatId, type: 'group', title: 'Test Group' },
    from: { first_name: 'Tester' },
  },
})

function makeBot(store, script, opts = {}) {
  const stub = stubFetchFactory(script)
  const bot = new TelegramBot('test-token', store, {
    pollTimeoutMs: 150,
    backoffBaseMs: 10,
    backoffMaxMs: 40,
    fetchImpl: stub.fetch,
    ...opts,
  })
  return { bot, stub }
}

async function waitFor(fn, tries = 500) {
  for (let i = 0; i < tries; i++) {
    if (fn()) return true
    await new Promise(r => setTimeout(r, 10))
  }
  throw new Error('waitFor timed out')
}

// --- Store: the new tables ----------------------------------------------

test('Store: telegram_state round-trips, processed_updates records + prunes', () => {
  const store = new Store(':memory:')
  const tables = store.db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('telegram_state', 'processed_updates')",
  ).all().map(r => r.name).sort()
  assert.deepEqual(tables, ['processed_updates', 'telegram_state'])

  assert.equal(store.getPollState('last_poll_at'), null)
  store.setPollState('last_poll_at', '2026-11-29T00:00:00.000Z')
  assert.equal(store.getPollState('last_poll_at'), '2026-11-29T00:00:00.000Z')

  assert.equal(store.hasProcessedUpdate(7), false)
  store.recordProcessedUpdate(7)
  assert.equal(store.hasProcessedUpdate(7), true)
  store.recordProcessedUpdate(7) // INSERT OR IGNORE: no duplicate-key error
  assert.equal(store.hasProcessedUpdate(7), true)

  for (const id of [1, 2, 3, 4, 5]) store.recordProcessedUpdate(id)
  // Max id is 7, so prune(3) drops everything <= 4; 5 and 7 survive.
  store.pruneProcessedUpdates(3)
  assert.equal(store.hasProcessedUpdate(2), false)
  assert.equal(store.hasProcessedUpdate(4), false)
  assert.equal(store.hasProcessedUpdate(5), true)
  assert.equal(store.hasProcessedUpdate(7), true)
})

// --- Backoff math (pure, exact) ------------------------------------------

test('backoff starts at 3 s, doubles, caps at 60 s', () => {
  const bot = new TelegramBot('test-token', new Store(':memory:'))
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6, 7, 10].map(n => bot.backoffMsFor(n)),
    [3000, 6000, 12000, 24000, 48000, 60000, 60000, 60000],
  )
})

// --- Diagnostics before the first poll -----------------------------------

test('getPollStatus is idle with null times before the first poll', () => {
  const bot = new TelegramBot('test-token', new Store(':memory:'))
  assert.deepEqual(bot.getPollStatus(), {
    pollStatus: 'idle',
    lastPollAt: null,
    lastUpdateAt: null,
    pollErrors: 0,
    totalPolls: 0,
    totalUpdates: 0,
    lastError: null,
  })
})

// --- Single-flight ---------------------------------------------------------

test('single-flight: two concurrent pollOnce calls run exactly one poll', async () => {
  const store = new Store(':memory:')
  const { bot, stub } = makeBot(store, [
    { kind: 'slow', ms: 80, updates: [upd(301, 'meeting moved to 10 confirm today')] },
  ])
  const [a, b] = await Promise.all([bot.pollOnce(), bot.pollOnce()])
  assert.deepEqual([a, b].sort(), [1, null])
  assert.equal(stub.calls.filter(c => c.method === 'getUpdates').length, 1)
  assert.equal(store.countMessages(), 1)
})

// --- Timeout -> recovery ----------------------------------------------------

test('poll timeout aborts the hung fetch, next poll recovers and stores', async () => {
  const store = new Store(':memory:')
  const { bot } = makeBot(store, [
    { kind: 'hang' },
    { kind: 'updates', updates: [upd(201, 'meeting moved to 10 confirm today')] },
  ])
  await assert.rejects(bot.pollOnce(), (e) => {
    assert.equal(e.name, 'AbortError')
    return true
  })
  const mid = bot.getPollStatus()
  assert.equal(mid.pollStatus, 'error')
  assert.equal(mid.pollErrors, 1)
  assert.equal(mid.lastPollAt, null) // the hung poll never completed
  assert.equal(store.countMessages(), 0)

  assert.equal(await bot.pollOnce(), 1)
  assert.equal(store.countMessages(), 1)
  const after = bot.getPollStatus()
  assert.equal(after.pollStatus, 'ok')
  assert.equal(after.pollErrors, 0)
  assert.match(after.lastPollAt, /^\d{4}-\d{2}-\d{2}T/)
  assert.match(after.lastUpdateAt, /^\d{4}-\d{2}-\d{2}T/)
  assert.equal(after.totalPolls, 1) // only the successful poll counts
  assert.equal(after.totalUpdates, 1)
  // Durable state: the error streak cleared in the DB too.
  assert.equal(store.getPollState('poll_errors'), '0')
  assert.match(store.getPollState('last_poll_at'), /^\d{4}-\d{2}-\d{2}T/)
})

// --- Error -> backoff -> recovery via the loop ------------------------------

test('poll error backs off then the loop recovers and stores exactly once', async () => {
  const store = new Store(':memory:')
  const { bot, stub } = makeBot(store, [
    { kind: 'error', message: 'network down' },
    { kind: 'error', message: 'network down' },
    { kind: 'updates', updates: [upd(401, 'server down, cannot log in')] },
    { kind: 'updates', updates: [] },
  ], { backoffBaseMs: 50, backoffMaxMs: 200 })
  const p1 = bot.pollLoop()
  assert.strictEqual(p1, bot.pollLoop()) // second call: same loop, not a new one

  try {
    await waitFor(() => store.countMessages() === 1)
    const gets = stub.calls.filter(c => c.method === 'getUpdates')
    // The loop may already have started a 4th (empty) poll by the time
    // waitFor notices the stored message — only the first three matter.
    assert.ok(gets.length >= 3, `expected >= 3 polls, got ${gets.length}`)
    // Backoff really waited: ~50 ms after failure 1, ~100 ms after failure 2.
    assert.ok(gets[1].at - gets[0].at >= 40, `gap1 ${gets[1].at - gets[0].at}ms`)
    assert.ok(gets[2].at - gets[1].at >= 80, `gap2 ${gets[2].at - gets[1].at}ms`)
    assert.equal(bot.getPollStatus().pollErrors, 0)
    assert.equal(bot.getPollStatus().pollStatus, 'ok')
  } finally {
    bot.stop()
    await Promise.race([
      p1,
      new Promise((_, reject) => setTimeout(() => reject(new Error('loop did not stop')), 5000)),
    ])
  }
})

// --- Loop stop during a hung poll -------------------------------------------

test('stop() ends the loop even while a poll is hung', async () => {
  const store = new Store(':memory:')
  const { bot } = makeBot(store, [{ kind: 'hang' }], { pollTimeoutMs: 100 })
  const done = bot.pollLoop()
  await new Promise(r => setTimeout(r, 250))
  bot.stop()
  await Promise.race([
    done,
    new Promise((_, reject) => setTimeout(() => reject(new Error('loop did not stop')), 5000)),
  ])
  assert.ok(bot.getPollStatus().pollErrors >= 1)
})

// --- Restart: no lost, no duplicated updates ---------------------------------

test('restart: redelivered updates are skipped, new ones still land', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'iris-poll-'))
  const dbPath = join(dir, 'test.sqlite')
  try {
    const storeA = new Store(dbPath)
    const { bot: botA } = makeBot(storeA, [
      { kind: 'updates', updates: [upd(101, 'first message'), upd(102, 'second message')] },
    ])
    assert.equal(await botA.pollOnce(), 2)
    assert.equal(storeA.countMessages(), 2)
    const lastPollAtA = botA.getPollStatus().lastPollAt
    assert.match(lastPollAtA, /^\d{4}-\d{2}-\d{2}T/)
    storeA.db.close()

    // "Restart": a fresh Store + bot on the same DB file. The stub
    // redelivers 101 + 102 (offset never persisted) plus a new 103.
    const storeB = new Store(dbPath)
    const botB = new TelegramBot('test-token', storeB, {
      pollTimeoutMs: 150,
      fetchImpl: stubFetchFactory([
        { kind: 'updates', updates: [upd(101, 'first message'), upd(102, 'second message'), upd(103, 'third message')] },
      ]).fetch,
    })
    // Diagnostics survive the restart: last poll time is restored.
    assert.equal(botB.getPollStatus().lastPollAt, lastPollAtA)
    assert.equal(botB.getPollStatus().pollStatus, 'ok')

    assert.equal(await botB.pollOnce(), 3) // 3 delivered by Telegram…
    assert.equal(storeB.countMessages(), 3) // …but only 1 new stored
    const texts = storeB.db.prepare('SELECT text FROM messages ORDER BY id').all().map(r => r.text)
    assert.deepEqual(texts, ['first message', 'second message', 'third message'])
    const processed = storeB.db.prepare('SELECT COUNT(*) AS n FROM processed_updates').get().n
    assert.equal(processed, 3)
    storeB.db.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// --- /health diagnostics (server, no bot token) ------------------------------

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

test('/health carries poll diagnostics and keeps the old fields', async () => {
  const r = await fetch(`${BASE}/health`)
  assert.equal(r.status, 200)
  const h = await r.json()
  // Old fields, untouched.
  assert.equal(h.ok, true)
  assert.equal(h.telegramIngest, false)
  assert.equal(h.readOnly, false)
  assert.equal(h.authMode, 'session')
  assert.equal(h.messages, 47)
  // New Fase 3 fields: no bot on this server, so the poller is disabled.
  assert.equal(h.pollStatus, 'disabled')
  assert.equal(h.lastPollAt, null)
  assert.equal(h.lastUpdateAt, null)
  assert.equal(h.pollErrors, 0)
})
