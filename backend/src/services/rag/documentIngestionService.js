import knowledgeRepository from '../../repositories/knowledgeRepository.js'
import { chunkSegments } from './chunker.js'
import { embeddingService } from './embeddingService.js'
import { extractDocument } from './documentExtractor.js'

export class DocumentIngestionError extends Error {
  constructor(message, code, options) {
    super(message, options)
    this.name = 'DocumentIngestionError'
    this.code = code
  }
}

function readIntegerSetting(name, fallback) {
  const raw = process.env[name]
  if (raw === undefined || raw.trim() === '') {
    return fallback
  }

  const parsed = Number(raw)
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new RangeError(`${name} must be a non-negative integer.`)
  }
  return parsed
}

export function createDocumentIngestionService({
  repository = knowledgeRepository,
  embeddings = embeddingService,
  extractor = extractDocument,
  chunkSize = readIntegerSetting('RAG_CHUNK_SIZE', 1200),
  overlap = readIntegerSetting('RAG_CHUNK_OVERLAP', 150),
} = {}) {
  return {
    async ingestDocument(filePath, metadata = {}) {
      const document = await extractor(filePath, {
        sourceUrl: metadata.sourceUrl,
      })

      const chunks = chunkSegments(document.segments, { chunkSize, overlap })
      if (chunks.length === 0) {
        throw new DocumentIngestionError(
          'The document contains no text that can be indexed.',
          'EMPTY_DOCUMENT',
        )
      }

      const activeModel = embeddings.getModelInfo()
      if (
        typeof activeModel?.provider !== 'string' ||
        typeof activeModel?.model !== 'string'
      ) {
        throw new DocumentIngestionError(
          'The configured embedding profile is unavailable.',
          'EMBEDDING_PROFILE_UNAVAILABLE',
        )
      }

      async function embedChunks(chunksToEmbed, title) {
        const embedded = await embeddings.embedDocuments(
          chunksToEmbed.map((chunk) => chunk.chunk_content ?? chunk.content),
          { title },
        )
        if (
          !embedded ||
          !Array.isArray(embedded.embeddings) ||
          embedded.embeddings.length !== chunksToEmbed.length ||
          embedded.provider !== activeModel.provider ||
          embedded.modelName !== activeModel.model ||
          typeof embedded.model !== 'string' ||
          !Number.isInteger(embedded.dimensions) ||
          embedded.dimensions < 1 ||
          embedded.embeddings.some(
            (vector) =>
              !Array.isArray(vector) ||
              vector.length !== embedded.dimensions ||
              vector.some((value) => !Number.isFinite(value)),
          )
        ) {
          throw new DocumentIngestionError(
            'The embedding provider returned an incomplete or incompatible document index.',
            'INVALID_EMBEDDING_RESPONSE',
          )
        }

        return {
          embeddingProfile: {
            embeddingProvider: embedded.provider,
            embeddingModel: embedded.modelName,
            embeddingProfile: embedded.model,
            embeddingDimensions: embedded.dimensions,
          },
          embeddings: embedded.embeddings,
        }
      }

      async function indexMissingChunks(existing) {
        const missing = await repository.findChunksMissingEmbeddingProfile({
          documentId: existing.document_id,
          embeddingProvider: activeModel.provider,
          embeddingModel: activeModel.model,
        })
        if (missing.length === 0) {
          return 0
        }

        const indexed = await embedChunks(missing, existing.title || document.title)
        return repository.storeChunkEmbeddings({
          embeddingProfile: indexed.embeddingProfile,
          chunks: missing.map((chunk, index) => ({
            chunkId: chunk.chunk_id,
            embedding: indexed.embeddings[index],
          })),
        })
      }

      const existing = await repository.findDocumentBySource(document.sourceUrl)
      if (existing) {
        const chunkCount = await indexMissingChunks(existing)
        return {
          documentId: existing.document_id,
          title: existing.title,
          filename: document.filename,
          sourceUrl: document.sourceUrl,
          duplicate: true,
          chunkCount,
        }
      }

      const indexed = await embedChunks(chunks, document.title)

      const chunksToStore = chunks.map((chunk, index) => ({
        chunkIndex: index,
        pageOrSection: chunk.pageOrSection,
        content: chunk.content,
        embedding: indexed.embeddings[index],
      }))
      const stored = await repository.storeDocument({
        document: {
          title: document.title,
          documentType: document.documentType,
          sourceUrl: document.sourceUrl,
          publisher: metadata.publisher ?? document.publisher,
          publicationDate:
            metadata.publicationDate ?? document.publicationDate,
          documentVersion:
            metadata.documentVersion ?? document.documentVersion,
        },
        chunks: chunksToStore,
        embeddingProfile: indexed.embeddingProfile,
      })

      if (stored.duplicate) {
        const chunkCount = await indexMissingChunks(stored)
        return {
          documentId: stored.document_id,
          title: stored.title,
          filename: document.filename,
          sourceUrl: stored.source_url,
          duplicate: true,
          chunkCount,
        }
      }

      return {
        documentId: stored.document_id,
        title: stored.title,
        filename: document.filename,
        sourceUrl: stored.source_url,
        duplicate: stored.duplicate,
        chunkCount: stored.chunkCount,
      }
    },
  }
}

export const documentIngestionService = createDocumentIngestionService()
