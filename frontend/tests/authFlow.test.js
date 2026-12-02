import assert from 'node:assert/strict'
import test from 'node:test'
import {
  AccountCreatedSignInError,
  GUEST_TRANSFER_ERROR,
  loginAndClaimGuestHistory,
  registerAndClaimGuestHistory,
} from '../src/services/authFlow.js'

const user = {
  user_id: 'c0a80123-4567-489a-9abc-1234567890ab',
  name: 'Sneha',
  email: 'sneha@example.com',
}
const guestSessionId = 'd0a80123-4567-489a-9abc-1234567890ab'

test('login transfers guest history after authentication', async () => {
  const calls = []
  const api = {
    async login(credentials) {
      calls.push(['login', credentials])
      return { user, csrfTokenRefreshed: true }
    },
    async claimGuestConversations(id) {
      calls.push(['claim', id])
      return 3
    },
  }

  const result = await loginAndClaimGuestHistory({
    api,
    email: user.email,
    password: 'ExamplePassword123!',
    guestSessionId,
  })

  assert.deepEqual(calls, [
    ['login', { email: user.email, password: 'ExamplePassword123!' }],
    ['claim', guestSessionId],
  ])
  assert.deepEqual(result, {
    user,
    transferredCount: 3,
    transferError: '',
  })
})

test('registration signs in before claiming guest history', async () => {
  const calls = []
  const api = {
    async register(values) {
      calls.push(['register', values])
      return user
    },
    async login(credentials) {
      calls.push(['login', credentials])
      return { user, csrfTokenRefreshed: true }
    },
    async claimGuestConversations(id) {
      calls.push(['claim', id])
      return 1
    },
  }

  const result = await registerAndClaimGuestHistory({
    api,
    name: user.name,
    email: user.email,
    password: 'ExamplePassword123!',
    guestSessionId,
  })

  assert.deepEqual(calls.map(([operation]) => operation), [
    'register',
    'login',
    'claim',
  ])
  assert.equal(calls[2][1], guestSessionId)
  assert.equal(result.transferredCount, 1)
})

test('a failed transfer is reported while successful login is retained', async () => {
  const api = {
    async login() {
      return { user, csrfTokenRefreshed: true }
    },
    async claimGuestConversations() {
      throw new Error('network detail')
    },
  }

  const result = await loginAndClaimGuestHistory({
    api,
    email: user.email,
    password: 'ExamplePassword123!',
    guestSessionId,
  })

  assert.equal(result.user, user)
  assert.equal(result.transferError, GUEST_TRANSFER_ERROR)
  assert.equal(result.transferError.includes('network detail'), false)
})

test('account creation is reported if automatic sign-in fails', async () => {
  const api = {
    async register() {
      return user
    },
    async login() {
      throw new Error('request detail')
    },
  }

  await assert.rejects(
    registerAndClaimGuestHistory({
      api,
      name: user.name,
      email: user.email,
      password: 'ExamplePassword123!',
      guestSessionId,
    }),
    AccountCreatedSignInError,
  )
})
