import assert from 'node:assert/strict'
import test from 'node:test'
import viteConfig from '../vite.config.js'

function resolveConfig(apiBaseUrl, mode = 'production') {
  const previous = process.env.VITE_API_BASE_URL
  if (apiBaseUrl === undefined) {
    delete process.env.VITE_API_BASE_URL
  } else {
    process.env.VITE_API_BASE_URL = apiBaseUrl
  }

  try {
    return viteConfig({ mode })
  } finally {
    if (previous === undefined) {
      delete process.env.VITE_API_BASE_URL
    } else {
      process.env.VITE_API_BASE_URL = previous
    }
  }
}

test('requires a public HTTPS API origin for production builds', () => {
  assert.throws(
    () => resolveConfig(undefined),
    /VITE_API_BASE_URL must be set/,
  )
  assert.throws(
    () => resolveConfig('http://api.example.com'),
    /must be an HTTPS backend origin/,
  )
  assert.throws(
    () => resolveConfig('https://localhost:5000'),
    /must be an HTTPS backend origin/,
  )

  const config = resolveConfig('https://api.example.com/')
  assert.equal(config.plugins.length, 1)
})

test('does not require a production API URL for Vite development mode', () => {
  assert.equal(resolveConfig(undefined, 'development').plugins.length, 1)
})
