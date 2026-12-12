import assert from 'node:assert/strict'
import test from 'node:test'
import { createProviderController } from '../src/controllers/providerController.js'

function createResponse() {
  return {
    statusCode: undefined,
    body: undefined,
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

function createTestProviderController(options) {
  return createProviderController({
    isOpenRouterReady: () => false,
    getModelCatalog: async () => [],
    getRagEmbeddingProviderName: () => '',
    getRagEmbeddingModelInfo: () => ({
      provider: null,
      model: null,
      dimensions: null,
      embeddingModel: null,
    }),
    checkRagEmbeddingProfile: async () => false,
    ...options,
  })
}

test('OpenRouter chat is available with a credential even when RAG embeddings are not indexed', async () => {
  const controller = createTestProviderController({
    isOpenRouterReady: () => true,
    checkOpenRouterEmbeddingProfile: async () => false,
  })
  const response = createResponse()

  await controller.getProviderAvailability({}, response)

  assert.equal(response.statusCode, 200)
  assert.equal(response.body.providers.openrouter.available, true)
  assert.equal(response.body.providers.openrouter.status, 'configured')
  assert.equal(response.body.providers.openrouter.reason, null)
  assert.equal(
    response.body.providers.openrouter.embeddingProfileAvailable,
    false,
  )
})

test('reports provider availability without exposing model or endpoint details', async () => {
  const controller = createTestProviderController({
    configuredProvider: 'ollama',
    isGeminiReady: () => true,
    isOpenAIReady: () => true,
    isGroqReady: () => false,
    async checkOllama() {
      return {
        available: false,
        reason: 'model_not_installed',
        model: 'private-model-name',
        endpoint: 'http://127.0.0.1:11434',
      }
    },
    async checkOllamaEmbeddingProfile() {
      return true
    },
  })
  const response = createResponse()

  await controller.getProviderAvailability({}, response)

  assert.equal(response.statusCode, 200)
  assert.equal(JSON.stringify(response.body).includes('OPENROUTER_API_KEY'), false)
  assert.equal(JSON.stringify(response.body).includes('openrouter.ai'), false)
  assert.deepEqual(response.body, {
    configuredProvider: 'ollama',
    supportsRequestSelection: true,
    providers: {
      gemini: {
        available: true,
        reason: null,
        status: 'configured',
        displayName: 'Gemini',
        hosting: 'hosted',
        enabled: true,
      },
      openai: {
        available: true,
        reason: null,
        status: 'configured',
        displayName: 'OpenAI',
        hosting: 'hosted',
        enabled: true,
      },
      groq: {
        available: false,
        reason: 'not_configured',
        status: 'not_configured',
        embeddingProfileAvailable: false,
        embeddingReason: 'embedding_provider_not_configured',
        displayName: 'Groq',
        hosting: 'hosted',
        enabled: true,
      },
      ollama: {
        available: false,
        reason: 'model_not_installed',
        status: 'temporarily_unavailable',
        embeddingModelAvailable: false,
        embeddingProfileAvailable: false,
        embeddingReason: 'embedding_model_not_installed',
        displayName: 'Ollama',
        hosting: 'local',
        enabled: true,
      },
      openrouter: {
        available: false,
        reason: 'not_configured',
        status: 'not_configured',
        embeddingProfileAvailable: false,
        embeddingProvider: 'gemini',
        displayName: 'OpenRouter',
        hosting: 'hosted',
        enabled: true,
      },
    },
    ragEmbedding: {
      provider: null,
      model: null,
      dimensions: null,
      available: false,
      reason: 'embedding_provider_not_configured',
    },
    models: [],
  })
})

test('handles availability-check failures without blocking the endpoint', async () => {
  const controller = createTestProviderController({
    configuredProvider: 'gemini',
    isGeminiReady() {
      throw new Error('private configuration')
    },
    isOpenAIReady() {
      throw new Error('private API key')
    },
    isGroqReady() {
      throw new Error('private Groq key')
    },
    async checkOllama() {
      throw new Error('private local endpoint')
    },
  })
  const response = createResponse()

  await controller.getProviderAvailability({}, response)

  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.body, {
    configuredProvider: 'gemini',
    supportsRequestSelection: true,
    providers: {
      gemini: {
        available: false,
        reason: 'not_configured',
        status: 'not_configured',
        displayName: 'Gemini',
        hosting: 'hosted',
        enabled: true,
      },
      openai: {
        available: false,
        reason: 'not_configured',
        status: 'not_configured',
        displayName: 'OpenAI',
        hosting: 'hosted',
        enabled: true,
      },
      groq: {
        available: false,
        reason: 'not_configured',
        status: 'not_configured',
        embeddingProfileAvailable: false,
        embeddingReason: 'embedding_provider_not_configured',
        displayName: 'Groq',
        hosting: 'hosted',
        enabled: true,
      },
      ollama: {
        available: false,
        reason: 'service_unavailable',
        status: 'temporarily_unavailable',
        embeddingModelAvailable: false,
        embeddingProfileAvailable: false,
        embeddingReason: 'service_unavailable',
        displayName: 'Ollama',
        hosting: 'local',
        enabled: true,
      },
      openrouter: {
        available: false,
        reason: 'not_configured',
        status: 'not_configured',
        embeddingProfileAvailable: false,
        embeddingProvider: 'gemini',
        displayName: 'OpenRouter',
        hosting: 'hosted',
        enabled: true,
      },
    },
    ragEmbedding: {
      provider: null,
      model: null,
      dimensions: null,
      available: false,
      reason: 'embedding_provider_not_configured',
    },
    models: [],
  })
  assert.equal(JSON.stringify(response.body).includes('private'), false)
})

test('exposes registered providers from configuration without provider-specific controller changes', async () => {
  let catalogStatuses
  const controller = createTestProviderController({
    registry: {
      providers: {
        anthropic: { enabled: true },
        unregistered: { enabled: true },
      },
    },
    checkProviderAdapter(providerName) {
      return providerName === 'anthropic' ? true : null
    },
    async getModelCatalog({ providerStatuses }) {
      catalogStatuses = providerStatuses
      return []
    },
  })
  const response = createResponse()

  await controller.getProviderAvailability({}, response)

  assert.deepEqual(response.body.providers.anthropic, {
    available: true,
    reason: null,
    status: 'configured',
    enabled: true,
  })
  assert.deepEqual(response.body.providers.unregistered, {
    available: false,
    reason: 'configuration_invalid',
    status: 'not_configured',
    enabled: true,
  })
  assert.equal(catalogStatuses.anthropic.available, true)
  assert.equal(catalogStatuses.unregistered.available, false)
})

test('reports disabled providers with safe catalogue metadata only', async () => {
  const controller = createTestProviderController({
    registry: {
      providers: {
        disabled: {
          adapter: 'disabled',
          displayName: 'Disabled Provider',
          hosting: 'hosted',
          baseUrl: 'https://provider.example/v1',
          credentialEnv: 'DISABLED_PROVIDER_KEY',
          enabled: false,
        },
      },
    },
  })
  const response = createResponse()

  await controller.getProviderAvailability({}, response)

  assert.deepEqual(response.body.providers.disabled, {
    available: false,
    reason: 'disabled',
    status: 'not_configured',
    displayName: 'Disabled Provider',
    hosting: 'hosted',
    enabled: false,
  })
  assert.equal(JSON.stringify(response.body).includes('provider.example'), false)
  assert.equal(JSON.stringify(response.body).includes('DISABLED_PROVIDER_KEY'), false)
})

test('reports local chat and retrieval readiness separately', async () => {
  const controller = createTestProviderController({
    configuredProvider: 'gemini',
    isGeminiReady: () => true,
    isOpenAIReady: () => true,
    isGroqReady: () => false,
    async checkOllama() {
      return {
        available: true,
        reason: null,
        embeddingModelAvailable: true,
      }
    },
    async checkOllamaEmbeddingProfile() {
      return false
    },
  })
  const response = createResponse()

  await controller.getProviderAvailability({}, response)

  assert.deepEqual(response.body.providers.ollama, {
    available: true,
    reason: null,
    status: 'available',
    embeddingModelAvailable: true,
    embeddingProfileAvailable: false,
    embeddingReason: 'embedding_profile_unavailable',
    displayName: 'Ollama',
    hosting: 'local',
    enabled: true,
  })
})

test('exposes validated installed Ollama models only through the public catalogue', async () => {
  let catalogStatuses
  const controller = createTestProviderController({
    configuredProvider: 'ollama',
    async checkOllama() {
      return {
        available: false,
        reason: 'model_not_installed',
        serviceAvailable: true,
        configuredModelAvailable: false,
        installedModels: ['qwen2.5:7b-instruct-q4_K_M'],
        embeddingModelAvailable: false,
      }
    },
    async getModelCatalog({ providerStatuses }) {
      catalogStatuses = providerStatuses
      return []
    },
  })

  const response = createResponse()

  await controller.getProviderAvailability({}, response)

  assert.equal(response.body.providers.ollama.available, true)
  assert.equal(response.body.providers.ollama.reason, null)
  assert.equal('installedModels' in response.body.providers.ollama, false)
  assert.deepEqual(catalogStatuses.ollama.installedModels, [
    'qwen2.5:7b-instruct-q4_K_M',
  ])
})

test('reports Gemini RAG ready without an installed Ollama embedding model', async () => {
  let checkedProfile
  const controller = createTestProviderController({
    configuredProvider: 'ollama',
    isGeminiReady: () => true,
    getRagEmbeddingProviderName: () => 'gemini',
    getRagEmbeddingModelInfo: () => ({
      provider: 'gemini',
      model: 'gemini-embedding-001',
      dimensions: null,
      embeddingModel: null,
    }),
    async checkOllama() {
      return {
        available: true,
        serviceAvailable: true,
        configuredModelAvailable: true,
        installedModels: ['granite4:3b', 'qwen3:4b'],
        embeddingModelAvailable: false,
      }
    },
    async checkOllamaEmbeddingProfile() {
      assert.fail('Ollama profile must not be required for Gemini RAG.')
    },
    async checkRagEmbeddingProfile(profile) {
      checkedProfile = profile
      return true
    },
  })
  const response = createResponse()

  await controller.getProviderAvailability({}, response)

  assert.equal(response.body.providers.ollama.available, true)
  assert.equal(response.body.providers.ollama.embeddingModelAvailable, false)
  assert.deepEqual(response.body.ragEmbedding, {
    provider: 'gemini',
    model: 'gemini-embedding-001',
    dimensions: 3072,
    available: true,
    reason: null,
  })
  assert.deepEqual(checkedProfile, {
    embeddingProvider: 'gemini',
    embeddingModel: 'gemini-embedding-001',
    embeddingProfile: 'gemini:gemini-embedding-001',
    embeddingDimensions: 3072,
  })
})

test('reports Gemini RAG unavailable when its configured profile is not indexed', async () => {
  const controller = createTestProviderController({
    configuredProvider: 'ollama',
    isGeminiReady: () => true,
    getRagEmbeddingProviderName: () => 'gemini',
    getRagEmbeddingModelInfo: () => ({
      provider: 'gemini',
      model: 'gemini-embedding-001',
      dimensions: null,
      embeddingModel: null,
    }),
    async checkOllama() {
      return {
        available: true,
        serviceAvailable: true,
        embeddingModelAvailable: false,
      }
    },
    async checkRagEmbeddingProfile(profile) {
      assert.equal(profile.embeddingProvider, 'gemini')
      assert.equal(profile.embeddingModel, 'gemini-embedding-001')
      assert.equal(profile.embeddingDimensions, 3072)
      return false
    },
  })
  const response = createResponse()

  await controller.getProviderAvailability({}, response)

  assert.deepEqual(response.body.ragEmbedding, {
    provider: 'gemini',
    model: 'gemini-embedding-001',
    dimensions: 3072,
    available: false,
    reason: 'embedding_profile_unavailable',
  })
})

test('reports explicitly configured Ollama embeddings independently of chat readiness', async () => {
  const controller = createTestProviderController({
    configuredProvider: 'ollama',
    getRagEmbeddingProviderName: () => 'ollama',
    getRagEmbeddingModelInfo: () => ({
      provider: 'ollama',
      model: 'nomic-embed-text',
      dimensions: null,
      embeddingModel: null,
    }),
    async checkOllama() {
      return {
        available: true,
        serviceAvailable: true,
        embeddingModelAvailable: true,
      }
    },
    async checkOllamaEmbeddingProfile() {
      return true
    },
    async checkRagEmbeddingProfile(profile) {
      assert.deepEqual(profile, {
        embeddingProvider: 'ollama',
        embeddingModel: 'nomic-embed-text',
        embeddingProfile: null,
        embeddingDimensions: null,
      })
      return true
    },
  })
  const response = createResponse()

  await controller.getProviderAvailability({}, response)

  assert.equal(response.body.providers.ollama.available, true)
  assert.equal(response.body.ragEmbedding.available, true)
  assert.equal(response.body.ragEmbedding.provider, 'ollama')
})

test('reports Groq as unavailable until its explicitly configured RAG profile is indexed', async () => {
  const controller = createTestProviderController({
    configuredProvider: 'gemini',
    isGeminiReady: () => true,
    isOpenAIReady: () => false,
    isGroqReady: () => true,
    getGroqEmbeddingProviderName: () => 'gemini',
    async checkGroqEmbeddingProfile() {
      return {
        available: false,
        reason: 'embedding_profile_unavailable',
      }
    },
    async checkOllama() {
      return { available: false, reason: 'service_unavailable' }
    },
  })
  const response = createResponse()

  await controller.getProviderAvailability({}, response)

  assert.deepEqual(response.body.providers.groq, {
    available: false,
    reason: 'embedding_profile_unavailable',
    status: 'temporarily_unavailable',
    embeddingProfileAvailable: false,
    embeddingReason: 'embedding_profile_unavailable',
    displayName: 'Groq',
    hosting: 'hosted',
    enabled: true,
  })
})

test('reports Groq ready only when its configured RAG profile is indexed', async () => {
  const controller = createTestProviderController({
    configuredProvider: 'groq',
    isGeminiReady: () => true,
    isOpenAIReady: () => false,
    isGroqReady: () => true,
    getGroqEmbeddingProviderName: () => 'gemini',
    async checkGroqEmbeddingProfile() {
      return { available: true }
    },
    async checkOllama() {
      return { available: false, reason: 'service_unavailable' }
    },
  })
  const response = createResponse()

  await controller.getProviderAvailability({}, response)

  assert.deepEqual(response.body.providers.groq, {
    available: true,
    reason: null,
    status: 'configured',
    embeddingProfileAvailable: true,
    embeddingReason: null,
    displayName: 'Groq',
    hosting: 'hosted',
    enabled: true,
  })
})

test('does not report Groq ready when its RAG embedding provider is unconfigured', async () => {
  const controller = createTestProviderController({
    configuredProvider: 'gemini',
    isGeminiReady: () => false,
    isOpenAIReady: () => false,
    isGroqReady: () => true,
    getGroqEmbeddingProviderName: () => 'openai',
    async checkGroqEmbeddingProfile() {
      assert.fail('Readiness must not query an unavailable embedding provider.')
    },
    async checkOllama() {
      return { available: false, reason: 'service_unavailable' }
    },
  })
  const response = createResponse()

  await controller.getProviderAvailability({}, response)

  assert.deepEqual(response.body.providers.groq, {
    available: false,
    reason: 'embedding_provider_not_configured',
    status: 'temporarily_unavailable',
    embeddingProfileAvailable: false,
    embeddingReason: 'embedding_provider_not_configured',
    displayName: 'Groq',
    hosting: 'hosted',
    enabled: true,
  })
})
