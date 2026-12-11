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

const ANATOMICAL_REGION_PATTERNS = Object.freeze([
  /\b(?:knees?|kneecaps?|patellae?|menisc(?:us|i|al)|acl|pcl|mcl|lcl|tibiofemoral)\b/i,
  /\b(?:shoulders?|rotator cuff|clavicles?|scapulae?)\b/i,
  /\b(?:wrists?|carpals?|scaphoid)\b/i,
  /\b(?:elbows?|ulnae?|olecranon)\b/i,
  /\b(?:hips?|pelvis|pelvic|acetabul(?:um|ar))\b/i,
  /\b(?:ankles?|malleol(?:us|i)|achilles)\b/i,
  /\b(?:feet|foot|toes?|heels?|plantar)\b/i,
  /\b(?:hands?|fingers?|thumbs?|phalanges)\b/i,
  /\b(?:backs?|spines?|vertebrae?|lumbar|thoracic)\b/i,
  /\b(?:necks?|cervical)\b/i,
  /\b(?:arms?|upper arms?|forearms?)\b/i,
  /\b(?:legs?|lower legs?|thighs?|calves?|shins?)\b/i,
  /\b(?:jaws?|temporomandibular|tmj)\b/i,
  /\b(?:ribs?|sternum|chest wall)\b/i,
  /\b(?:sacrum|sacral|coccyx|tailbone|buttocks?)\b/i,
])

export function hasAnatomicalRegion(query) {
  return ANATOMICAL_REGION_PATTERNS.some((pattern) => pattern.test(query))
}

function filterAnatomicallyRelevantChunks(query, chunks) {
  const queryRegions = ANATOMICAL_REGION_PATTERNS.filter((pattern) =>
    pattern.test(query),
  )
  if (queryRegions.length === 0) {
    return chunks
  }

  return chunks.filter((chunk) => {
    const referenceText = [
      chunk?.document_title,
      chunk?.filename,
      chunk?.page_or_section,
      chunk?.chunk_content,
    ]
      .filter((value) => typeof value === 'string')
      .join('\n')
    const referenceRegions = ANATOMICAL_REGION_PATTERNS.filter((pattern) =>
      pattern.test(referenceText),
    )
    return (
      referenceRegions.length === 0 ||
      queryRegions.some((pattern) => pattern.test(referenceText))
    )
  })
}

function getChunkTokens(chunk) {
  if (typeof chunk?.chunk_content !== 'string') {
    return []
  }
  return (
    chunk.chunk_content.match(/[\p{L}\p{N}]+/gu)?.map((token) =>
      token.toLowerCase(),
    ) ?? []
  )
}

function getChunkShingles(tokens) {
  if (tokens.length < 5) {
    return null
  }

  const shingles = new Set()
  for (let index = 0; index <= tokens.length - 5; index += 1) {
    shingles.add(tokens.slice(index, index + 5).join(' '))
  }
  return shingles
}

function areNearDuplicateChunks(left, right) {
  const leftTokens = getChunkTokens(left)
  const rightTokens = getChunkTokens(right)
  if (leftTokens.length === 0 || rightTokens.length === 0) {
    return false
  }
  if (leftTokens.join(' ') === rightTokens.join(' ')) {
    return true
  }

  const leftShingles = getChunkShingles(leftTokens)
  const rightShingles = getChunkShingles(rightTokens)
  if (!leftShingles || !rightShingles) {
    return false
  }

  const smallerSetSize = Math.min(leftShingles.size, rightShingles.size)
  let sharedShingles = 0
  for (const shingle of leftShingles) {
    if (rightShingles.has(shingle)) {
      sharedShingles += 1
    }
  }
  return sharedShingles / smallerSetSize >= 0.8
}

function getChunkSourceKey(chunk) {
  for (const field of ['document_id', 'source_url', 'document_title']) {
    const value = chunk?.[field]
    if (typeof value === 'string' && value.trim()) {
      return `${field}:${value.trim().toLowerCase()}`
    }
  }
  return null
}

function deduplicateChunks(chunks) {
  const uniqueChunks = []
  for (const chunk of chunks) {
    const sourceKey = getChunkSourceKey(chunk)
    const isDuplicate = uniqueChunks.some((existingChunk) => {
      const existingSourceKey = getChunkSourceKey(existingChunk)
      return (
        (!sourceKey || !existingSourceKey || sourceKey === existingSourceKey) &&
        areNearDuplicateChunks(existingChunk, chunk)
      )
    })
    if (!isDuplicate) {
      uniqueChunks.push(chunk)
    }
  }
  return uniqueChunks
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
          const searchLimit = Math.max(limit, Math.min(limit * 3, 20))
          const chunks = await repository.searchRelevantChunks({
            embedding: queryEmbedding.values,
            embeddingProvider: queryEmbedding.provider,
            embeddingModel: queryEmbedding.modelName,
            embeddingProfile: queryEmbedding.model,
            embeddingDimensions: queryEmbedding.dimensions,
            limit: searchLimit,
            maxCosineDistance,
          })
          return deduplicateChunks(
            filterAnatomicallyRelevantChunks(query, chunks),
          ).slice(0, limit)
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
