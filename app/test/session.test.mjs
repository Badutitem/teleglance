import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  SESSION_KEY,
  loadSessionToken,
  saveSessionToken,
  clearSessionToken,
  authHeaders,
  parsePairingStatus,
} from '../src/session.ts'

// v1.5 Fase 2: per-device session auth helpers (pure — no Even SDK).
// The real localStorage is only touched through these helpers in main.ts.

function fakeStorage() {
  const store = new Map()
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, v) },
    removeItem: (k) => { store.delete(k) },
  }
}

test('session token round-trips through storage', () => {
  const storage = fakeStorage()
  assert.equal(loadSessionToken(storage), null)
  saveSessionToken(storage, 'a'.repeat(64))
  assert.equal(loadSessionToken(storage), 'a'.repeat(64))
  assert.equal(storage.getItem(SESSION_KEY), 'a'.repeat(64))
  clearSessionToken(storage)
  assert.equal(loadSessionToken(storage), null)
})

test('session helpers tolerate missing or throwing storage', () => {
  assert.equal(loadSessionToken(null), null)
  assert.equal(loadSessionToken(undefined), null)
  const throwing = {
    getItem: () => { throw new Error('no storage') },
    setItem: () => { throw new Error('no storage') },
    removeItem: () => { throw new Error('no storage') },
  }
  assert.equal(loadSessionToken(throwing), null)
  saveSessionToken(throwing, 'x') // must not throw
  clearSessionToken(throwing) // must not throw
  saveSessionToken(null, 'x') // must not throw
  saveSessionToken(fakeStorage(), '') // empty token: never stored
  assert.equal(loadSessionToken(fakeStorage()), null)
})

test('authHeaders sends Bearer only when a token exists', () => {
  assert.deepEqual(authHeaders('abc123'), { authorization: 'Bearer abc123' })
  assert.deepEqual(authHeaders(null), {})
  assert.deepEqual(authHeaders(''), {})
})

test('parsePairingStatus accepts pending/linked/expired, rejects junk', () => {
  assert.deepEqual(parsePairingStatus({ status: 'pending' }), { status: 'pending' })
  assert.deepEqual(
    parsePairingStatus({ status: 'linked', sessionToken: 'f'.repeat(64) }),
    { status: 'linked', sessionToken: 'f'.repeat(64) },
  )
  assert.deepEqual(parsePairingStatus({ status: 'linked' }), { status: 'linked' })
  assert.deepEqual(parsePairingStatus({ status: 'expired' }), { status: 'expired' })
  assert.equal(parsePairingStatus({ status: 'weird' }), null)
  assert.equal(parsePairingStatus({}), null)
  assert.equal(parsePairingStatus(null), null)
  assert.equal(parsePairingStatus('linked'), null)
  // A non-string token is dropped, not passed through.
  assert.deepEqual(parsePairingStatus({ status: 'linked', sessionToken: 42 }), { status: 'linked' })
})
