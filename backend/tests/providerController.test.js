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

test('reports provider availability without exposing model or endpoint details', async () => {
  const controller = createProviderController({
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
  assert.deepEqual(response.body, {
    configuredProvider: 'ollama',
    supportsRequestSelection: true,
    providers: {
      gemini: {
        available: true,
        reason: null,
        status: 'configured',
      },
      openai: {
        available: true,
        reason: null,
        status: 'configured',
      },
      groq: {
        available: false,
        reason: 'not_configured',
        status: 'not_configured',
        embeddingProfileAvailable: false,
        embeddingReason: 'embedding_provider_not_configured',
      },
      ollama: {
        available: false,
        reason: 'model_not_installed',
        status: 'temporarily_unavailable',
        embeddingModelAvailable: false,
        embeddingProfileAvailable: false,
        embeddingReason: 'embedding_model_not_installed',
      },
    },
  })
})

test('handles availability-check failures without blocking the endpoint', async () => {
  const controller = createProviderController({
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
      },
      openai: {
        available: false,
        reason: 'not_configured',
        status: 'not_configured',
      },
      groq: {
        available: false,
        reason: 'not_configured',
        status: 'not_configured',
        embeddingProfileAvailable: false,
        embeddingReason: 'embedding_provider_not_configured',
      },
      ollama: {
        available: false,
        reason: 'service_unavailable',
        status: 'temporarily_unavailable',
        embeddingModelAvailable: false,
        embeddingProfileAvailable: false,
        embeddingReason: 'service_unavailable',
      },
    },
  })
  assert.equal(JSON.stringify(response.body).includes('private'), false)
})

test('reports local chat and retrieval readiness separately', async () => {
  const controller = createProviderController({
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
  })
})

test('reports Groq as unavailable until its explicitly configured RAG profile is indexed', async () => {
  const controller = createProviderController({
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
  })
})

test('reports Groq ready only when its configured RAG profile is indexed', async () => {
  const controller = createProviderController({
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
  })
})

test('does not report Groq ready when its RAG embedding provider is unconfigured', async () => {
  const controller = createProviderController({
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
  })
})
