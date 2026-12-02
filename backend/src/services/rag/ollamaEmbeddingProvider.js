import {
  createEmbeddingProvider,
  EmbeddingServiceError,
} from './embeddingProvider.js'

export const DEFAULT_OLLAMA_EMBEDDING_MODEL = 'nomic-embed-text'
const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434'
const DEFAULT_OLLAMA_TIMEOUT_MS = 120000

export function getConfiguredOllamaEmbeddingModel() {
  return (
    process.env.OLLAMA_EMBEDDING_MODEL?.trim() ||
    DEFAULT_OLLAMA_EMBEDDING_MODEL
  )
}

function getLocalOllamaEndpoint(baseUrl) {
  let url
  try {
    url = new URL(baseUrl)
  } catch (error) {
    throw new EmbeddingServiceError(
      'Ollama embedding configuration is invalid.',
      'OLLAMA_EMBEDDING_CONFIGURATION_INVALID',
      { cause: error },
    )
  }

  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1', '::1'].includes(hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new EmbeddingServiceError(
      'Ollama embeddings must use a loopback service URL.',
      'OLLAMA_EMBEDDING_CONFIGURATION_INVALID',
    )
  }

  return `${url.origin.replace(/\/+$/, '')}/api/embed`
}

function isMissingModel(status, message) {
  return (
    status === 404 ||
    /model.{0,30}(not found|does not exist)|pull.{0,20}model/i.test(message)
  )
}

export function createOllamaEmbeddingProvider({
  fetchImpl = globalThis.fetch,
  getBaseUrl = () =>
    process.env.OLLAMA_BASE_URL?.trim() || DEFAULT_OLLAMA_BASE_URL,
  getModelName = getConfiguredOllamaEmbeddingModel,
  timeoutMs = Number.parseInt(
    process.env.OLLAMA_TIMEOUT_MS || String(DEFAULT_OLLAMA_TIMEOUT_MS),
    10,
  ),
} = {}) {
  const modelName = getModelName()

  return createEmbeddingProvider({
    providerName: 'ollama',
    modelName,
    async generateEmbeddings(texts) {
      if (typeof modelName !== 'string' || !modelName.trim()) {
        throw new EmbeddingServiceError(
          'The Ollama embedding model is not configured.',
          'OLLAMA_EMBEDDING_MODEL_NOT_CONFIGURED',
        )
      }
      if (!Number.isInteger(timeoutMs) || timeoutMs < 1) {
        throw new EmbeddingServiceError(
          'Ollama embedding timeout configuration is invalid.',
          'OLLAMA_EMBEDDING_CONFIGURATION_INVALID',
        )
      }
      if (typeof fetchImpl !== 'function') {
        throw new EmbeddingServiceError(
          'The local Ollama embedding service is unavailable.',
          'OLLAMA_EMBEDDING_UNAVAILABLE',
        )
      }

      const endpoint = getLocalOllamaEndpoint(getBaseUrl())
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), timeoutMs)

      try {
        const response = await fetchImpl(endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            model: modelName.trim(),
            input: texts,
          }),
          signal: controller.signal,
        })

        let payload
        try {
          payload = await response.json()
        } catch (error) {
          throw new EmbeddingServiceError(
            'Ollama returned an invalid embedding response.',
            'INVALID_EMBEDDING_RESPONSE',
            { cause: error },
          )
        }

        if (!response.ok) {
          const providerMessage =
            typeof payload?.error === 'string' ? payload.error : ''
          if (isMissingModel(response.status, providerMessage)) {
            throw new EmbeddingServiceError(
              'The configured Ollama embedding model is not available locally.',
              'OLLAMA_EMBEDDING_MODEL_NOT_FOUND',
            )
          }
          throw new EmbeddingServiceError(
            'Ollama could not generate embeddings.',
            'OLLAMA_EMBEDDING_REQUEST_FAILED',
          )
        }

        return payload?.embeddings
      } catch (error) {
        if (error instanceof EmbeddingServiceError) {
          throw error
        }
        if (controller.signal.aborted || error?.name === 'AbortError') {
          throw new EmbeddingServiceError(
            'Ollama embedding generation timed out.',
            'OLLAMA_EMBEDDING_TIMEOUT',
            { cause: error },
          )
        }
        throw new EmbeddingServiceError(
          'The local Ollama embedding service is unavailable.',
          'OLLAMA_EMBEDDING_UNAVAILABLE',
          { cause: error },
        )
      } finally {
        clearTimeout(timeout)
      }
    },
  })
}
