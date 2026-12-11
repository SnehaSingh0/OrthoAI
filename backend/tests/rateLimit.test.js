import assert from 'node:assert/strict'
import test from 'node:test'
import { createRateLimit } from '../src/middleware/rateLimit.js'

function createResponse() {
  return {
    headers: {},
    statusCode: undefined,
    body: undefined,
    set(name, value) {
      this.headers[name] = value
      return this
    },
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

test('limits each client per window and permits requests after the window resets', () => {
  let timestamp = 1000
  let nextCalls = 0
  const limit = createRateLimit({
    windowMs: 10000,
    maxRequests: 2,
    message: 'Too many requests.',
    now: () => timestamp,
  })
  const request = { ip: '203.0.113.1' }

  limit(request, createResponse(), () => nextCalls++)
  limit(request, createResponse(), () => nextCalls++)
  const limitedResponse = createResponse()
  limit(request, limitedResponse, () => nextCalls++)

  assert.equal(nextCalls, 2)
  assert.equal(limitedResponse.statusCode, 429)
  assert.deepEqual(limitedResponse.body, { error: 'Too many requests.' })
  assert.equal(limitedResponse.headers['Retry-After'], '10')

  timestamp += 10000
  limit(request, createResponse(), () => nextCalls++)
  assert.equal(nextCalls, 3)
})

test('keeps limits independent between client IPs', () => {
  let nextCalls = 0
  const limit = createRateLimit({
    windowMs: 10000,
    maxRequests: 1,
  })

  limit({ ip: '203.0.113.1' }, createResponse(), () => nextCalls++)
  limit({ ip: '203.0.113.2' }, createResponse(), () => nextCalls++)

  assert.equal(nextCalls, 2)
})

test('shares the limit between requests with the same authenticated identity', () => {
  let nextCalls = 0
  const limit = createRateLimit({
    windowMs: 10000,
    maxRequests: 1,
    keyGenerator: (request) => request.userId,
  })

  limit(
    { ip: '203.0.113.1', userId: 'user-1' },
    createResponse(),
    () => nextCalls++,
  )
  const limitedResponse = createResponse()
  limit(
    { ip: '203.0.113.2', userId: 'user-1' },
    limitedResponse,
    () => nextCalls++,
  )

  assert.equal(nextCalls, 1)
  assert.equal(limitedResponse.statusCode, 429)
})
