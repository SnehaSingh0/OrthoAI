import assert from 'node:assert/strict'
import { createServer, request as createRequest } from 'node:http'
import test from 'node:test'
import { createOllamaTunnelProxy } from '../scripts/ollamaTunnelProxy.js'

const secret = Buffer.alloc(32, 0x5a).toString('hex')

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject)
      resolve(server.address().port)
    })
  })
}

async function close(server) {
  server.closeAllConnections?.()
  await new Promise((resolve) => server.close(resolve))
}

async function createFixture({
  proxyOptions = {},
  upstreamHandler = (_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end('{"ok":true}')
  },
} = {}) {
  const upstream = createServer(upstreamHandler)
  const upstreamPort = await listen(upstream)
  const proxy = createOllamaTunnelProxy({
    secret,
    port: 0,
    upstreamPort,
    ...proxyOptions,
  })
  const proxyPort = await listen(proxy)
  return {
    proxyPort,
    upstream,
    proxy,
    async close() {
      await close(proxy)
      await close(upstream)
    },
  }
}

function sendRequest(port, {
  method = 'GET',
  path = '/api/tags',
  authorization,
  headers = {},
  body,
} = {}) {
  return new Promise((resolve, reject) => {
    const request = createRequest(
      {
        hostname: '127.0.0.1',
        port,
        method,
        path,
        agent: false,
        headers: {
          ...(authorization ? { authorization } : {}),
          ...headers,
        },
      },
      (response) => {
        const chunks = []
        response.on('data', (chunk) => chunks.push(chunk))
        response.on('end', () => {
          resolve({
            statusCode: response.statusCode,
            headers: response.headers,
            body: Buffer.concat(chunks).toString(),
          })
        })
      },
    )
    request.on('error', reject)
    if (body !== undefined) {
      request.write(body)
    }
    request.end()
  })
}

test('requires a valid shared secret before forwarding any request', async () => {
  let upstreamRequests = 0
  const fixture = await createFixture({
    upstreamHandler(_request, response) {
      upstreamRequests += 1
      response.writeHead(200)
      response.end('ok')
    },
  })

  try {
    const missing = await sendRequest(fixture.proxyPort)
    const incorrect = await sendRequest(fixture.proxyPort, {
      authorization: `Bearer ${'b'.repeat(64)}`,
    })
    const valid = await sendRequest(fixture.proxyPort, {
      authorization: `Bearer ${secret}`,
    })

    assert.equal(missing.statusCode, 401)
    assert.equal(incorrect.statusCode, 401)
    assert.equal(valid.statusCode, 200)
    assert.equal(upstreamRequests, 1)
  } finally {
    await fixture.close()
  }
})

test('rejects unapproved paths, query strings, and methods without forwarding', async () => {
  let upstreamRequests = 0
  const fixture = await createFixture({
    upstreamHandler(_request, response) {
      upstreamRequests += 1
      response.writeHead(200)
      response.end('ok')
    },
  })

  try {
    const path = await sendRequest(fixture.proxyPort, {
      path: '/api/pull',
      authorization: `Bearer ${secret}`,
    })
    const query = await sendRequest(fixture.proxyPort, {
      path: '/api/tags?verbose=true',
      authorization: `Bearer ${secret}`,
    })
    const method = await sendRequest(fixture.proxyPort, {
      method: 'GET',
      path: '/api/chat',
      authorization: `Bearer ${secret}`,
    })
    const unsupportedMethod = await sendRequest(fixture.proxyPort, {
      method: 'DELETE',
      path: '/api/tags',
      authorization: `Bearer ${secret}`,
    })

    assert.equal(path.statusCode, 404)
    assert.equal(query.statusCode, 404)
    assert.equal(method.statusCode, 405)
    assert.equal(unsupportedMethod.statusCode, 405)
    assert.equal(upstreamRequests, 0)
  } finally {
    await fixture.close()
  }
})

test('forwards authenticated Ollama embedding requests for remote RAG', async () => {
  const fixture = await createFixture({
    upstreamHandler(request, response) {
      const chunks = []
      request.on('data', (chunk) => chunks.push(chunk))
      request.on('end', () => {
        response.writeHead(200, {
          'content-type': 'application/json',
        })
        response.end(
          JSON.stringify({
            path: request.url,
            method: request.method,
            body: Buffer.concat(chunks).toString(),
          }),
        )
      })
    },
  })

  try {
    const body = JSON.stringify({
      model: 'nomic-embed-text',
      input: ['synthetic query'],
    })
    const response = await sendRequest(fixture.proxyPort, {
      method: 'POST',
      path: '/api/embed',
      authorization: `Bearer ${secret}`,
      headers: { 'content-type': 'application/json' },
      body,
    })

    assert.equal(response.statusCode, 200)
    assert.deepEqual(JSON.parse(response.body), {
      path: '/api/embed',
      method: 'POST',
      body,
    })
  } finally {
    await fixture.close()
  }
})

test('enforces the request body limit before forwarding an oversized body', async () => {
  let upstreamRequests = 0
  const fixture = await createFixture({
    proxyOptions: { maxBodyBytes: 4 },
    upstreamHandler(_request, response) {
      upstreamRequests += 1
      response.writeHead(200)
      response.end('ok')
    },
  })

  try {
    const response = await sendRequest(fixture.proxyPort, {
      method: 'POST',
      path: '/api/chat',
      authorization: `Bearer ${secret}`,
      headers: {
        'content-type': 'application/json',
        'content-length': '6',
      },
      body: '{"x":1}',
    })

    assert.equal(response.statusCode, 413)
    assert.equal(upstreamRequests, 0)
  } finally {
    await fixture.close()
  }
})

test('removes proxy credentials and preserves incremental NDJSON response chunks', async () => {
  let upstreamAuthorization
  const fixture = await createFixture({
    upstreamHandler(request, response) {
      upstreamAuthorization = request.headers.authorization
      request.resume()
      request.on('end', () => {
        response.writeHead(200, {
          'content-type': 'application/x-ndjson',
        })
        response.flushHeaders()
        response.write('{"message":{"content":"first"},"done":false}\n')
        setTimeout(() => {
          response.end('{"message":{"content":"second"},"done":true}\n')
        }, 75)
      })
    },
  })

  try {
    const chunks = []
    let responseEnded = false
    const firstChunk = new Promise((resolve, reject) => {
      const request = createRequest(
        {
          hostname: '127.0.0.1',
          port: fixture.proxyPort,
          method: 'POST',
          path: '/api/chat',
          agent: false,
          headers: {
            authorization: `Bearer ${secret}`,
            'content-type': 'application/json',
          },
        },
        (response) => {
          response.on('data', (chunk) => {
            chunks.push(chunk.toString())
            if (chunks.length === 1) {
              resolve()
            }
          })
          response.on('end', () => {
            responseEnded = true
          })
        },
      )
      request.on('error', reject)
      request.end('{"model":"test","stream":true}')
    })

    await firstChunk
    assert.equal(responseEnded, false)
    await new Promise((resolve) => setTimeout(resolve, 100))

    assert.equal(upstreamAuthorization, undefined)
    assert.match(chunks[0], /"first"/)
    assert.match(chunks.join(''), /"second"/)
    assert.equal(responseEnded, true)
  } finally {
    await fixture.close()
  }
})

test('times out a stalled Ollama response', async () => {
  const fixture = await createFixture({
    proxyOptions: {
      requestTimeoutMs: 1000,
      connectTimeoutMs: 1000,
      upstreamIdleTimeoutMs: 40,
    },
    upstreamHandler(request) {
      request.resume()
    },
  })

  try {
    const response = await sendRequest(fixture.proxyPort, {
      method: 'POST',
      path: '/api/chat',
      authorization: `Bearer ${secret}`,
      headers: { 'content-type': 'application/json' },
      body: '{"model":"test"}',
    })
    assert.equal(response.statusCode, 504)
  } finally {
    await fixture.close()
  }
})
