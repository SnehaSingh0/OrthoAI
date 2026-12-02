import knowledgeRepository from '../../repositories/knowledgeRepository.js'
import { embeddingService } from './embeddingService.js'
import { RAGServiceError } from './ragError.js'

function parsePositiveInteger(value, fallback) {
  const parsed = Number.parseInt(value, 10)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback
}

function parseDistance(value, fallback) {
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= 2
    ? parsed
    : fallback
}

export function createRetrievalService({
  repository = knowledgeRepository,
  embeddings = embeddingService,
  limit = parsePositiveInteger(process.env.RAG_TOP_K, 5),
  maxCosineDistance = parseDistance(
    process.env.RAG_MAX_COSINE_DISTANCE,
    0.45,
  ),
  onTiming = () => {},
} = {}) {
  return {
    async retrieveRelevantChunks(query) {
      if (typeof query !== 'string' || !query.trim()) {
        return []
      }

      try {
        const embeddingStartedAt = performance.now()
        let queryEmbedding
        try {
          queryEmbedding = await embeddings.embedQuery(query)
        } finally {
          onTiming('query_embedding', performance.now() - embeddingStartedAt)
        }

        const searchStartedAt = performance.now()
        try {
          return await repository.searchRelevantChunks({
            embedding: queryEmbedding.values,
            embeddingProvider: queryEmbedding.provider,
            embeddingModel: queryEmbedding.modelName,
            embeddingProfile: queryEmbedding.model,
            embeddingDimensions: queryEmbedding.dimensions,
            limit,
            maxCosineDistance,
          })
        } finally {
          onTiming('vector_search', performance.now() - searchStartedAt)
        }
      } catch (error) {
        if (error instanceof RAGServiceError) {
          throw error
        }
        throw new RAGServiceError(
          'Knowledge retrieval could not be completed.',
          'RAG_RETRIEVAL_FAILED',
          { cause: error },
        )
      }
    },
  }
}

export const retrievalService = createRetrievalService()
