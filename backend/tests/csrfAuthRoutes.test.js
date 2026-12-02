import assert from 'node:assert/strict'
import express from 'express'
import session from 'express-session'
import test from 'node:test'
import { createAuthController } from '../src/controllers/authController.js'
import { createAuthRouter } from '../src/routes/authRoutes.js'

const registeredUser = {
  user_id: 'a0a80123-4567-489a-9abc-1234567890ab',
  name: 'Sneha',
  email: 'sneha@example.com',
  created_at: new Date('2026-11-28T10:00:00Z'),
}

function createTestApplication() {
  const calls = []
  const controller = createAuthController({
    service: {
      async register(body) {
        calls.push({ action: 'register', body })
        return registeredUser
      },
      async login(body) {
        calls.push({ action: 'login', body })
        return registeredUser
      },
      async getUserById(userId) {
        calls.push({ action: 'getUserById', userId })
        return registeredUser
      },
    },
  })
  const app = express()

  app.use(express.json())
  app.use(
    session({
      secret: 'test-only-csrf-session-secret',
      resave: false,
      saveUninitialized: false,
      cookie: { httpOnly: true, sameSite: 'lax' },
    }),
  )
  app.use('/api/auth', createAuthRouter({ controller }))

  return { app, calls }
}

async function withServer(app, operation) {
  const server = app.listen(0, '127.0.0.1')
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.once('listening', resolve)
  })

  try {
    const { port } = server.address()
    await operation(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
    })
  }
}

async function fetchCsrfToken(baseUrl) {
  const response = await fetch(`${baseUrl}/api/auth/csrf`)
  const body = await response.json()
  const setCookie = response.headers.get('set-cookie')

  return {
    response,
    token: body.csrfToken,
    cookie: setCookie?.split(';', 1)[0],
    setCookie,
  }
}

test('session-check route returns a null user when unauthenticated', async () => {
  const { app, calls } = createTestApplication()

  await withServer(app, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/auth/me`)

    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { user: null })
    assert.deepEqual(calls, [])
  })
})

test('CSRF endpoint issues a token without exposing the HTTP-only session ID', async () => {
  const { app } = createTestApplication()

  await withServer(app, async (baseUrl) => {
    const { response, token, setCookie } = await fetchCsrfToken(baseUrl)

    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(typeof token, 'string')
    assert.ok(token.length > 0)
    assert.match(setCookie, /HttpOnly/i)
    assert.doesNotMatch(JSON.stringify({ csrfToken: token }), /orthoai\.sid/i)
  })
})

test('rejects missing and invalid CSRF tokens on registration, login, and logout', async (t) => {
  const { app, calls } = createTestApplication()

  await withServer(app, async (baseUrl) => {
    const { cookie, token } = await fetchCsrfToken(baseUrl)
    const protectedRoutes = [
      ['/register', { name: 'Sneha', email: 'sneha@example.com', password: 'ExamplePassword123!' }],
      ['/login', { email: 'sneha@example.com', password: 'ExamplePassword123!' }],
      ['/logout', {}],
    ]

    for (const [route, body] of protectedRoutes) {
      await t.test(`${route} rejects a missing token`, async () => {
        const response = await fetch(`${baseUrl}/api/auth${route}`, {
          method: 'POST',
          headers: {
            Cookie: cookie,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
        })

        assert.equal(response.status, 403)
        assert.deepEqual(await response.json(), {
          error: 'CSRF token is missing or invalid.',
        })
      })

      await t.test(`${route} rejects an invalid token`, async () => {
        const response = await fetch(`${baseUrl}/api/auth${route}`, {
          method: 'POST',
          headers: {
            Cookie: cookie,
            'Content-Type': 'application/json',
            'X-CSRF-Token': `${token}-invalid`,
          },
          body: JSON.stringify(body),
        })

        assert.equal(response.status, 403)
      })
    }

    assert.equal(calls.length, 0)
  })
})

test('registration succeeds when its session CSRF token is sent in the header', async () => {
  const { app, calls } = createTestApplication()

  await withServer(app, async (baseUrl) => {
    const { cookie, token } = await fetchCsrfToken(baseUrl)
    const body = {
      name: 'Sneha',
      email: 'sneha@example.com',
      password: 'ExamplePassword123!',
    }
    const response = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        Cookie: cookie,
        'Content-Type': 'application/json',
        'X-CSRF-Token': token,
      },
      body: JSON.stringify(body),
    })

    assert.equal(response.status, 201)
    assert.deepEqual(await response.json(), {
      user: {
        ...registeredUser,
        created_at: registeredUser.created_at.toISOString(),
      },
    })
    assert.deepEqual(calls, [{ action: 'register', body }])
  })
})
