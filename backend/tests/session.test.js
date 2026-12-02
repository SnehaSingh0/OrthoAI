import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createPostgresSessionStore,
  createSessionMiddleware,
  getSessionOptions,
  SESSION_MAX_AGE_MS,
  SESSION_TABLE_NAME,
} from '../src/config/session.js'

test('session configuration requires a non-empty secret', () => {
  assert.throws(
    () => getSessionOptions({ secret: '' }),
    /SESSION_SECRET must be set/,
  )
})

test('local sessions use HTTP-only, same-site cookies', () => {
  const options = getSessionOptions({
    secret: 'test-only-session-secret',
    isProduction: false,
  })

  assert.equal(options.resave, false)
  assert.equal(options.saveUninitialized, false)
  assert.equal(options.cookie.httpOnly, true)
  assert.equal(options.cookie.sameSite, 'lax')
  assert.equal(options.cookie.secure, false)
  assert.equal(options.cookie.maxAge, SESSION_MAX_AGE_MS)
})

test('production sessions use secure cross-site cookies', () => {
  const options = getSessionOptions({
    secret: 'test-only-session-secret',
    isProduction: true,
  })

  assert.equal(options.cookie.sameSite, 'none')
  assert.equal(options.cookie.secure, true)
})

test('PostgreSQL session store is configured without connecting at startup', () => {
  const calls = []
  const fakePool = {
    query: (...args) => calls.push(args),
    connect: (...args) => calls.push(args),
  }

  const store = createPostgresSessionStore(fakePool)
  const middleware = createSessionMiddleware({
    secret: 'test-only-session-secret',
    isProduction: false,
    sessionPool: fakePool,
  })

  assert.equal(SESSION_TABLE_NAME, 'orthoai_sessions')
  assert.equal(store.constructor.name, 'PGStore')
  assert.equal(typeof middleware, 'function')
  assert.deepEqual(calls, [])
})

test('application allows credentialed CORS and does not save empty sessions', async () => {
  const previousSecret = process.env.SESSION_SECRET
  process.env.SESSION_SECRET = 'test-only-session-secret'
  let app
  try {
    const importedApp = await import('../src/app.js')
    app = importedApp.default
  } finally {
    if (previousSecret === undefined) {
      delete process.env.SESSION_SECRET
    } else {
      process.env.SESSION_SECRET = previousSecret
    }
  }

  const server = app.listen(0, '127.0.0.1')
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.once('listening', resolve)
  })

  try {
    const address = server.address()
    const response = await fetch(`http://127.0.0.1:${address.port}/api/health`, {
      headers: { Origin: 'http://localhost:5173' },
    })

    assert.equal(response.status, 200)
    assert.equal(
      response.headers.get('access-control-allow-origin'),
      'http://localhost:5173',
    )
    assert.equal(response.headers.get('access-control-allow-credentials'), 'true')
    assert.equal(response.headers.get('set-cookie'), null)
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
    })
  }
})
