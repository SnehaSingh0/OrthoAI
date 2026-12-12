import assert from 'node:assert/strict'
import test from 'node:test'
import { createProviderApi } from '../src/services/providerApi.js'

test('reads the backend-configured provider without requesting a selection', async () => {
  const calls = []
  const api = createProviderApi({
    baseUrl: 'http://localhost:5000/',
    async fetchRequest(url, options) {
      calls.push({ url, options })
      return {
        ok: true,
        async json() {
          return {
            configuredProvider: 'ollama',
            supportsRequestSelection: true,
            providers: {
              gemini: { available: true, reason: null },
              openai: { available: true, reason: null },
              groq: {
                available: true,
                reason: null,
                status: 'configured',
                embeddingProfileAvailable: true,
                embeddingReason: null,
              },
              ollama: {
                available: false,
                reason: 'service_unavailable',
                embeddingModelAvailable: false,
                embeddingProfileAvailable: false,
                embeddingReason: 'embedding_model_not_installed',
              },
            },
          }
        },
      }
    },
  })

  const result = await api.fetchProviderAvailability()

  assert.deepEqual(calls, [
    {
      url: 'http://localhost:5000/api/providers',
      options: { method: 'GET', credentials: 'include' },
    },
  ])
  assert.equal(result.configuredProvider, 'ollama')
  assert.equal(result.supportsRequestSelection, true)
  assert.equal(result.providers.ollama.available, false)
  assert.equal(result.providers.ollama.reason, 'service_unavailable')
  assert.equal(result.providers.openai.available, true)
  assert.equal(result.providers.groq.status, 'configured')
  assert.equal(result.providers.groq.embeddingProfileAvailable, true)
})

test('marks older availability responses as unable to route provider selections', async () => {
  const api = createProviderApi({
    baseUrl: 'http://localhost:5000',
    async fetchRequest() {
      return {
        ok: true,
        async json() {
          return {
            configuredProvider: 'gemini',
            providers: {
              gemini: { available: true },
              openai: { available: false },
              ollama: { available: true },
            },
          }
        },
      }
    },
  })

  const result = await api.fetchProviderAvailability()

  assert.equal(result.supportsRequestSelection, false)
  assert.equal(result.providers.gemini.available, true)
  assert.equal(result.providers.ollama.embeddingProfileAvailable, false)
})

test('preserves only safe provider-unavailable reasons for useful UI errors', async () => {
  const api = createProviderApi({
    baseUrl: 'http://localhost:5000',
    async fetchRequest() {
      return {
        ok: true,
        async json() {
          return {
            configuredProvider: 'gemini',
            providers: {
              gemini: { available: true },
              openai: {
                available: false,
                reason: 'not_configured',
                apiKey: 'must-not-be-exposed',
              },
              ollama: {
                available: false,
                reason: 'model_not_installed',
              },
            },
          }
        },
      }
    },
  })

  test('sanitizes Groq readiness and runtime status without exposing configuration details', async () => {
    const api = createProviderApi({
      baseUrl: 'http://localhost:5000',
      async fetchRequest() {
        return {
          ok: true,
          async json() {
            return {
              configuredProvider: 'groq',
              supportsRequestSelection: true,
              providers: {
                groq: {
                  available: false,
                  reason: 'embedding_profile_unavailable',
                  status: 'temporarily_unavailable',
                  embeddingProfileAvailable: false,
                  embeddingReason: 'embedding_profile_unavailable',
                  apiKey: 'must-not-be-exposed',
                },
              },
            }
          },
        }
      },
    })

    const result = await api.fetchProviderAvailability()

    assert.equal(result.providers.groq.available, false)
    assert.equal(result.providers.groq.reason, 'embedding_profile_unavailable')
    assert.equal(result.providers.groq.status, 'temporarily_unavailable')
    assert.equal(JSON.stringify(result).includes('must-not-be-exposed'), false)
  })

  const result = await api.fetchProviderAvailability()

  assert.equal(result.providers.openai.reason, 'not_configured')
  assert.equal(result.providers.ollama.reason, 'model_not_installed')
  assert.equal(JSON.stringify(result).includes('must-not-be-exposed'), false)
})

test('handles unavailable provider configuration without exposing internals', async () => {
  const api = createProviderApi({
    baseUrl: 'http://localhost:5000',
    async fetchRequest() {
      throw new Error('private backend configuration')
    },
  })

  await assert.rejects(
    api.fetchProviderAvailability(),
    (error) =>
      error.message === 'Provider configuration could not be checked.' &&
      !error.message.includes('private'),
  )
})

test('sanitizes backend catalogue models and strips credentials and endpoint details', async () => {
  const api = createProviderApi({
    baseUrl: 'http://localhost:5000',
    async fetchRequest() {
      return {
        ok: true,
        async json() {
          return {
            configuredProvider: 'openrouter',
            supportsRequestSelection: true,
            providers: {
              openrouter: {
                available: true,
                status: 'configured',
              },
            },
            models: [
              {
                id: 'openrouter:vendor/model:free',
                name: 'Verified model\u0000',
                provider: 'openrouter',
                modelId: 'vendor/model:free',
                hosting: 'hosted',
                capabilities: ['text', 'unknown'],
                supportsStreaming: true,
                enabled: true,
                available: true,
                reason: null,
                pricing: { status: 'verified_zero_cost', prompt: 0 },
                credentialEnv: 'OPENROUTER_API_KEY',
                apiKey: 'must-not-be-exposed',
                baseUrl: 'https://private.example',
              },
            ],
          }
        },
      }
    },
  })

  const result = await api.fetchProviderAvailability()

  assert.deepEqual(result.models, [
    {
      id: 'openrouter:vendor/model:free',
      name: 'Verified model',
      provider: 'openrouter',
      modelId: 'vendor/model:free',
      hosting: 'hosted',
      capabilities: ['text'],
      supportsStreaming: true,
      enabled: true,
      available: true,
      reason: null,
      pricing: { status: 'verified_zero_cost' },
    },
  ])
  assert.equal(JSON.stringify(result).includes('must-not-be-exposed'), false)
  assert.equal(JSON.stringify(result).includes('private.example'), false)
  assert.equal(JSON.stringify(result).includes('OPENROUTER_API_KEY'), false)
})

test('accepts provider IDs returned by the backend and excludes unregistered models and secrets', async () => {
  const api = createProviderApi({
    baseUrl: 'http://localhost:5000',
    async fetchRequest() {
      return {
        ok: true,
        async json() {
          return {
            configuredProvider: 'anthropic',
            supportsRequestSelection: true,
            providers: {
              anthropic: {
                available: false,
                reason: 'not_configured',
                status: 'not_configured',
                credentialEnv: 'ANTHROPIC_API_KEY',
                apiKey: 'must-not-be-exposed',
              },
            },
            models: [
              {
                id: 'anthropic:test-model',
                name: 'Test-only model',
                provider: 'anthropic',
                modelId: 'test-only-model',
                hosting: 'hosted',
                capabilities: ['text'],
                supportsStreaming: true,
                enabled: true,
                available: false,
                reason: 'not_configured',
                pricing: { status: 'unverified' },
              },
              {
                id: 'unknown:test-model',
                name: 'Unregistered model',
                provider: 'unknown',
                modelId: 'test-only-model',
                hosting: 'hosted',
                capabilities: ['text'],
                supportsStreaming: true,
                enabled: true,
                available: true,
                reason: null,
                pricing: { status: 'unverified' },
              },
            ],
          }
        },
      }
    },
  })

  const result = await api.fetchProviderAvailability()

  assert.deepEqual(result.providers, {
    anthropic: {
      available: false,
      reason: 'not_configured',
      status: 'not_configured',
    },
  })
  assert.deepEqual(
    result.models.map(({ provider, available }) => ({ provider, available })),
    [{ provider: 'anthropic', available: false }],
  )
  assert.equal(JSON.stringify(result).includes('must-not-be-exposed'), false)
})

test('exposes safe provider catalogue labels without leaking endpoints or credential references', async () => {
  const api = createProviderApi({
    baseUrl: 'http://localhost:5000',
    async fetchRequest() {
      return {
        ok: true,
        async json() {
          return {
            configuredProvider: 'anthropic',
            supportsRequestSelection: true,
            providers: {
              anthropic: {
                available: false,
                reason: 'not_configured',
                status: 'not_configured',
                displayName: 'Anthropic Claude',
                hosting: 'hosted',
                enabled: true,
                credentialEnv: 'ANTHROPIC_API_KEY',
                baseUrl: 'https://api.anthropic.com/v1',
                apiKey: 'must-not-be-exposed',
              },
            },
            models: [],
          }
        },
      }
    },
  })

  const result = await api.fetchProviderAvailability()

  assert.deepEqual(result.providers.anthropic, {
    available: false,
    reason: 'not_configured',
    status: 'not_configured',
    displayName: 'Anthropic Claude',
    hosting: 'hosted',
    enabled: true,
  })
  assert.equal(JSON.stringify(result).includes('ANTHROPIC_API_KEY'), false)
  assert.equal(JSON.stringify(result).includes('api.anthropic.com'), false)
  assert.equal(JSON.stringify(result).includes('must-not-be-exposed'), false)
  assert.equal(JSON.stringify(result).includes('ANTHROPIC_API_KEY'), false)
})
