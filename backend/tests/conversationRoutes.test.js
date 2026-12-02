import assert from 'node:assert/strict'
import express from 'express'
import session from 'express-session'
import test from 'node:test'
import { createAuthController } from '../src/controllers/authController.js'
import { createConversationController } from '../src/controllers/conversationController.js'
import { createAuthRouter } from '../src/routes/authRoutes.js'
import { createConversationRouter } from '../src/routes/conversationRoutes.js'

const guestSessionId = 'c0a80123-4567-489a-9abc-1234567890ab'
const userId = 'e0a80123-4567-489a-9abc-1234567890ab'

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

function createTestApplication() {
  const transferCalls = []
  const conversationController = createConversationController({
    repository: {
      async claimGuestConversations(input) {
        transferCalls.push(input)
        return 2
      },
    },
  })
  const authController = createAuthController({ service: {} })
  const app = express()

  app.use(express.json())
  app.use(
    session({
      secret: 'test-only-conversation-session-secret',
      resave: false,
      saveUninitialized: false,
      cookie: { httpOnly: true, sameSite: 'lax' },
    }),
  )
  app.use('/api/auth', createAuthRouter({ controller: authController }))
  app.use(
    '/api',
    createConversationRouter({
      controller: conversationController,
      identifyUser: (request, response, next) => next(),
      requireAuth: (request, response, next) => {
        request.authenticatedUser = { user_id: userId }
        return next()
      },
    }),
  )

  return { app, transferCalls }
}

test('guest claim route requires a CSRF token before transferring conversations', async () => {
  const { app, transferCalls } = createTestApplication()

  await withServer(app, async (baseUrl) => {
    const missingTokenResponse = await fetch(
      `${baseUrl}/api/conversations/claim`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ guestSessionId }),
      },
    )

    assert.equal(missingTokenResponse.status, 403)
    assert.deepEqual(await missingTokenResponse.json(), {
      error: 'CSRF token is missing or invalid.',
    })
    assert.equal(transferCalls.length, 0)

    const csrfResponse = await fetch(`${baseUrl}/api/auth/csrf`)
    const { csrfToken } = await csrfResponse.json()
    const cookie = csrfResponse.headers.get('set-cookie')?.split(';', 1)[0]
    const claimResponse = await fetch(
      `${baseUrl}/api/conversations/claim`,
      {
        method: 'POST',
        headers: {
          Cookie: cookie,
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify({ guestSessionId }),
      },
    )

    assert.equal(claimResponse.status, 200)
    assert.deepEqual(await claimResponse.json(), { transferredCount: 2 })
    assert.deepEqual(transferCalls, [{ guestSessionId, userId }])
  })
})
