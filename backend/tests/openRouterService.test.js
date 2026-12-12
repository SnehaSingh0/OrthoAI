import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createOpenRouterService,
  getConfiguredOpenRouterModel,
  isOpenRouterConfigured,
  OpenRouterServiceError,
} from '../src/services/ai/openRouterService.js'
import { MAX_OUTPUT_TOKENS } from '../src/services/ai/generationLimits.js'
import { getProviderConfig } from '../src/services/ai/modelRegistry.js'

test('sends a selected model with zero-price, no-fallback routing', async () => {
  let request
  const service = createOpenRouterService({
    getApiKey: () => 'test-only-fake-key',
    getModelName: () => 'default/model:free',
    createClient(apiKey, timeout, maxRetries, baseURL) {
      assert.equal(apiKey, 'test-only-fake-key')
      assert.equal(timeout, 120000)
      assert.equal(maxRetries, 0)
      assert.equal(baseURL, getProviderConfig('openrouter').baseUrl)
      return {
        chat: {
          completions: {
            async create(input) {
              request = input
              return {
                choices: [{ message: { content: 'A brief reply.' } }],
              }
            },
          },
        },
      }
    },
  })

  const reply = await service(
    'My knee hurts.',
    [],
    [],
    [],
    {
      modelName: 'vendor/selected-without-free-suffix',
      providerRouting: {
        allow_fallbacks: false,
        max_price: { prompt: 0, completion: 0 },
      },
    },
  )

  assert.equal(reply, 'A brief reply.')
  assert.equal(request.model, 'vendor/selected-without-free-suffix')
  assert.equal(request.max_tokens, MAX_OUTPUT_TOKENS)
  assert.deepEqual(request.provider, {
    allow_fallbacks: false,
    data_collection: 'deny',
    zdr: true,
    max_price: { prompt: 0, completion: 0 },
  })
})

test('reads credentials from the configured backend variable and reports missing credentials', async () => {
  assert.equal(isOpenRouterConfigured({}), false)
  assert.equal(
    isOpenRouterConfigured({ OPENROUTER_API_KEY: 'test-only-fake-key' }),
    true,
  )

  const service = createOpenRouterService({
    getApiKey: () => '',
    createClient() {
      assert.fail('OpenRouter client must not be constructed without credentials.')
    },
  })

  await assert.rejects(
    service('Synthetic test prompt.'),
    (error) =>
      error instanceof OpenRouterServiceError &&
      error.code === 'OPENROUTER_API_KEY_MISSING' &&
      !error.message.includes('test-only-fake-key'),
  )
})

test('rejects routing overrides that weaken privacy, fallback, or price restrictions', async (t) => {
  const overrides = [
    { data_collection: 'allow' },
    { zdr: false },
    { allow_fallbacks: true },
    { max_price: { prompt: 1, completion: 0 } },
    { max_price: { prompt: 0, completion: 0, request: 1 } },
  ]

  for (const providerRouting of overrides) {
    await t.test(JSON.stringify(providerRouting), async () => {
      let requestCount = 0
      const service = createOpenRouterService({
        getApiKey: () => 'test-only-fake-key',
        getModelName: () => 'default/model:free',
        createClient() {
          return {
            chat: {
              completions: {
                async create() {
                  requestCount += 1
                  return { choices: [{ message: { content: 'Unexpected.' } }] }
                },
              },
            },
          }
        },
      })

      await assert.rejects(
        service('My knee hurts.', [], [], [], { providerRouting }),
        (error) =>
          error instanceof OpenRouterServiceError &&
          error.code === 'OPENROUTER_ROUTING_RESTRICTIONS_REQUIRED',
      )
      assert.equal(requestCount, 0)
    })
  }
})

test('preserves OpenRouter error identity without disclosing upstream details', async (t) => {
  const service = createOpenRouterService({
    getApiKey: () => 'test-only-fake-key',
    getModelName: () => 'default/model:free',
    createClient() {
      return {
        chat: {
          completions: {
            async create() {
              throw Object.assign(new Error('private upstream response'), {
                status: 429,
                code: 'rate_limit_exceeded',
              })
            },
          },
        },
      }
    },
  })

  await t.test('reports no privacy-compatible provider safely when OpenRouter has no eligible endpoint', async () => {
    const service = createOpenRouterService({
      getApiKey: () => 'test-only-fake-key',
      getModelName: () => 'default/model:free',
      createClient() {
        return {
          chat: {
            completions: {
              async create() {
                throw Object.assign(new Error('private endpoint details'), {
                  status: 404,
                  code: 'not_found',
                })
              },
            },
          },
        }
      },
    })

    await assert.rejects(
      service('My knee hurts.'),
      (error) =>
        error instanceof OpenRouterServiceError &&
        error.code === 'OPENROUTER_PRIVACY_PROVIDER_UNAVAILABLE' &&
        /No privacy-compatible OpenRouter endpoint/.test(error.message) &&
        !error.message.includes('private endpoint details'),
    )
  })

  await assert.rejects(
    service('My knee hurts.'),
    (error) =>
      error instanceof OpenRouterServiceError &&
      error.code === 'OPENROUTER_REQUEST_FAILED' &&
      !error.message.includes('private upstream response') &&
      error.cause.status === 429,
  )
})

test('rejects configured OpenRouter model IDs that are not zero-cost variants', () => {
  assert.throws(
    () =>
      getConfiguredOpenRouterModel({
        OPENROUTER_MODEL: 'vendor/paid-model',
      }),
    (error) =>
      error instanceof OpenRouterServiceError &&
      error.code === 'OPENROUTER_MODEL_NOT_FREE',
  )
})

test('streams the selected OpenRouter model using the same zero-price routing', async () => {
  let request
  const service = createOpenRouterService({
    getApiKey: () => 'test-only-fake-key',
    getModelName: () => 'default/model:free',
    createClient() {
      return {
        chat: {
          completions: {
            async create(input) {
              request = input
              return (async function* () {
                yield { choices: [{ delta: { content: 'General ' } }] }
                yield { choices: [{ delta: { content: 'guidance.' } }] }
              })()
            },
          },
        },
      }
    },
  })
  const chunks = []

  for await (const chunk of service.streamResponse(
    'My knee hurts.',
    [],
    [],
    [],
    {
      modelName: 'vendor/stream:free',
      providerRouting: {
        allow_fallbacks: false,
        max_price: { prompt: 0, completion: 0 },
      },
    },
  )) {
    chunks.push(chunk)
  }

  assert.deepEqual(chunks, ['General ', 'guidance.'])
  assert.equal(request.model, 'vendor/stream:free')
  assert.equal(request.max_tokens, MAX_OUTPUT_TOKENS)
  assert.equal(request.stream, true)
  assert.deepEqual(request.provider, {
    allow_fallbacks: false,
    data_collection: 'deny',
    zdr: true,
    max_price: { prompt: 0, completion: 0 },
  })
})
