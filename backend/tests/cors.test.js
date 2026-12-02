import assert from 'node:assert/strict'
import test from 'node:test'
import { getAllowedOrigins } from '../src/config/cors.js'

test('requires exact HTTPS frontend origins for production CORS', () => {
  assert.throws(
    () => getAllowedOrigins({ NODE_ENV: 'production' }),
    /FRONTEND_URL must contain the deployed frontend HTTPS origin/,
  )

  assert.deepEqual(
    getAllowedOrigins({
      NODE_ENV: 'production',
      FRONTEND_URL: 'https://orthoai.example,https://www.orthoai.example',
    }),
    ['https://orthoai.example', 'https://www.orthoai.example'],
  )
})

test('rejects insecure, path-based, and malformed production origins', () => {
  for (const origin of [
    'http://orthoai.example',
    'https://orthoai.example/chat',
    'not-a-url',
  ]) {
    assert.throws(
      () =>
        getAllowedOrigins({
          RENDER: 'true',
          FRONTEND_URL: origin,
        }),
      /FRONTEND_URL must contain exact/,
      origin,
    )
  }
})

test('retains the local development origins when none are configured', () => {
  assert.deepEqual(getAllowedOrigins({}), [
    'http://localhost:5173',
    'http://127.0.0.1:5173',
  ])
})
