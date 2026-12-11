import {
  createEmbeddingProvider,
  EmbeddingServiceError,
  validateEmbeddingVectors,
} from './embeddingProvider.js'
import { createGeminiEmbeddingProvider } from './geminiEmbeddingProvider.js'
import { createOpenAIEmbeddingProvider } from './openaiEmbeddingProvider.js'
import { createOllamaEmbeddingProvider } from './ollamaEmbeddingProvider.js'

export {
  createEmbeddingProvider,
  createGeminiEmbeddingProvider,
  createOpenAIEmbeddingProvider,
  createOllamaEmbeddingProvider,
  EmbeddingServiceError,
}

const EMBEDDING_PROVIDER_FACTORIES = Object.freeze({
  gemini: createGeminiEmbeddingProvider,
  openai: createOpenAIEmbeddingProvider,
  ollama: createOllamaEmbeddingProvider,
})

export const SUPPORTED_EMBEDDING_PROVIDER_NAMES = Object.freeze(
  Object.keys(EMBEDDING_PROVIDER_FACTORIES),
)

export function getConfiguredEmbeddingProviderName(
  chatProviderName = process.env.LLM_PROVIDER?.trim() || 'gemini',
) {
  const explicitlyConfigured = process.env.RAG_EMBEDDING_PROVIDER?.trim()
  if (explicitlyConfigured) {
    return explicitlyConfigured.toLowerCase()
  }

  const chatProvider =
    typeof chatProviderName === 'string'
      ? chatProviderName.trim().toLowerCase()
      : ''
  return chatProvider === 'groq' ? '' : chatProvider
}

export function getConfiguredRagEmbeddingProviderName(
  chatProviderName = process.env.LLM_PROVIDER?.trim() || 'gemini',
) {
  const chatProvider =
    typeof chatProviderName === 'string'
      ? chatProviderName.trim().toLowerCase()
      : ''
  return getConfiguredEmbeddingProviderName(
    chatProvider === 'openrouter' ? 'gemini' : chatProvider,
  )
}

function createDefaultEmbeddingProviders() {
  const providers = {}
  for (const [name, createProvider] of Object.entries(
    EMBEDDING_PROVIDER_FACTORIES,
  )) {
    providers[name] = createProvider()
  }
  return providers
}

function getEmbeddingModelIdentifier(providerName, provider, dimensions) {
  if (typeof provider.getModelIdentifier === 'function') {
    return provider.getModelIdentifier(dimensions)
  }
  const modelName =
    typeof provider.modelName === 'string' && provider.modelName.trim()
      ? provider.modelName.trim()
      : providerName
  const model = `${providerName}:${modelName}`
  return providerName === 'gemini' ? model : `${model}:${dimensions}d`
}

export function createEmbeddingService({
  providerName = process.env.LLM_PROVIDER?.trim() || 'gemini',
  providers = createDefaultEmbeddingProviders(),
  batchSize = Number.parseInt(process.env.RAG_EMBEDDING_BATCH_SIZE || '32', 10),
} = {}) {
  const chatProviderName =
    typeof providerName === 'string' ? providerName.trim().toLowerCase() : ''
  const name = getConfiguredEmbeddingProviderName(chatProviderName)
  const provider = providers[name]
  const missingGroqEmbeddingProvider =
    chatProviderName === 'groq' &&
    !process.env.RAG_EMBEDDING_PROVIDER?.trim()
  let dimensions = provider?.getModelInfo?.().dimensions ?? null

  function requireProvider() {
    if (!provider || typeof provider.embedTexts !== 'function') {
      throw new EmbeddingServiceError(
        missingGroqEmbeddingProvider
          ? 'Groq chat requires an explicitly configured RAG_EMBEDDING_PROVIDER.'
          : `Embedding provider "${name || providerName}" is not configured.`,
        missingGroqEmbeddingProvider
          ? 'GROQ_EMBEDDING_PROVIDER_NOT_CONFIGURED'
          : 'EMBEDDING_PROVIDER_UNAVAILABLE',
      )
    }
  }

  function getModelInfo() {
    const providerInfo = provider?.getModelInfo?.()
    const reportedDimensions = dimensions ?? providerInfo?.dimensions ?? null
    return {
      provider: provider ? name : null,
      model:
        typeof provider?.modelName === 'string'
          ? provider.modelName
          : providerInfo?.model ?? null,
      dimensions: reportedDimensions,
      embeddingModel:
        !provider || reportedDimensions === null
          ? null
          : getEmbeddingModelIdentifier(name, provider, reportedDimensions),
    }
  }

  async function embedTexts(texts, options = {}) {
    if (
      !Array.isArray(texts) ||
      texts.length === 0 ||
      texts.some((text) => typeof text !== 'string' || !text.trim())
    ) {
      throw new EmbeddingServiceError(
        'Embedding input must contain non-empty text.',
        'INVALID_EMBEDDING_INPUT',
      )
    }
    if (!Number.isInteger(batchSize) || batchSize < 1) {
      throw new EmbeddingServiceError(
        'Embedding batch size must be a positive integer.',
        'INVALID_EMBEDDING_CONFIGURATION',
      )
    }

    requireProvider()
    if (
      options.purpose !== undefined &&
      !['document', 'query'].includes(options.purpose)
    ) {
      throw new EmbeddingServiceError(
        'Embedding purpose must be "document" or "query".',
        'INVALID_EMBEDDING_INPUT',
      )
    }

    const allVectors = []
    try {
      for (let offset = 0; offset < texts.length; offset += batchSize) {
        const batch = texts.slice(offset, offset + batchSize)
        const vectors = await provider.embedTexts(batch, options)
        const validated = validateEmbeddingVectors(vectors, batch.length)
        if (dimensions !== null && validated.dimensions !== dimensions) {
          throw new EmbeddingServiceError(
            'The embedding provider returned an unexpected vector dimension.',
            'EMBEDDING_DIMENSION_MISMATCH',
          )
        }
        dimensions = validated.dimensions
        allVectors.push(...validated.vectors)
      }
    } catch (error) {
      if (error instanceof EmbeddingServiceError) {
        throw error
      }
      throw new EmbeddingServiceError(
        'The embedding provider could not process the text.',
        'EMBEDDING_REQUEST_FAILED',
        { cause: error },
      )
    }

    const info = getModelInfo()
    return {
      model: info.embeddingModel,
      provider: info.provider,
      modelName: info.model,
      dimensions: info.dimensions,
      embeddings: validateEmbeddingVectors(
        allVectors,
        texts.length,
        info.dimensions,
      ).vectors,
    }
  }

  return {
    providerName: provider ? name : null,
    embedTexts,
    embedDocuments(texts, { title } = {}) {
      return embedTexts(texts, { purpose: 'document', title })
    },
    async embedQuery(text) {
      const result = await embedTexts([text], { purpose: 'query' })
      return {
        model: result.model,
        provider: result.provider,
        modelName: result.modelName,
        dimensions: result.dimensions,
        values: result.embeddings[0],
      }
    },
    async embedText(text, options = {}) {
      const result = await embedTexts([text], options)
      return {
        model: result.model,
        provider: result.provider,
        modelName: result.modelName,
        dimensions: result.dimensions,
        values: result.embeddings[0],
      }
    },
    getModelInfo,
  }
}

export const embeddingService = createEmbeddingService()
