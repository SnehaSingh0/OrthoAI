import assert from 'node:assert/strict'
import test from 'node:test'
import { authReducer, createInitialAuthState } from '../src/services/authState.js'

const user = {
  user_id: 'c0a80123-4567-489a-9abc-1234567890ab',
  name: 'Sneha',
  email: 'sneha@example.com',
}

test('restores authenticated state after checking the current session', () => {
  const state = authReducer(createInitialAuthState(), {
    type: 'session-restored',
    user,
  })

  assert.deepEqual(state, { status: 'authenticated', user })
})

test('clears private authenticated state on logout or session expiry', () => {
  const authenticatedState = { status: 'authenticated', user }

  assert.deepEqual(authReducer(authenticatedState, { type: 'signed-out' }), {
    status: 'guest',
    user: null,
  })
  assert.deepEqual(
    authReducer(authenticatedState, { type: 'session-expired' }),
    { status: 'guest', user: null },
  )
})

test('keeps guest state when the session check returns no user', () => {
  assert.deepEqual(
    authReducer(createInitialAuthState(), {
      type: 'session-restored',
      user: null,
    }),
    { status: 'guest', user: null },
  )
})
