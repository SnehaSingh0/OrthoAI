import assert from 'node:assert/strict'
import test from 'node:test'
import { createAuthController } from '../src/controllers/authController.js'
import {
  getSessionCookieOptions,
  SESSION_COOKIE_NAME,
} from '../src/config/session.js'
import { InvalidCredentialsError } from '../src/services/authService.js'

const user = {
  user_id: 'a0a80123-4567-489a-9abc-1234567890ab',
  name: 'Sneha',
  email: 'sneha@example.com',
  created_at: new Date('2026-11-28T10:00:00Z'),
}

function createResponse() {
  return {
    statusCode: undefined,
    body: undefined,
    clearedCookie: undefined,
    status(statusCode) {
      this.statusCode = statusCode
      return this
    },
    json(body) {
      this.body = body
      return this
    },
    clearCookie(name, options) {
      this.clearedCookie = { name, options }
      return this
    },
  }
}

test('regenerates the session and stores the authenticated user ID on login', async () => {
  const events = []
  const request = {
    body: { email: 'sneha@example.com', password: 'ExamplePassword123!' },
  }
  request.session = {
    regenerate(callback) {
      events.push('regenerate')
      request.session = {
        save(saveCallback) {
          events.push('save')
          saveCallback(null)
        },
      }
      callback(null)
    },
  }
  const controller = createAuthController({
    service: {
      async login() {
        events.push('authenticate')
        return user
      },
    },
  })
  const response = createResponse()

  await controller.loginUser(request, response)

  assert.deepEqual(events, ['authenticate', 'regenerate', 'save'])
  assert.equal(request.session.userId, user.user_id)
  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.body, { user })
  assert.doesNotMatch(JSON.stringify(response.body), /session|password_hash/i)
})

test('returns the session user details for an authenticated request', async () => {
  let lookedUpUserId
  const controller = createAuthController({
    service: {
      async getUserById(userId) {
        lookedUpUserId = userId
        return user
      },
    },
  })
  const response = createResponse()

  await controller.getCurrentUser(
    { session: { userId: user.user_id } },
    response,
  )

  assert.equal(lookedUpUserId, user.user_id)
  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.body, { user })
  assert.doesNotMatch(JSON.stringify(response.body), /password_hash/i)
})

test('returns a null user when the request has no authenticated session', async () => {
  const controller = createAuthController({
    service: {
      async getUserById() {
        assert.fail('User lookup should not run without a session userId.')
      },
    },
  })
  const response = createResponse()

  await controller.getCurrentUser({ session: {} }, response)

  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.body, { user: null })
})

test('returns a null user when the session user no longer exists', async () => {
  const controller = createAuthController({
    service: { async getUserById() { return null } },
  })
  const response = createResponse()

  await controller.getCurrentUser(
    { session: { userId: user.user_id } },
    response,
  )

  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.body, { user: null })
})

test('returns the same generic response for invalid login credentials', async () => {
  const controller = createAuthController({
    service: {
      async login() {
        throw new InvalidCredentialsError()
      },
    },
  })
  const response = createResponse()

  await controller.loginUser({ body: {} }, response)

  assert.equal(response.statusCode, 401)
  assert.deepEqual(response.body, {
    error: 'Invalid email or password.',
  })
})

test('destroys the session and clears its cookie on logout', async () => {
  let destroyed = false
  const controller = createAuthController()
  const response = createResponse()

  await controller.logoutUser(
    {
      session: {
        destroy(callback) {
          destroyed = true
          callback(null)
        },
      },
    },
    response,
  )

  assert.equal(destroyed, true)
  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.body, { message: 'Logged out successfully.' })
  assert.deepEqual(response.clearedCookie, {
    name: SESSION_COOKIE_NAME,
    options: getSessionCookieOptions(),
  })
})

test('treats a missing session as an already-completed logout', async () => {
  const controller = createAuthController()
  const response = createResponse()

  await controller.logoutUser({}, response)

  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.body, { message: 'Logged out successfully.' })
  assert.deepEqual(response.clearedCookie, {
    name: SESSION_COOKIE_NAME,
    options: getSessionCookieOptions(),
  })
})
