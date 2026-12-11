import path from 'node:path'
import pool from '../db/pool.js'
import { RAGServiceError } from '../services/rag/ragError.js'

function toVectorLiteral(values) {
  if (
    !Array.isArray(values) ||
    values.length === 0 ||
    values.some((value) => !Number.isFinite(value))
  ) {
    throw new TypeError('A pgvector value must contain finite numbers.')
  }
  return `[${values.join(',')}]`
}

function filenameFromSource(sourceUrl) {
  try {
    const url = new URL(sourceUrl)
    const lastPathSegment =
      url.protocol === 'local-file:' ? url.pathname : url.pathname
    const filename = path.posix.basename(decodeURIComponent(lastPathSegment))
    return filename && filename !== '/' ? filename : null
  } catch {
    return null
  }
}

function validateEmbeddingProfile(profile, embedding) {
  if (
    !profile ||
    typeof profile.embeddingProvider !== 'string' ||
    !profile.embeddingProvider.trim() ||
    typeof profile.embeddingModel !== 'string' ||
    !profile.embeddingModel.trim() ||
    typeof profile.embeddingProfile !== 'string' ||
    !profile.embeddingProfile.trim() ||
    !Number.isInteger(profile.embeddingDimensions) ||
    profile.embeddingDimensions < 1 ||
    !Array.isArray(embedding) ||
    embedding.length !== profile.embeddingDimensions
  ) {
    throw new RAGServiceError(
      'The embedding profile metadata is invalid.',
      'RAG_EMBEDDING_PROFILE_INVALID',
    )
  }
}

async function insertChunkEmbedding(client, chunkId, embedding, profile) {
  validateEmbeddingProfile(profile, embedding)
  const vector = toVectorLiteral(embedding)
  const inserted = await client.query(
    `
      INSERT INTO chunk_embeddings (
        chunk_id,
        embedding_provider,
        embedding_model,
        embedding_profile,
        embedding_dimensions,
        embedding
      )
      VALUES ($1, $2, $3, $4, $5, $6::vector)
      ON CONFLICT (chunk_id, embedding_profile) DO NOTHING
      RETURNING chunk_id
    `,
    [
      chunkId,
      profile.embeddingProvider,
      profile.embeddingModel,
      profile.embeddingProfile,
      profile.embeddingDimensions,
      vector,
    ],
  )
  if ((inserted.rowCount ?? inserted.rows.length) > 0) {
    return 1
  }

  const existing = await client.query(
    `
      SELECT embedding_provider, embedding_model, embedding_dimensions
      FROM chunk_embeddings
      WHERE chunk_id = $1 AND embedding_profile = $2
    `,
    [chunkId, profile.embeddingProfile],
  )
  const row = existing.rows[0]
  if (
    !row ||
    row.embedding_provider !== profile.embeddingProvider ||
    row.embedding_model !== profile.embeddingModel ||
    row.embedding_dimensions !== profile.embeddingDimensions
  ) {
    throw new RAGServiceError(
      'The stored embedding profile conflicts with the configured profile.',
      'RAG_EMBEDDING_PROFILE_CONFLICT',
    )
  }
  return 0
}

async function withTransaction(database, operation) {
  const client = await database.connect()
  let transactionStarted = false

  try {
    await client.query('BEGIN')
    transactionStarted = true
    const result = await operation(client)
    await client.query('COMMIT')
    transactionStarted = false
    return result
  } catch (error) {
    if (transactionStarted) {
      try {
        await client.query('ROLLBACK')
      } catch {
        console.error('Failed to roll back the knowledge repository transaction.')
      }
    }
    throw error
  } finally {
    client.release()
  }
}

export function createKnowledgeRepository(database = pool) {
  return {
    async findDocumentBySource(sourceUrl) {
      const result = await database.query(
        `
          SELECT document_id, title, source_url
          FROM knowledge_documents
          WHERE source_url = $1
          LIMIT 1
        `,
        [sourceUrl],
      )
      return result.rows[0] ?? null
    },

    async findChunksMissingEmbeddingProfile({
      documentId,
      embeddingProvider,
      embeddingModel,
    }) {
      const result = await database.query(
        `
          SELECT
            dc.chunk_id,
            dc.chunk_index,
            dc.page_or_section,
            dc.chunk_content
          FROM document_chunks dc
          WHERE dc.document_id = $1
            AND NOT EXISTS (
              SELECT 1
              FROM chunk_embeddings ce
              WHERE ce.chunk_id = dc.chunk_id
                AND ce.embedding_provider = $2
                AND ce.embedding_model = $3
            )
          ORDER BY dc.chunk_index
        `,
        [documentId, embeddingProvider, embeddingModel],
      )
      return result.rows
    },

    async storeChunkEmbeddings({ chunks, embeddingProfile }) {
      if (!Array.isArray(chunks)) {
        throw new TypeError('Embedding chunks must be an array.')
      }
      if (chunks.length === 0) {
        return 0
      }

      return withTransaction(database, async (client) => {
        let insertedCount = 0
        for (const chunk of chunks) {
          insertedCount += await insertChunkEmbedding(
            client,
            chunk.chunkId,
            chunk.embedding,
            embeddingProfile,
          )
        }
        return insertedCount
      })
    },

    async storeDocument({ document, chunks, embeddingProfile }) {
      return withTransaction(database, async (client) => {
        await client.query(
          'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))',
          [document.sourceUrl],
        )

        const existing = await client.query(
          `
            SELECT document_id, title, source_url
            FROM knowledge_documents
            WHERE source_url = $1
            LIMIT 1
          `,
          [document.sourceUrl],
        )
        if (existing.rows.length > 0) {
          return {
            ...existing.rows[0],
            duplicate: true,
            chunkCount: 0,
          }
        }

        const insertedDocument = await client.query(
          `
            INSERT INTO knowledge_documents (
              title,
              document_type,
              source_url,
              publisher,
              publication_date,
              document_version
            )
            VALUES ($1, $2, $3, $4, $5, $6)
            RETURNING document_id, title, source_url
          `,
          [
            document.title,
            document.documentType,
            document.sourceUrl,
            document.publisher ?? null,
            document.publicationDate ?? null,
            document.documentVersion ?? null,
          ],
        )
        const storedDocument = insertedDocument.rows[0]

        for (const chunk of chunks) {
          const insertedChunk = await client.query(
            `
              INSERT INTO document_chunks (
                document_id,
                chunk_index,
                page_or_section,
                chunk_content
              )
              VALUES ($1, $2, $3, $4)
              RETURNING chunk_id
            `,
            [
              storedDocument.document_id,
              chunk.chunkIndex,
              chunk.pageOrSection,
              chunk.content,
            ],
          )
          await insertChunkEmbedding(
            client,
            insertedChunk.rows[0].chunk_id,
            chunk.embedding,
            embeddingProfile,
          )
        }

        return {
          ...storedDocument,
          duplicate: false,
          chunkCount: chunks.length,
        }
      })
    },

    async hasEmbeddingProfile({ embeddingProvider, embeddingModel }) {
      const result = await database.query(
        `
          SELECT EXISTS (
            SELECT 1
            FROM chunk_embeddings
            WHERE embedding_provider = $1
              AND embedding_model = $2
          ) AS available
        `,
        [embeddingProvider, embeddingModel],
      )
      return result.rows[0]?.available === true
    },

    async hasCompatibleEmbeddingProfile({
      embeddingProvider,
      embeddingModel,
      embeddingProfile = null,
      embeddingDimensions = null,
    }) {
      const result = await database.query(
        `
          SELECT EXISTS (
            SELECT 1
            FROM chunk_embeddings
            WHERE embedding_provider = $1
              AND embedding_model = $2
              AND ($3::text IS NULL OR embedding_profile = $3)
              AND ($4::integer IS NULL OR embedding_dimensions = $4)
              AND embedding_dimensions > 0
              AND vector_dims(embedding) = embedding_dimensions
          ) AS available
        `,
        [
          embeddingProvider,
          embeddingModel,
          embeddingProfile,
          embeddingDimensions,
        ],
      )
      return result.rows[0]?.available === true
    },

    async searchRelevantChunks({
      embedding,
      embeddingProvider,
      embeddingModel,
      embeddingProfile,
      embeddingDimensions,
      limit,
      maxCosineDistance,
    }) {
      validateEmbeddingProfile(
        {
          embeddingProvider,
          embeddingModel,
          embeddingProfile,
          embeddingDimensions,
        },
        embedding,
      )
      const vector = toVectorLiteral(embedding)
      const compatibleProfile = await database.query(
        `
          SELECT EXISTS (
            SELECT 1
            FROM chunk_embeddings
            WHERE embedding_profile = $1
              AND embedding_provider = $2
              AND embedding_model = $3
              AND embedding_dimensions = $4
              AND vector_dims(embedding) = $4
          ) AS available
        `,
        [
          embeddingProfile,
          embeddingProvider,
          embeddingModel,
          embeddingDimensions,
        ],
      )
      if (!compatibleProfile.rows[0]?.available) {
        throw new RAGServiceError(
          'No compatible embeddings are indexed for the configured provider.',
          'RAG_EMBEDDING_PROFILE_UNAVAILABLE',
        )
      }

      const result = await database.query(
        `
          WITH compatible_embeddings AS MATERIALIZED (
            SELECT chunk_id, embedding
            FROM chunk_embeddings
            WHERE embedding_profile = $1
              AND embedding_provider = $2
              AND embedding_model = $3
              AND embedding_dimensions = $4
              AND vector_dims(embedding) = $4
          )
          SELECT
            dc.chunk_id,
            dc.document_id,
            dc.chunk_index,
            dc.page_or_section,
            dc.chunk_content,
            kd.title AS document_title,
            kd.document_type,
            kd.source_url,
            kd.publisher,
            kd.publication_date,
            kd.document_version,
            (ce.embedding <=> $5::vector) AS cosine_distance
          FROM compatible_embeddings ce
          JOIN document_chunks dc ON dc.chunk_id = ce.chunk_id
          JOIN knowledge_documents kd ON kd.document_id = dc.document_id
          WHERE (ce.embedding <=> $5::vector) <= $6
          ORDER BY ce.embedding <=> $5::vector ASC, dc.chunk_id ASC
          LIMIT $7
        `,
        [
          embeddingProfile,
          embeddingProvider,
          embeddingModel,
          embeddingDimensions,
          vector,
          maxCosineDistance,
          limit,
        ],
      )

      return result.rows.map((row) => ({
        ...row,
        filename: filenameFromSource(row.source_url),
      }))
    },
  }
}

export default createKnowledgeRepository()
