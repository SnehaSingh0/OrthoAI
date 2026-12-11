import assert from 'node:assert/strict'
import test from 'node:test'
import { getRagReadinessWarning } from '../src/services/ragReadiness.js'
import { createProviderApi } from '../src/services/providerApi.js'

test('does not warn when Gemini RAG is ready for an Ollama chat provider', () => {
  const warning = getRagReadinessWarning({
    provider: 'gemini',
    model: 'gemini-embedding-001',
    dimensions: 3072,
    available: true,
    reason: null,
  })

  assert.equal(warning, null)
})

test('warns for a missing indexed Gemini profile with its actual reason', () => {
  const warning = getRagReadinessWarning({
    provider: 'gemini',
    model: 'gemini-embedding-001',
    dimensions: 3072,
    available: false,
    reason: 'embedding_profile_unavailable',
  })

  assert.equal(
    warning,
    'Orthopedic retrieval is unavailable: Gemini embeddings (gemini-embedding-001); no matching indexed embedding profile exists.',
  )
})

test('warns for explicitly configured Ollama embeddings only when their RAG profile is unavailable', () => {
  const warning = getRagReadinessWarning({
    provider: 'ollama',
    model: 'nomic-embed-text',
    dimensions: 768,
    available: false,
    reason: 'embedding_profile_unavailable',
  })

  assert.match(warning, /^Orthopedic retrieval is unavailable: Ollama embeddings/)
})

test('sanitizes and preserves independent RAG readiness in provider API responses', async () => {
  const api = createProviderApi({
    baseUrl: 'https://backend.example',
    async fetchRequest() {
      return {
        ok: true,
        async json() {
          return {
            configuredProvider: 'ollama',
            providers: {
              ollama: { available: true },
            },
            ragEmbedding: {
              provider: 'gemini',
              model: 'gemini-embedding-001',
              dimensions: 3072,
              available: false,
              reason: 'embedding_profile_unavailable',
              apiKey: 'must-not-be-exposed',
              endpoint: 'private-endpoint',
            },
          }
        },
      }
    },
  })

  const result = await api.fetchProviderAvailability()

  assert.deepEqual(result.ragEmbedding, {
    provider: 'gemini',
    model: 'gemini-embedding-001',
    dimensions: 3072,
    available: false,
    reason: 'embedding_profile_unavailable',
  })
  assert.equal(result.providers.ollama.available, true)
  assert.equal(JSON.stringify(result).includes('must-not-be-exposed'), false)
  assert.equal(JSON.stringify(result).includes('private-endpoint'), false)
})
