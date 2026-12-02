import assert from 'node:assert/strict'
import test from 'node:test'
import { createAuthenticationMiddleware } from '../src/middleware/authentication.js'

const userId = 'e0a80123-4567-489a-9abc-1234567890ab'
const user = {
  user_id: userId,
  name: 'Sneha',
  email: 'sneha@example.com',
  created_at: new Date('2026-11-28T10:00:00Z'),
}

function createResponse() {
  return {
    statusCode: undefined,
    body: undefined,
    status(statusCode) {
      this.statusCode = statusCode
      return this
    },
    json(body) {
      this.body = body
      return this
    },
  }
}

test('identifies an authenticated user from the session and verifies the user exists', async () => {
  let lookedUpUserId
  let nextCalled = false
  const middleware = createAuthenticationMiddleware({
    service: {
      async getUserById(id) {
        lookedUpUserId = id
        return user
      },
    },
  })
  const request = { session: { userId } }
  const response = createResponse()

  await middleware.identifySessionUser(request, response, () => {
    nextCalled = true
  })

  assert.equal(lookedUpUserId, userId)
  assert.equal(request.authenticatedUser, user)
  assert.equal(nextCalled, true)
})

test('allows an unauthenticated request through optional identification as a guest', async () => {
  let nextCalled = false
  const middleware = createAuthenticationMiddleware({
    service: {
      async getUserById() {
        assert.fail('User lookup should not run without a session userId.')
      },
    },
  })
  const request = { session: {} }
  const response = createResponse()

  await middleware.identifySessionUser(request, response, () => {
    nextCalled = true
  })

  assert.equal(request.authenticatedUser, null)
  assert.equal(nextCalled, true)
})

test('rejects protected requests without a session userId', async () => {
  let nextCalled = false
  const middleware = createAuthenticationMiddleware()
  const response = createResponse()

  await middleware.requireAuthenticatedUser(
    { session: {} },
    response,
    () => {
      nextCalled = true
    },
  )

  assert.equal(response.statusCode, 401)
  assert.equal(nextCalled, false)
})

test('rejects a stale session whose user no longer exists', async () => {
  const middleware = createAuthenticationMiddleware({
    service: { async getUserById() { return null } },
  })
  const response = createResponse()

  await middleware.requireAuthenticatedUser(
    { session: { userId } },
    response,
    () => assert.fail('A deleted user must not pass authentication.'),
  )

  assert.equal(response.statusCode, 401)
  assert.deepEqual(response.body, { error: 'Authentication required.' })
})
