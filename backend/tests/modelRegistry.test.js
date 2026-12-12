import assert from 'node:assert/strict'
import test from 'node:test'
import {
  getConfiguredModelId,
  modelRegistry,
  validateModelRegistry,
} from '../src/services/ai/modelRegistry.js'
import {
  createOpenRouterModelDiscovery,
  resolveSelectableModel,
} from '../src/services/ai/openRouterModelDiscovery.js'
import { getPublicModelCatalog } from '../src/services/ai/publicModelCatalog.js'

function makeCatalogModel(overrides = {}) {
  return {
    id: 'vendor/verified-chat:free',
    name: 'Verified Chat (free)',
    description: 'A text chat model.',
    pricing: { prompt: '0', completion: '0' },
    architecture: {
      input_modalities: ['text'],
      output_modalities: ['text'],
    },
    endpoints: ['/api/v1/chat/completions'],
    ...overrides,
  }
}

function catalogResponse(data) {
  return {
    ok: true,
    async text() {
      return JSON.stringify({ data })
    },
  }
}

test('loads the configured model registry and uses only credential environment references', () => {
  assert.ok(Array.isArray(modelRegistry.models))
  assert.equal(modelRegistry.providers.openrouter.credentialEnv, 'OPENROUTER_API_KEY')
  assert.equal(modelRegistry.providers.openrouter.baseUrl, 'https://openrouter.ai/api/v1')
  assert.equal(modelRegistry.providers.openrouter.displayName, 'OpenRouter')
  assert.doesNotMatch(JSON.stringify(modelRegistry), /sk-[A-Za-z0-9]{12,}/)
})

test('uses a provider model default only when its model environment override is absent', () => {
  assert.equal(
    getConfiguredModelId('gemini', { GEMINI_MODEL: '' }),
    modelRegistry.providers.gemini.defaultModelId,
  )
  assert.equal(
    getConfiguredModelId('gemini', { GEMINI_MODEL: 'environment-model' }),
    'environment-model',
  )
})

test('rejects malformed, duplicate, or unsupported model registry entries', () => {
  assert.throws(
    () =>
      validateModelRegistry({
        ...modelRegistry,
        providers: {
          ...modelRegistry.providers,
          gemini: {
            ...modelRegistry.providers.gemini,
            models: [{ ...modelRegistry.models[0], id: '' }],
          },
        },
      }),
    /invalid model entry/i,
  )
  assert.throws(
    () =>
      validateModelRegistry({
        ...modelRegistry,
        providers: {
          ...modelRegistry.providers,
          gemini: {
            ...modelRegistry.providers.gemini,
            models: [
              modelRegistry.providers.gemini.models[0],
              { ...modelRegistry.providers.gemini.models[0] },
            ],
          },
        },
      }),
    /invalid model entry/i,
  )
  assert.throws(
    () =>
      validateModelRegistry({
        ...modelRegistry,
        providers: {
          ...modelRegistry.providers,
          openrouter: {
            ...modelRegistry.providers.openrouter,
          adapter: 'anthropic',
          },
        },
      }),
    /provider .* is invalid/i,
  )
  assert.throws(
    () =>
      validateModelRegistry({
        ...modelRegistry,
        providers: {
          ...modelRegistry.providers,
          openrouter: {
            ...modelRegistry.providers.openrouter,
            baseUrl: 'https://attacker.invalid/api',
          },
        },
      }),
    /fixed HTTPS API origin/i,
  )
  assert.throws(
    () =>
      validateModelRegistry({
        ...modelRegistry,
        providers: {
          ...modelRegistry.providers,
          openrouter: {
            ...modelRegistry.providers.openrouter,
            baseUrl: 'https://user:password@openrouter.ai/api/v1',
          },
        },
      }),
    /fixed HTTPS API origin/i,
  )
})

test('allows secure AWS-style Ollama endpoints but rejects remote HTTP', () => {
  const ollamaProvider = modelRegistry.providers.ollama
  const secureRegistry = validateModelRegistry({
    version: modelRegistry.version,
    providers: {
      ollama: {
        ...ollamaProvider,
        baseUrl: 'https://ollama.example.amazonaws.com',
      },
    },
  })

  assert.equal(
    secureRegistry.providers.ollama.baseUrl,
    'https://ollama.example.amazonaws.com',
  )
  assert.throws(
    () =>
      validateModelRegistry({
        version: modelRegistry.version,
        providers: {
          ollama: {
            ...ollamaProvider,
            baseUrl: 'http://ollama.example.amazonaws.com',
          },
        },
      }),
    /invalid endpoint/i,
  )
})

test('accepts a small disabled provider and model configuration without inventing credentials', () => {
  const futureProvider = {
    version: 2,
    providers: {
      anthropic: {
        adapter: 'anthropic',
        displayName: 'Anthropic',
        hosting: 'hosted',
        baseUrl: 'https://api.anthropic.com/v1',
        credentialEnv: 'ANTHROPIC_API_KEY',
        modelEnv: 'ANTHROPIC_MODEL',
        defaultModelId: 'test-only-model-id',
        enabled: false,
        models: [
          {
            id: 'anthropic:test-only-model-id',
            name: 'Test-only model',
            provider: 'anthropic',
            modelId: 'test-only-model-id',
            capabilities: ['text'],
            supportsStreaming: true,
            enabled: false,
            pricing: 'unverified',
          },
        ],
      },
    },
  }

  const validated = validateModelRegistry(futureProvider)
  assert.equal(validated.models.length, 1)
  assert.equal(validated.models[0].modelId, 'test-only-model-id')
})

test('publishes each static model ID instead of replacing it with the provider default', async () => {
  const geminiModels = [
    {
      id: 'gemini:first',
      name: 'First Gemini model',
      provider: 'gemini',
      modelId: 'gemini-first-model',
      capabilities: ['text'],
      supportsStreaming: true,
      enabled: true,
      pricing: 'unverified',
    },
    {
      id: 'gemini:second',
      name: 'Second Gemini model',
      provider: 'gemini',
      modelId: 'gemini-second-model',
      capabilities: ['text'],
      supportsStreaming: true,
      enabled: true,
      pricing: 'unverified',
    },
  ]
  const validatedRegistry = validateModelRegistry({
    version: modelRegistry.version,
    providers: {
      gemini: {
        ...modelRegistry.providers.gemini,
        defaultModelId: 'provider-default-model',
        modelEnv: 'GEMINI_MODEL',
        models: geminiModels,
      },
    },
  })
  const models = await getPublicModelCatalog({
    registry: validatedRegistry,
    providerStatuses: { gemini: { available: true } },
    discoverOpenRouterModels: async () => [],
  })

  assert.deepEqual(
    models.map(({ id, modelId }) => ({ id, modelId })),
    [
      { id: 'gemini:first', modelId: 'gemini-first-model' },
      { id: 'gemini:second', modelId: 'gemini-second-model' },
    ],
  )
})

test('publishes and resolves a model added through provider JSON alone', async () => {
  const jsonConfiguredModel = {
    id: 'gemini:json-only-addition',
    name: 'JSON-only Gemini model',
    provider: 'gemini',
    modelId: 'gemini-json-only-upstream-id',
    capabilities: ['text'],
    supportsStreaming: true,
    enabled: true,
    pricing: 'unverified',
  }
  const registry = validateModelRegistry({
    version: modelRegistry.version,
    providers: {
      ...modelRegistry.providers,
      gemini: {
        ...modelRegistry.providers.gemini,
        models: [...modelRegistry.providers.gemini.models, jsonConfiguredModel],
      },
    },
  })

  const selectedModel = await resolveSelectableModel(
    jsonConfiguredModel.id,
    { registry },
  )
  const catalog = await getPublicModelCatalog({
    registry,
    providerStatuses: { gemini: { available: true } },
    discoverOpenRouterModels: async () => [],
  })
  const publicModel = catalog.find(
    (model) => model.id === jsonConfiguredModel.id,
  )

  assert.equal(selectedModel.modelId, jsonConfiguredModel.modelId)
  assert.equal(publicModel.modelId, jsonConfiguredModel.modelId)
  assert.equal(publicModel.available, true)
})

test('exposes newly configured OpenRouter models only after live-catalog verification and disables stale seeds', async () => {
  const verifiedModels = [
    {
      id: 'openrouter:meta/muse-ember-1.1:free',
      name: 'Meta: Muse Ember 1.1 (free)',
      provider: 'openrouter',
      modelId: 'meta/muse-ember-1.1:free',
    },
    {
      id: 'openrouter:~recursive/flint-latest:free',
      name: 'Recursive: Flint Latest (free)',
      provider: 'openrouter',
      modelId: '~recursive/flint-latest:free',
    },
    {
      id: 'openrouter:openrouter/free',
      name: 'Free Models Router',
      provider: 'openrouter',
      modelId: 'openrouter/free',
    },
  ].map((model) => ({
    ...model,
    hosting: 'hosted',
    capabilities: ['text'],
    supportsStreaming: true,
    enabled: true,
    pricing: 'catalog-zero-only',
  }))

  const models = await getPublicModelCatalog({
    providerStatuses: {
      openrouter: { available: true, reason: null },
    },
    discoverOpenRouterModels: async () => verifiedModels,
  })
  const byModelId = new Map(models.map((model) => [model.modelId, model]))

  for (const model of verifiedModels) {
    assert.equal(byModelId.get(model.modelId)?.available, true)
    assert.equal(
      byModelId.get(model.modelId)?.pricing.status,
      'verified_zero_cost',
    )
  }

  const staleSeed = models.find(
    (model) => model.id === 'openrouter:particle-ai/particle-1:free',
  )
  assert.equal(staleSeed.enabled, false)
  assert.equal(staleSeed.available, false)
  assert.equal(staleSeed.reason, 'disabled')
})

test('discovers new OpenRouter models only when list price is exactly zero and chat is supported', async () => {
  const discovery = createOpenRouterModelDiscovery({
    async fetchImpl() {
      return catalogResponse([
        makeCatalogModel(),
        makeCatalogModel({
          id: 'vendor/zero-priced-without-suffix',
          name: 'Zero-priced model without a free suffix',
        }),
        makeCatalogModel({
          id: 'vendor/audio-output:free',
          architecture: {
            input_modalities: ['text'],
            output_modalities: ['text', 'audio'],
          },
        }),
        makeCatalogModel({
          id: 'vendor/paid:free',
          pricing: { prompt: '0', completion: '0.000001' },
        }),
        makeCatalogModel({
          id: 'vendor/request-priced:free',
          pricing: { prompt: '0', completion: '0', request: '0.001' },
        }),
        makeCatalogModel({ id: 'vendor/unpriced:free', pricing: {} }),
        makeCatalogModel({ id: 'vendor/not-free', pricing: {} }),
        makeCatalogModel({
          id: 'vendor/tool-only:free',
          description: 'Never generates text; only returns the tool.',
        }),
        makeCatalogModel({
          id: 'vendor/no-chat:free',
          endpoints: ['/api/v1/completions'],
        }),
        makeCatalogModel({
          id: 'vendor/image-only:free',
          architecture: {
            input_modalities: ['image'],
            output_modalities: ['text'],
          },
        }),
      ])
    },
  })

  const models = await discovery.discover()

  assert.deepEqual(models.map((model) => model.modelId), [
    'vendor/verified-chat:free',
    'vendor/zero-priced-without-suffix',
  ])
  assert.deepEqual(models[0].capabilities, ['text'])
  assert.equal(models[0].pricing, 'catalog-zero-only')
  assert.equal(models[0].supportsStreaming, true)
})

test('does not cap dynamically discovered OpenRouter models at five', async () => {
  const discovery = createOpenRouterModelDiscovery({
    async fetchImpl() {
      return catalogResponse(
        Array.from({ length: 6 }, (_value, index) =>
          makeCatalogModel({
            id: `vendor/model-${index}:free`,
            name: `Model ${index}`,
          }),
        ),
      )
    },
  })

  assert.equal((await discovery.discover()).length, 6)
})

test('does not expose multimodal capability without a verified image price', async () => {
  const discovery = createOpenRouterModelDiscovery({
    async fetchImpl() {
      return catalogResponse([
        makeCatalogModel({
          architecture: {
            input_modalities: ['text', 'image', 'audio'],
            output_modalities: ['text'],
          },
        }),
      ])
    },
  })

  const [model] = await discovery.discover()
  assert.deepEqual(model.capabilities, ['text'])
})

test('discovers the public catalog without server credentials', async () => {
  let fetchCount = 0
  const discovery = createOpenRouterModelDiscovery({
    async fetchImpl(url, options) {
      fetchCount += 1
      assert.match(url, /\/models\?output_modalities=text/)
      assert.equal(options.headers.authorization, undefined)
      return catalogResponse([makeCatalogModel()])
    },
  })

  assert.deepEqual(
    (await discovery.discover()).map((model) => model.modelId),
    ['vendor/verified-chat:free'],
  )
  assert.equal(fetchCount, 1)
})

test('rejects invalid provider catalogue responses', async () => {
  const discovery = createOpenRouterModelDiscovery({
    async fetchImpl() {
      return {
        ok: true,
        async text() {
          return '{invalid'
        },
      }
    },
  })

  await assert.rejects(discovery.discover(), /invalid model catalogue/i)
})

test('marks only dynamically verified OpenRouter models as zero-cost and available', async () => {
  const discoveredModel = {
    id: 'openrouter:vendor/verified-chat:free',
    name: 'Verified Chat (free)',
    provider: 'openrouter',
    modelId: 'vendor/verified-chat:free',
    hosting: 'hosted',
    capabilities: ['text'],
    supportsStreaming: true,
    enabled: true,
    pricing: 'catalog-zero-only',
  }
  const models = await getPublicModelCatalog({
    providerStatuses: {
      openrouter: { available: true, reason: null },
    },
    discoverOpenRouterModels: async () => [discoveredModel],
  })

  const verified = models.find((model) => model.id === discoveredModel.id)
  const staleSeed = models.find(
    (model) => model.id === 'openrouter:recursive/flint-v1.1:free',
  )

  assert.equal(verified.available, true)
  assert.deepEqual(verified.pricing, { status: 'verified_zero_cost' })
  assert.equal(staleSeed.available, false)
  assert.equal(staleSeed.reason, 'model_unavailable')
  assert.deepEqual(staleSeed.pricing, { status: 'unverified' })
  assert.doesNotMatch(staleSeed.name, /\bfree\b/i)
})

test('keeps OpenRouter models unavailable when the public catalogue cannot be verified', async () => {
  const models = await getPublicModelCatalog({
    providerStatuses: {
      openrouter: { available: true, reason: null },
    },
    async discoverOpenRouterModels() {
      throw new Error('test-only catalogue outage')
    },
  })
  const seededModel = models.find(
    (model) => model.id === 'openrouter:recursive/flint-v1.1:free',
  )

  assert.equal(seededModel.available, false)
  assert.equal(seededModel.reason, 'catalog_unavailable')
  assert.deepEqual(seededModel.pricing, { status: 'unverified' })
})

test('lists installed Ollama models dynamically and validates selections at request time', async () => {
  const installedModelName = 'qwen2.5:7b-instruct-q4_K_M'
  const models = await getPublicModelCatalog({
    providerStatuses: {
      ollama: {
        available: true,
        serviceAvailable: true,
        configuredModelAvailable: false,
        reason: null,
        installedModels: [installedModelName],
      },
    },
    discoverOpenRouterModels: async () => [],
  })

  const localModel = models.find(
    (model) => model.id === `ollama:${installedModelName}`,
  )
  assert.equal(localModel.name, `Ollama: ${installedModelName}`)
  assert.equal(localModel.modelId, installedModelName)
  assert.equal(localModel.available, true)
  assert.deepEqual(localModel.pricing, { status: 'local' })

  const selectedModel = await resolveSelectableModel(
    `ollama:${installedModelName}`,
    {
      getInstalledOllamaModelNames: async () => [installedModelName],
    },
  )
  assert.equal(selectedModel.modelId, installedModelName)

  const staleModel = await resolveSelectableModel(
    `ollama:${installedModelName}`,
    { getInstalledOllamaModelNames: async () => [] },
  )
  assert.equal(staleModel, null)
})
