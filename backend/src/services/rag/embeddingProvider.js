export class EmbeddingServiceError extends Error {
  constructor(message, code, options) {
    super(message, options)
    this.name = 'EmbeddingServiceError'
    this.code = code
  }
}

export function validateEmbeddingVectors(
  vectors,
  expectedCount,
  expectedDimensions,
) {
  if (!Array.isArray(vectors) || vectors.length !== expectedCount) {
    throw new EmbeddingServiceError(
      'The embedding provider returned an invalid response.',
      'INVALID_EMBEDDING_RESPONSE',
    )
  }

  let dimensions
  for (const vector of vectors) {
    if (
      !Array.isArray(vector) ||
      vector.length === 0 ||
      vector.some((value) => !Number.isFinite(value))
    ) {
      throw new EmbeddingServiceError(
        'The embedding provider returned an invalid vector.',
        'INVALID_EMBEDDING_RESPONSE',
      )
    }

    if (
      dimensions !== undefined &&
      vector.length !== dimensions
    ) {
      throw new EmbeddingServiceError(
        'The embedding provider returned vectors with inconsistent dimensions.',
        'INVALID_EMBEDDING_RESPONSE',
      )
    }
    dimensions = vector.length
  }

  if (
    expectedDimensions !== undefined &&
    dimensions !== expectedDimensions
  ) {
    throw new EmbeddingServiceError(
      'The embedding provider returned an unexpected vector dimension.',
      'EMBEDDING_DIMENSION_MISMATCH',
    )
  }

  return { vectors, dimensions }
}

export function createEmbeddingProvider({
  providerName,
  modelName,
  generateEmbeddings,
  preserveModelIdentifier = false,
}) {
  let dimensions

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
    const vectors = await generateEmbeddings(texts, options)
    const validated = validateEmbeddingVectors(
      vectors,
      texts.length,
      dimensions,
    )
    dimensions = validated.dimensions
    return validated.vectors
  }

  function getModelIdentifier(vectorDimensions = dimensions) {
    const model = `${providerName}:${modelName}`
    if (preserveModelIdentifier || vectorDimensions === undefined) {
      return model
    }
    return `${model}:${vectorDimensions}d`
  }

  return {
    providerName,
    modelName,
    embedTexts,
    embedDocuments(texts, { title } = {}) {
      return embedTexts(texts, { purpose: 'document', title })
    },
    async embedQuery(text) {
      if (typeof text !== 'string' || !text.trim()) {
        throw new EmbeddingServiceError(
          'Embedding input must contain non-empty text.',
          'INVALID_EMBEDDING_INPUT',
        )
      }
      const [values] = await embedTexts([text], { purpose: 'query' })
      return values
    },
    getModelInfo() {
      return {
        provider: providerName,
        model: modelName,
        dimensions: dimensions ?? null,
      }
    },
    getModelIdentifier,
  }
}
