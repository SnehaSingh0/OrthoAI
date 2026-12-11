import assert from 'node:assert/strict'
import test from 'node:test'
import { createKnowledgeRepository } from '../src/repositories/knowledgeRepository.js'
import { RAGServiceError } from '../src/services/rag/ragError.js'

const documentId = 'c0a80123-4567-489a-9abc-1234567890ab'
const chunkId = 'd0a80123-4567-489a-9abc-1234567890ab'
const sourceUrl = 'local-file:///knee-guide.pdf'
const profile = {
  embeddingProvider: 'gemini',
  embeddingModel: 'gemini-embedding-001',
  embeddingProfile: 'gemini:gemini-embedding-001',
  embeddingDimensions: 3,
}

function createDatabase({ clientQuery, poolQuery } = {}) {
  const clientCalls = []
  const poolCalls = []
  let released = false
  const client = {
    async query(sql, values) {
      clientCalls.push({ sql, values })
      return clientQuery ? clientQuery(sql, values) : { rows: [] }
    },
    release() {
      released = true
    },
  }

  return {
    clientCalls,
    poolCalls,
    wasReleased: () => released,
    database: {
      async connect() {
        return client
      },
      async query(sql, values) {
        poolCalls.push({ sql, values })
        return poolQuery ? poolQuery(sql, values) : { rows: [] }
      },
    },
  }
}

test('stores chunks and provider embeddings transactionally without writing legacy vectors', async () => {
  const fake = createDatabase({
    clientQuery(sql) {
      if (sql.includes('INSERT INTO knowledge_documents')) {
        return {
          rows: [{ document_id: documentId, title: 'Knee Guide', source_url: sourceUrl }],
        }
      }
      if (sql.includes('INSERT INTO document_chunks')) {
        return { rows: [{ chunk_id: chunkId }] }
      }
      if (sql.includes('INSERT INTO chunk_embeddings')) {
        return { rowCount: 1, rows: [{ chunk_id: chunkId }] }
      }
      return { rows: [] }
    },
  })

  test('checks the exact RAG embedding profile, dimensions, and vector consistency', async () => {
    const fake = createDatabase({
      poolQuery(sql) {
        assert.match(sql, /embedding_provider = \$1/)
        assert.match(sql, /embedding_model = \$2/)
        assert.match(sql, /embedding_profile = \$3/)
        assert.match(sql, /embedding_dimensions = \$4/)
        assert.match(sql, /vector_dims\(embedding\) = embedding_dimensions/)
        return { rows: [{ available: true }] }
      },
    })
    const repository = createKnowledgeRepository(fake.database)

    const available = await repository.hasCompatibleEmbeddingProfile({
      embeddingProvider: 'gemini',
      embeddingModel: 'gemini-embedding-001',
      embeddingProfile: 'gemini:gemini-embedding-001',
      embeddingDimensions: 3072,
    })

    assert.equal(available, true)
    assert.deepEqual(fake.poolCalls[0].values, [
      'gemini',
      'gemini-embedding-001',
      'gemini:gemini-embedding-001',
      3072,
    ])
  })

  test('checks for an existing provider embedding profile without writing data', async () => {
    const fake = createDatabase({
      poolQuery(sql) {
        assert.match(sql, /SELECT EXISTS/)
        return { rows: [{ available: true }] }
      },
    })
    const repository = createKnowledgeRepository(fake.database)

    const available = await repository.hasEmbeddingProfile({
      embeddingProvider: 'ollama',
      embeddingModel: 'nomic-embed-text',
    })

    assert.equal(available, true)
    assert.equal(fake.poolCalls.length, 1)
    assert.deepEqual(fake.poolCalls[0].values, ['ollama', 'nomic-embed-text'])
    assert.equal(fake.poolCalls[0].sql.includes('INSERT'), false)
  })
  const repository = createKnowledgeRepository(fake.database)

  const result = await repository.storeDocument({
    document: {
      title: 'Knee Guide',
      documentType: 'pdf',
      sourceUrl,
      publisher: 'Example Health',
      publicationDate: '2026-03-05',
      documentVersion: 'review-2',
    },
    chunks: [
      {
        chunkIndex: 0,
        pageOrSection: 'Page 1',
        content: 'Mild knee soreness can improve with rest.',
        embedding: [0.1, -0.2, 0.3],
      },
    ],
    embeddingProfile: profile,
  })

  assert.equal(result.document_id, documentId)
  assert.equal(result.duplicate, false)
  assert.equal(result.chunkCount, 1)
  assert.deepEqual(
    fake.clientCalls.map(({ sql }) => sql.trim().split(/\s+/)[0].toUpperCase()),
    ['BEGIN', 'SELECT', 'SELECT', 'INSERT', 'INSERT', 'INSERT', 'COMMIT'],
  )
  const chunkInsert = fake.clientCalls.find(({ sql }) =>
    sql.includes('INSERT INTO document_chunks'),
  )
  const documentInsert = fake.clientCalls.find(({ sql }) =>
    sql.includes('INSERT INTO knowledge_documents'),
  )
  assert.deepEqual(documentInsert.values, [
    'Knee Guide',
    'pdf',
    sourceUrl,
    'Example Health',
    '2026-03-05',
    'review-2',
  ])
  assert.deepEqual(chunkInsert.values, [
    documentId,
    0,
    'Page 1',
    'Mild knee soreness can improve with rest.',
  ])
  const embeddingInsert = fake.clientCalls.find(({ sql }) =>
    sql.includes('INSERT INTO chunk_embeddings'),
  )
  assert.deepEqual(embeddingInsert.values, [
    chunkId,
    'gemini',
    'gemini-embedding-001',
    'gemini:gemini-embedding-001',
    3,
    '[0.1,-0.2,0.3]',
  ])
  assert.equal(
    fake.clientCalls.some(({ sql }) => /embedding_model|embedding\s*,/i.test(sql) &&
      sql.includes('INSERT INTO document_chunks')),
    false,
  )
  assert.match(fake.clientCalls[1].sql, /pg_advisory_xact_lock/)
  assert.equal(fake.wasReleased(), true)
})

test('deduplicates source documents without inserting a second document or chunk', async () => {
  const fake = createDatabase({
    clientQuery(sql) {
      if (sql.includes('SELECT document_id, title, source_url')) {
        return {
          rows: [{ document_id: documentId, title: 'Knee Guide', source_url: sourceUrl }],
        }
      }
      return { rows: [] }
    },
  })
  const repository = createKnowledgeRepository(fake.database)

  const result = await repository.storeDocument({
    document: {
      title: 'Updated Knee Guide',
      documentType: 'pdf',
      sourceUrl,
    },
    chunks: [],
    embeddingProfile: profile,
  })

  assert.equal(result.document_id, documentId)
  assert.equal(result.duplicate, true)
  assert.equal(result.chunkCount, 0)
  assert.equal(
    fake.clientCalls.some(({ sql }) => sql.includes('INSERT INTO knowledge_documents')),
    false,
  )
  assert.equal(
    fake.clientCalls.some(({ sql }) => sql.includes('INSERT INTO document_chunks')),
    false,
  )
  assert.equal(fake.clientCalls.at(-1).sql.trim(), 'COMMIT')
})

test('stores independent embedding profiles for the same existing chunk', async () => {
  const fake = createDatabase({
    clientQuery(sql) {
      if (sql.includes('INSERT INTO chunk_embeddings')) {
        return { rowCount: 1, rows: [{ chunk_id: chunkId }] }
      }
      return { rows: [] }
    },
  })
  const repository = createKnowledgeRepository(fake.database)
  const profiles = [
    profile,
    {
      embeddingProvider: 'openai',
      embeddingModel: 'text-embedding-3-small',
      embeddingProfile: 'openai:text-embedding-3-small:3d',
      embeddingDimensions: 3,
    },
    {
      embeddingProvider: 'ollama',
      embeddingModel: 'nomic-embed-text',
      embeddingProfile: 'ollama:nomic-embed-text:3d',
      embeddingDimensions: 3,
    },
  ]

  for (const embeddingProfile of profiles) {
    const stored = await repository.storeChunkEmbeddings({
      embeddingProfile,
      chunks: [{ chunkId, embedding: [0.1, 0.2, 0.3] }],
    })
    assert.equal(stored, 1)
  }

  const embeddingRows = fake.clientCalls.filter(({ sql }) =>
    sql.includes('INSERT INTO chunk_embeddings'),
  )
  assert.equal(embeddingRows.length, 3)
  assert.ok(embeddingRows.every(({ values }) => values[0] === chunkId))
  assert.deepEqual(
    embeddingRows.map(({ values }) => values[3]),
    profiles.map(({ embeddingProfile }) => embeddingProfile),
  )
  assert.ok(
    embeddingRows.every(({ sql }) =>
      sql.includes('ON CONFLICT (chunk_id, embedding_profile) DO NOTHING'),
    ),
  )
})

test('keeps an existing profile vector unchanged and rejects conflicting metadata', async (t) => {
  await t.test('same profile is not overwritten', async () => {
    const fake = createDatabase({
      clientQuery(sql) {
        if (sql.includes('INSERT INTO chunk_embeddings')) {
          return { rowCount: 0, rows: [] }
        }
        if (sql.includes('SELECT embedding_provider')) {
          return {
            rows: [{
              embedding_provider: profile.embeddingProvider,
              embedding_model: profile.embeddingModel,
              embedding_dimensions: profile.embeddingDimensions,
            }],
          }
        }
        return { rows: [] }
      },
    })
    const repository = createKnowledgeRepository(fake.database)

    const stored = await repository.storeChunkEmbeddings({
      embeddingProfile: profile,
      chunks: [{ chunkId, embedding: [0.7, 0.8, 0.9] }],
    })

    assert.equal(stored, 0)
    assert.match(
      fake.clientCalls.find(({ sql }) => sql.includes('INSERT INTO chunk_embeddings')).sql,
      /DO NOTHING/,
    )
  })

  await t.test('profile metadata conflict is surfaced', async () => {
    const fake = createDatabase({
      clientQuery(sql) {
        if (sql.includes('INSERT INTO chunk_embeddings')) {
          return { rowCount: 0, rows: [] }
        }
        if (sql.includes('SELECT embedding_provider')) {
          return {
            rows: [{
              embedding_provider: 'openai',
              embedding_model: 'unexpected-model',
              embedding_dimensions: 3,
            }],
          }
        }
        return { rows: [] }
      },
    })
    const repository = createKnowledgeRepository(fake.database)

    await assert.rejects(
      repository.storeChunkEmbeddings({
        embeddingProfile: profile,
        chunks: [{ chunkId, embedding: [0.1, 0.2, 0.3] }],
      }),
      (error) =>
        error instanceof RAGServiceError &&
        error.code === 'RAG_EMBEDDING_PROFILE_CONFLICT',
    )
    assert.equal(fake.clientCalls.at(-1).sql.trim(), 'ROLLBACK')
  })
})

test('searches by exact profile and dimensions before calculating vector distance', async () => {
  const matchingChunk = {
    chunk_id: chunkId,
    document_id: documentId,
    chunk_index: 0,
    page_or_section: 'Page 2',
    chunk_content: 'A short orthopedic reference.',
    document_title: 'Knee Guide',
    document_type: 'pdf',
    source_url: 'https://example.org/files/knee%20care.pdf',
    publisher: 'Example Health',
    publication_date: '2026-03-05',
    document_version: 'review-2',
    cosine_distance: 0.18,
  }
  const fake = createDatabase({
    poolQuery: async (sql) => sql.includes('SELECT EXISTS')
      ? { rows: [{ available: true }] }
      : { rows: [matchingChunk] },
  })
  const repository = createKnowledgeRepository(fake.database)

  const result = await repository.searchRelevantChunks({
    embedding: [0.5, 0.25, -0.125],
    ...profile,
    limit: 4,
    maxCosineDistance: 0.45,
  })

  assert.equal(result[0].filename, 'knee care.pdf')
  assert.equal(result[0].chunk_content, matchingChunk.chunk_content)
  assert.equal(result[0].chunk_id, chunkId)
  assert.equal(result[0].document_title, 'Knee Guide')
  assert.equal(result[0].source_url, 'https://example.org/files/knee%20care.pdf')
  assert.equal(result[0].publisher, 'Example Health')
  assert.equal(result[0].publication_date, '2026-03-05')
  assert.equal(result[0].document_version, 'review-2')
  assert.match(fake.poolCalls[0].sql, /embedding_profile = \$1/)
  assert.match(fake.poolCalls[0].sql, /embedding_dimensions = \$4/)
  assert.deepEqual(fake.poolCalls[0].values, [
    profile.embeddingProfile,
    profile.embeddingProvider,
    profile.embeddingModel,
    profile.embeddingDimensions,
  ])
  assert.match(fake.poolCalls[1].sql, /WITH compatible_embeddings AS MATERIALIZED/)
  assert.match(fake.poolCalls[1].sql, /vector_dims\(embedding\) = \$4/)
  assert.match(fake.poolCalls[1].sql, /ce\.embedding <=> \$5::vector/)
  assert.match(fake.poolCalls[1].sql, /kd\.title AS document_title/)
  assert.match(fake.poolCalls[1].sql, /kd\.source_url/)
  assert.match(fake.poolCalls[1].sql, /kd\.publisher/)
  assert.match(fake.poolCalls[1].sql, /kd\.publication_date/)
  assert.match(fake.poolCalls[1].sql, /kd\.document_version/)
  assert.match(fake.poolCalls[1].sql, /<= \$6/)
  assert.match(fake.poolCalls[1].sql, /LIMIT \$7/)
  assert.deepEqual(fake.poolCalls[1].values, [
    profile.embeddingProfile,
    profile.embeddingProvider,
    profile.embeddingModel,
    profile.embeddingDimensions,
    '[0.5,0.25,-0.125]',
    0.45,
    4,
  ])
  assert.equal(
    fake.poolCalls.some(({ sql }) => sql.includes('message_sources')),
    false,
  )
})

test('retrieves only the corresponding Gemini, OpenAI, or Ollama profile', async () => {
  const profiles = [
    profile,
    {
      embeddingProvider: 'openai',
      embeddingModel: 'text-embedding-3-small',
      embeddingProfile: 'openai:text-embedding-3-small:3d',
      embeddingDimensions: 3,
    },
    {
      embeddingProvider: 'ollama',
      embeddingModel: 'nomic-embed-text',
      embeddingProfile: 'ollama:nomic-embed-text:3d',
      embeddingDimensions: 3,
    },
  ]

  for (const embeddingProfile of profiles) {
    const fake = createDatabase({
      poolQuery: async (sql) => sql.includes('SELECT EXISTS')
        ? { rows: [{ available: true }] }
        : { rows: [] },
    })
    const repository = createKnowledgeRepository(fake.database)

    await repository.searchRelevantChunks({
      embedding: [0.1, 0.2, 0.3],
      ...embeddingProfile,
      limit: 5,
      maxCosineDistance: 0.45,
    })

    assert.equal(fake.poolCalls[0].values[0], embeddingProfile.embeddingProfile)
    assert.equal(fake.poolCalls[0].values[1], embeddingProfile.embeddingProvider)
    assert.equal(fake.poolCalls[0].values[2], embeddingProfile.embeddingModel)
    assert.equal(fake.poolCalls[0].values[3], embeddingProfile.embeddingDimensions)
    assert.equal(fake.poolCalls[1].values[0], embeddingProfile.embeddingProfile)
    assert.equal(fake.poolCalls[1].values[1], embeddingProfile.embeddingProvider)
    assert.equal(fake.poolCalls[1].values[2], embeddingProfile.embeddingModel)
    assert.equal(fake.poolCalls[1].values[3], embeddingProfile.embeddingDimensions)
  }
})

test('fails clearly when the exact embedding profile is unavailable', async () => {
  const fake = createDatabase({
    poolQuery: async () => ({ rows: [{ available: false }] }),
  })
  const repository = createKnowledgeRepository(fake.database)

  await assert.rejects(
    repository.searchRelevantChunks({
      embedding: [0.1, 0.2, 0.3],
      ...profile,
      limit: 4,
      maxCosineDistance: 0.45,
    }),
    (error) =>
      error instanceof RAGServiceError &&
      error.code === 'RAG_EMBEDDING_PROFILE_UNAVAILABLE',
  )
  assert.equal(fake.poolCalls.length, 1)
})

test('rejects invalid vectors before querying PostgreSQL', async () => {
  const fake = createDatabase()
  const repository = createKnowledgeRepository(fake.database)

  await assert.rejects(
    repository.searchRelevantChunks({
      embedding: [0.1, Number.NaN],
      ...profile,
      limit: 4,
      maxCosineDistance: 0.45,
    }),
    /profile metadata is invalid/,
  )
  assert.equal(fake.poolCalls.length, 0)
})

test('rolls back and releases the client when chunk insertion fails', async () => {
  const fake = createDatabase({
    clientQuery(sql) {
      if (sql.includes('INSERT INTO knowledge_documents')) {
        return {
          rows: [{ document_id: documentId, title: 'Knee Guide', source_url: sourceUrl }],
        }
      }
      if (sql.includes('INSERT INTO document_chunks')) {
        throw new Error('insertion failed')
      }
      return { rows: [] }
    },
  })
  const repository = createKnowledgeRepository(fake.database)

  await assert.rejects(
    repository.storeDocument({
      document: {
        title: 'Knee Guide',
        documentType: 'pdf',
        sourceUrl,
      },
      chunks: [
        {
          chunkIndex: 0,
          pageOrSection: null,
          content: 'Text',
          embedding: [0.1, 0.2, 0.3],
        },
      ],
      embeddingProfile: profile,
    }),
    /insertion failed/,
  )

  assert.equal(fake.clientCalls.at(-1).sql.trim(), 'ROLLBACK')
  assert.equal(fake.wasReleased(), true)
})
