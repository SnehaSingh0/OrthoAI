import assert from 'node:assert/strict'
import test from 'node:test'
import { createAuthApi } from '../src/services/authApi.js'

const user = {
  user_id: 'c0a80123-4567-489a-9abc-1234567890ab',
  name: 'Sneha',
  email: 'sneha@example.com',
  created_at: '2026-11-28T10:00:00.000Z',
}

function createFetch(responses) {
  const calls = []
  return {
    calls,
    fetchRequest: async (url, options) => {
      calls.push({ url, options })
      const nextResponse = responses.shift()
      return {
        ok: nextResponse.status >= 200 && nextResponse.status < 300,
        status: nextResponse.status,
        async json() {
          return nextResponse.body
        },
      }
    },
  }
}

function csrfResponse(token) {
  return { status: 200, body: { csrfToken: token } }
}

test('registers with CSRF and credentials, returning only safe user fields', async () => {
  const fakeFetch = createFetch([
    csrfResponse('register-token'),
    {
      status: 201,
      body: { user: { ...user, password_hash: 'must-not-escape' } },
    },
  ])
  const api = createAuthApi({
    baseUrl: 'http://localhost:5000',
    fetchRequest: fakeFetch.fetchRequest,
  })

  const registeredUser = await api.register({
    name: 'Sneha',
    email: 'sneha@example.com',
    password: 'ExamplePassword123!',
  })

  assert.deepEqual(registeredUser, user)
  assert.equal(fakeFetch.calls[0].url, 'http://localhost:5000/api/auth/csrf')
  assert.equal(fakeFetch.calls[1].url, 'http://localhost:5000/api/auth/register')
  assert.equal(fakeFetch.calls[1].options.credentials, 'include')
  assert.equal(
    fakeFetch.calls[1].options.headers['X-CSRF-Token'],
    'register-token',
  )
})

test('login sends CSRF and fetches a fresh token after session regeneration', async () => {
  const fakeFetch = createFetch([
    csrfResponse('before-login'),
    { status: 200, body: { user } },
    csrfResponse('after-login'),
  ])
  const api = createAuthApi({
    baseUrl: 'http://localhost:5000',
    fetchRequest: fakeFetch.fetchRequest,
  })

  const result = await api.login({
    email: 'sneha@example.com',
    password: 'ExamplePassword123!',
  })

  assert.deepEqual(result, { user, csrfTokenRefreshed: true })
  assert.equal(fakeFetch.calls[1].options.headers['X-CSRF-Token'], 'before-login')
  assert.equal(fakeFetch.calls[2].url, 'http://localhost:5000/api/auth/csrf')
  assert.equal(fakeFetch.calls[2].options.credentials, 'include')
})

test('invalid login returns the safe server message', async () => {
  const fakeFetch = createFetch([
    csrfResponse('token'),
    { status: 401, body: { error: 'Invalid email or password.' } },
  ])
  const api = createAuthApi({
    baseUrl: 'http://localhost:5000',
    fetchRequest: fakeFetch.fetchRequest,
  })

  await assert.rejects(
    api.login({ email: 'sneha@example.com', password: 'wrong-password' }),
    (error) => error.message === 'Invalid email or password.' && error.status === 401,
  )
  assert.equal(fakeFetch.calls.length, 2)
})

test('restores a logged-in session through /me and deduplicates concurrent checks', async () => {
  let releaseResponse
  const calls = []
  const fetchRequest = (url, options) => {
    calls.push({ url, options })
    return new Promise((resolve) => {
      releaseResponse = () =>
        resolve({
          ok: true,
          status: 200,
          async json() {
            return { user }
          },
        })
    })
  }
  const api = createAuthApi({
    baseUrl: 'http://localhost:5000',
    fetchRequest,
  })

  const firstCheck = api.getCurrentUser()
  const secondCheck = api.getCurrentUser()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'http://localhost:5000/api/auth/me')
  assert.equal(calls[0].options.credentials, 'include')
  releaseResponse()

  assert.deepEqual(await firstCheck, user)
  assert.deepEqual(await secondCheck, user)
})

test('returns null when /me has no authenticated session', async () => {
  const fakeFetch = createFetch([
    { status: 200, body: { user: null } },
  ])
  const api = createAuthApi({
    baseUrl: 'http://localhost:5000',
    fetchRequest: fakeFetch.fetchRequest,
  })

  assert.equal(await api.getCurrentUser(), null)
})

test('logout obtains a valid CSRF token and sends credentialed request', async () => {
  const fakeFetch = createFetch([
    csrfResponse('logout-token'),
    { status: 200, body: { message: 'Logged out successfully.' } },
  ])
  const api = createAuthApi({
    baseUrl: 'http://localhost:5000',
    fetchRequest: fakeFetch.fetchRequest,
  })

  await api.logout()

  assert.equal(fakeFetch.calls[1].url, 'http://localhost:5000/api/auth/logout')
  assert.equal(fakeFetch.calls[1].options.credentials, 'include')
  assert.equal(fakeFetch.calls[1].options.headers['X-CSRF-Token'], 'logout-token')
})

test('guest history claim uses a fresh CSRF token and includes credentials', async () => {
  const guestSessionId = 'd0a80123-4567-489a-9abc-1234567890ab'
  const fakeFetch = createFetch([
    csrfResponse('fresh-token'),
    { status: 200, body: { transferredCount: 2 } },
  ])
  const api = createAuthApi({
    baseUrl: 'http://localhost:5000',
    fetchRequest: fakeFetch.fetchRequest,
  })

  assert.equal(await api.claimGuestConversations(guestSessionId), 2)
  assert.deepEqual(JSON.parse(fakeFetch.calls[1].options.body), {
    guestSessionId,
  })
  assert.equal(fakeFetch.calls[1].options.headers['X-CSRF-Token'], 'fresh-token')
  assert.equal(fakeFetch.calls[1].options.credentials, 'include')
})

test('rejects protected requests when the CSRF token is unavailable or invalid', async (t) => {
  await t.test('missing token response', async () => {
    const fakeFetch = createFetch([
      { status: 200, body: {} },
    ])
    const api = createAuthApi({
      baseUrl: 'http://localhost:5000',
      fetchRequest: fakeFetch.fetchRequest,
    })

    await assert.rejects(api.logout(), /secure request/)
    assert.equal(fakeFetch.calls.length, 1)
  })

  await t.test('server rejects token', async () => {
    const fakeFetch = createFetch([
      csrfResponse('bad-token'),
      { status: 403, body: { error: 'CSRF token is missing or invalid.' } },
    ])
    const api = createAuthApi({
      baseUrl: 'http://localhost:5000',
      fetchRequest: fakeFetch.fetchRequest,
    })

    await assert.rejects(api.logout(), (error) => error.status === 403)
  })
})
