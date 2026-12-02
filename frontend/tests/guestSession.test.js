import assert from 'node:assert/strict'
import test from 'node:test'
import {
  getOrCreateGuestSessionId,
  GUEST_SESSION_STORAGE_KEY,
} from '../src/services/guestSession.js'

function createStorage() {
  const values = new Map()
  return {
    getItem(key) {
      return values.get(key) ?? null
    },
    setItem(key, value) {
      values.set(key, value)
    },
  }
}

test('creates and stores a guest session UUID, then reuses it', () => {
  const storage = createStorage()
  const expectedGuestSessionId = 'c0a80123-4567-489a-9abc-1234567890ab'
  let uuidCalls = 0
  const cryptoApi = {
    randomUUID() {
      uuidCalls += 1
      return expectedGuestSessionId
    },
  }

  const firstGuestSessionId = getOrCreateGuestSessionId(storage, cryptoApi)
  const afterRefreshGuestSessionId = getOrCreateGuestSessionId(
    storage,
    cryptoApi,
  )

  assert.equal(firstGuestSessionId, expectedGuestSessionId)
  assert.equal(afterRefreshGuestSessionId, firstGuestSessionId)
  assert.equal(uuidCalls, 1)
  assert.equal(storage.getItem(GUEST_SESSION_STORAGE_KEY), firstGuestSessionId)
})

test('uses an existing stored guest session without generating another UUID', () => {
  const storage = createStorage()
  storage.setItem(GUEST_SESSION_STORAGE_KEY, 'existing-guest-session')

  const guestSessionId = getOrCreateGuestSessionId(storage, {
    randomUUID() {
      assert.fail('randomUUID should not be called for an existing session')
    },
  })

  assert.equal(guestSessionId, 'existing-guest-session')
})
