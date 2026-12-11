import assert from 'node:assert/strict'
import express from 'express'
import session from 'express-session'
import test from 'node:test'
import { createChatRouter } from '../src/routes/chatRoutes.js'
import { createAuthRouter } from '../src/routes/authRoutes.js'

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

function createApplication({ onChatRequest, onUpload } = {}) {
  let chatRequests = 0
  const app = express()
  app.use(express.json())
  app.use(
    session({
      secret: 'test-only-chat-csrf-session-secret',
      resave: false,
      saveUninitialized: false,
      cookie: { httpOnly: true, sameSite: 'lax' },
    }),
  )
  app.use('/api/auth', createAuthRouter())
  app.use(
    '/api',
    createChatRouter({
      identifyUser(request, _response, next) {
        request.authenticatedUser =
          request.get('x-test-authenticated') === 'true'
            ? { user_id: 'a0a80123-4567-489a-9abc-1234567890ab' }
            : null
        next()
      },
      upload(request, response, next) {
        onUpload?.(request, response)
        next()
      },
      controller(request, response) {
        chatRequests += 1
        if (onChatRequest) {
          return onChatRequest(request, response)
        }
        return response.status(200).json({ accepted: true })
      },
    }),
  )
  return { app, getChatRequests: () => chatRequests }
}

async function getCsrfSession(baseUrl) {
  const response = await fetch(`${baseUrl}/api/auth/csrf`)
  const body = await response.json()
  return {
    token: body.csrfToken,
    cookie: response.headers.get('set-cookie')?.split(';', 1)[0],
  }
}

test('allows guest chat without a CSRF token', async () => {
  const { app, getChatRequests } = createApplication()

  await withServer(app, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'My knee hurts.' }),
    })

    assert.equal(response.status, 200)
    assert.equal(getChatRequests(), 1)
  })
})

test('allows authenticated streaming chat with the session CSRF token', async () => {
  const streamBody =
    'event: token\ndata: {"text":"A brief reply."}\n\n'
  const { app, getChatRequests } = createApplication({
    onChatRequest(_request, response) {
      return response
        .status(200)
        .set('Content-Type', 'text/event-stream')
        .send(streamBody)
    },
  })

  await withServer(app, async (baseUrl) => {
    const { token, cookie } = await getCsrfSession(baseUrl)
    const response = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: {
        Accept: 'text/event-stream',
        Cookie: cookie,
        'Content-Type': 'application/json',
        'X-CSRF-Token': token,
        'X-Test-Authenticated': 'true',
      },
      body: JSON.stringify({ message: 'My knee hurts.' }),
    })

    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type'), /text\/event-stream/)
    assert.equal(await response.text(), streamBody)
    assert.equal(getChatRequests(), 1)
  })
})

test('allows authenticated multipart chat with a valid token before upload handling', async () => {
  let uploadRequests = 0
  const { app, getChatRequests } = createApplication({
    onUpload(request) {
      uploadRequests += 1
      assert.match(request.headers['content-type'], /^multipart\/form-data; boundary=/)
    },
  })

  await withServer(app, async (baseUrl) => {
    const { token, cookie } = await getCsrfSession(baseUrl)
    const body = new FormData()
    body.append('message', 'Could you review this report?')
    body.append('attachments', new Blob(['A knee report.']), 'visit.txt')

    const response = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      headers: {
        Accept: 'text/event-stream',
        Cookie: cookie,
        'X-CSRF-Token': token,
        'X-Test-Authenticated': 'true',
      },
      body,
    })

    assert.equal(response.status, 200)
    assert.equal(uploadRequests, 1)
    assert.equal(getChatRequests(), 1)
  })
})

test('requires a valid CSRF token for authenticated chat requests', async (t) => {
  const { app, getChatRequests } = createApplication()

  await withServer(app, async (baseUrl) => {
    const { token, cookie } = await getCsrfSession(baseUrl)
    const request = {
      method: 'POST',
      headers: {
        Cookie: cookie,
        'Content-Type': 'application/json',
        'X-Test-Authenticated': 'true',
      },
      body: JSON.stringify({ message: 'My knee hurts.' }),
    }

    await t.test('rejects a missing token before chat handling', async () => {
      const response = await fetch(`${baseUrl}/api/chat`, request)

      assert.equal(response.status, 403)
      assert.deepEqual(await response.json(), {
        error: 'CSRF token is missing or invalid.',
      })
      assert.equal(getChatRequests(), 0)
    })

    await t.test('rejects an invalid token before chat handling', async () => {
      const response = await fetch(`${baseUrl}/api/chat`, {
        ...request,
        headers: {
          ...request.headers,
          'X-CSRF-Token': `${token}-invalid`,
        },
      })

      assert.equal(response.status, 403)
      assert.equal(getChatRequests(), 0)
    })

    await t.test('accepts a matching session token', async () => {
      const response = await fetch(`${baseUrl}/api/chat`, {
        ...request,
        headers: {
          ...request.headers,
          'X-CSRF-Token': token,
        },
      })

      assert.equal(response.status, 200)
      assert.equal(getChatRequests(), 1)
    })
  })
})
