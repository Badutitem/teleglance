// Per-device session auth (v1.5 Fase 2). The old shared pairing token
// baked into main.ts is gone: pairing mints ONE session token, delivered
// exactly once via /pairing-status polling, and the app stores it in
// localStorage. Every backend fetch sends it as `Authorization: Bearer`.
// Pure helpers only, so node:test can cover them without the Even SDK.

export const SESSION_KEY = 'iris.sessionToken'

type StorageLike = {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export function loadSessionToken(storage: StorageLike | null | undefined): string | null {
  if (!storage) return null
  try {
    const token = storage.getItem(SESSION_KEY)
    return token ? token : null
  } catch {
    return null
  }
}

export function saveSessionToken(storage: StorageLike | null | undefined, token: string): void {
  if (!storage || !token) return
  try {
    storage.setItem(SESSION_KEY, token)
  } catch {
    // Storage unavailable (odd WebView): pairing still works for this
    // launch, the token just does not survive a restart.
  }
}

export function clearSessionToken(storage: StorageLike | null | undefined): void {
  if (!storage) return
  try {
    storage.removeItem(SESSION_KEY)
  } catch {
    // Nothing to do — the token is already effectively gone.
  }
}

export function authHeaders(token: string | null): Record<string, string> {
  return token ? { authorization: `Bearer ${token}` } : {}
}

// Shape of GET /pairing-status. Returns null for anything that is not a
// recognisable status payload (defence against a confused backend).
export function parsePairingStatus(data: unknown): {
  status: 'pending' | 'linked' | 'expired'
  sessionToken?: string
} | null {
  if (!data || typeof data !== 'object') return null
  const status = (data as { status?: unknown }).status
  if (status !== 'pending' && status !== 'linked' && status !== 'expired') return null
  const out: { status: 'pending' | 'linked' | 'expired'; sessionToken?: string } = { status }
  const token = (data as { sessionToken?: unknown }).sessionToken
  if (typeof token === 'string' && token) out.sessionToken = token
  return out
}
