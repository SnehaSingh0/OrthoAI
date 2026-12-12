import assert from 'node:assert/strict'
import test from 'node:test'
import { chunkSegments, chunkText } from '../src/services/rag/chunker.js'
import {
  createDocumentExtractor,
  DocumentExtractionError,
} from '../src/services/rag/documentExtractor.js'
import {
  createDocumentIngestionService,
  DocumentIngestionError,
} from '../src/services/rag/documentIngestionService.js'
import {
  createEmbeddingService,
  createGeminiEmbeddingProvider,
  createOpenAIEmbeddingProvider,
  createOllamaEmbeddingProvider,
  EmbeddingServiceError,
  SUPPORTED_EMBEDDING_PROVIDER_NAMES,
} from '../src/services/rag/embeddingService.js'
import { createRetrievalService } from '../src/services/rag/retrievalService.js'

test('extracts plain text and uses the filename as the fallback title', async () => {
  const extractor = createDocumentExtractor({
    async readFileImpl() {
      return Buffer.from('A knee care reference.')
    },
  })

  const document = await extractor('knee-guide.txt', {
    sourceUrl: ' https://example.org/knee-guide.txt ',
  })

  assert.equal(document.title, 'knee-guide')
  assert.equal(document.filename, 'knee-guide.txt')
  assert.equal(document.sourceUrl, 'https://example.org/knee-guide.txt')
  assert.equal(document.documentType, 'txt')
  assert.deepEqual(document.segments, [
    { text: 'A knee care reference.', pageOrSection: null },
  ])
})

test('extracts Markdown title and keeps section headings with their content', async () => {
  const extractor = createDocumentExtractor({
    async readFileImpl() {
      return Buffer.from(
        '# Knee Guide\n\nOverview text.\n\n## When to seek care\n\nSeek help for severe symptoms.',
      )
    },
  })

  const document = await extractor('guide.markdown')

  assert.equal(document.title, 'Knee Guide')
  assert.equal(document.documentType, 'markdown')
  assert.equal(document.sourceUrl, 'local-file:///guide.markdown')
  assert.deepEqual(document.segments, [
    { text: '# Knee Guide\n\nOverview text.', pageOrSection: 'Knee Guide' },
    {
      text: '## When to seek care\n\nSeek help for severe symptoms.',
      pageOrSection: 'When to seek care',
    },
  ])
})

test('parses Markdown frontmatter and excludes it from document content', async () => {
  const markdown = `---
title: "Canonical knee reference"
publisher: 'NHS''s health service' # publisher name
source_url: https://example.org/knee#overview
publication_date: 2026-03-05
document_version: "review-2"
license: Open Government Licence
---
# Article heading

Only the article body belongs in the indexed text.`
  const extractor = createDocumentExtractor({
    async readFileImpl() {
      return Buffer.from(markdown)
    },
  })

  const document = await extractor('knee-reference.md')

  assert.equal(document.title, 'Canonical knee reference')
  assert.equal(document.publisher, "NHS's health service")
  assert.equal(document.sourceUrl, 'https://example.org/knee#overview')
  assert.equal(document.publicationDate, '2026-03-05')
  assert.equal(document.documentVersion, 'review-2')
  assert.deepEqual(document.segments, [
    {
      text: '# Article heading\n\nOnly the article body belongs in the indexed text.',
      pageOrSection: 'Article heading',
    },
  ])
  assert.equal(
    (await extractor('knee-reference.md', {
      sourceUrl: 'https://override.example/knee',
    })).sourceUrl,
    'https://override.example/knee',
  )
})

test('keeps missing optional Markdown frontmatter fields unset', async () => {
  const extractor = createDocumentExtractor({
    async readFileImpl() {
      return Buffer.from('---\ntitle: "Minimal reference"\n---\n\nBody text.')
    },
  })

  const document = await extractor('minimal.md')

  assert.equal(document.title, 'Minimal reference')
  assert.equal(document.publisher, undefined)
  assert.equal(document.publicationDate, undefined)
  assert.equal(document.documentVersion, undefined)
  assert.equal(document.sourceUrl, 'local-file:///minimal.md')
  assert.deepEqual(document.segments, [
    { text: 'Body text.', pageOrSection: null },
  ])
})

test('extracts PDF title and page metadata', async () => {
  let destroyed = false
  const extractor = createDocumentExtractor({
    async readFileImpl() {
      return Buffer.from('%PDF')
    },
    PdfParse: class {
      constructor({ data }) {
        assert.equal(data.toString(), '%PDF')
      }

      async getInfo() {
        return { info: { Title: '  Knee Care  ' } }
      }

      async getText() {
        return {
          pages: [
            { num: 1, text: 'First page.' },
            { num: 2, text: 'Second page.' },
          ],
        }
      }

      async destroy() {
        destroyed = true
      }
    },
  })

  const document = await extractor('guide.pdf')

  assert.equal(document.title, 'Knee Care')
  assert.deepEqual(document.segments, [
    { text: 'First page.', pageOrSection: 'Page 1' },
    { text: 'Second page.', pageOrSection: 'Page 2' },
  ])
  assert.equal(destroyed, true)
})

test('rejects unsupported, empty, unreadable, and textless PDF documents', async (t) => {
  await t.test('unsupported extension', async () => {
    const extractor = createDocumentExtractor({
      async readFileImpl() {
        assert.fail('Unsupported input must not be read.')
      },
    })
    await assert.rejects(
      extractor('notes.docx'),
      (error) =>
        error instanceof DocumentExtractionError &&
        error.code === 'UNSUPPORTED_DOCUMENT_TYPE',
    )
  })

  await t.test('empty text document', async () => {
    const extractor = createDocumentExtractor({
      async readFileImpl() {
        return Buffer.from(' \n\t')
      },
    })
    await assert.rejects(
      extractor('empty.txt'),
      (error) =>
        error instanceof DocumentExtractionError &&
        error.code === 'EMPTY_DOCUMENT',
    )
  })

  await t.test('unreadable file', async () => {
    const extractor = createDocumentExtractor({
      async readFileImpl() {
        throw new Error('private file-system details')
      },
    })
    await assert.rejects(
      extractor('missing.txt'),
      (error) =>
        error instanceof DocumentExtractionError &&
        error.code === 'DOCUMENT_READ_FAILED' &&
        error.message === 'The document could not be read.',
    )
  })

  await t.test('PDF extraction failure', async () => {
    const extractor = createDocumentExtractor({
      async readFileImpl() {
        return Buffer.from('%PDF')
      },
      PdfParse: class {
        async getInfo() {
          return { info: {} }
        }

        async getText() {
          return { pages: [{ num: 1, text: ' ' }] }
        }

        async destroy() {}
      },
    })
    await assert.rejects(
      extractor('scanned.pdf'),
      (error) =>
        error instanceof DocumentExtractionError &&
        error.code === 'EMPTY_DOCUMENT',
    )
  })
})

test('chunks along paragraph boundaries, enforces size, and overlaps adjacent chunks', () => {
  const text =
    'First paragraph has several words and enough content.\n\nSecond paragraph has several words and more content.\n\nThird paragraph finishes the document.'

  const chunks = chunkText(text, { chunkSize: 60, overlap: 12 })

  assert.ok(chunks.length > 1)
  assert.ok(chunks.every((chunk) => chunk.content.length <= 60))
  assert.equal(chunks[0].content, 'First paragraph has several words and enough content.')
  for (let index = 0; index < chunks.length - 1; index += 1) {
    const previousWords = chunks[index].content.match(/[\w.]+/g)
    const nextWords = chunks[index + 1].content.match(/[\w.]+/g)
    const sharedWordCount = Math.max(
      ...Array.from({ length: previousWords.length }, (_, offset) => {
        const count = previousWords.length - offset
        return previousWords
          .slice(offset)
          .every((word, wordIndex) => word === nextWords[wordIndex])
          ? count
          : 0
      }),
    )
    assert.ok(sharedWordCount > 0)
  }
})

test('retains section metadata while chunking and validates chunk options', () => {
  const chunks = chunkSegments(
    [{ text: 'A short section.', pageOrSection: 'Page 3' }],
    { chunkSize: 40, overlap: 5 },
  )

  assert.deepEqual(chunks, [
    { content: 'A short section.', pageOrSection: 'Page 3' },
  ])
  assert.throws(() => chunkText('text', { chunkSize: 10, overlap: 10 }), RangeError)
})

test('batches embedding requests and returns the provider-qualified model', async () => {
  const requests = []
  const embeddings = createEmbeddingService({
    providerName: 'mock',
    batchSize: 2,
    providers: {
      mock: {
        modelName: 'local-vector-v1',
        async embedTexts(texts, options) {
          requests.push({ texts, options })
          return texts.map((_, index) => [index + 0.1, index + 0.2])
        },
      },
    },
  })

  const result = await embeddings.embedTexts(['one', 'two', 'three'], {
    purpose: 'document',
    title: 'Guide',
  })

  assert.equal(result.model, 'mock:local-vector-v1:2d')
  assert.equal(result.provider, 'mock')
  assert.equal(result.modelName, 'local-vector-v1')
  assert.equal(result.dimensions, 2)
  assert.deepEqual(result.embeddings, [
    [0.1, 0.2],
    [1.1, 1.2],
    [0.1, 0.2],
  ])
  assert.deepEqual(requests, [
    {
      texts: ['one', 'two'],
      options: { purpose: 'document', title: 'Guide' },
    },
    {
      texts: ['three'],
      options: { purpose: 'document', title: 'Guide' },
    },
  ])
})

test('Gemini embedding adapter uses retrieval task types and preserves its model identifier', async () => {
  const requests = []
  const geminiProvider = createGeminiEmbeddingProvider({
    getApiKey: () => 'test-key',
    createClient: () => ({
      models: {
        async embedContent(request) {
          requests.push(request)
          return { embeddings: [{ values: [0.1, 0.2] }] }
        },
      },
    }),
  })
  const embeddings = createEmbeddingService({
    providerName: 'gemini',
    providers: { gemini: geminiProvider },
    batchSize: 2,
  })

  await embeddings.embedTexts(['A source paragraph.'], {
    purpose: 'document',
    title: 'Orthopedic guide',
  })
  await embeddings.embedText('A user question.', { purpose: 'query' })

  assert.equal(requests[0].config.taskType, 'RETRIEVAL_DOCUMENT')
  assert.equal(requests[0].config.title, 'Orthopedic guide')
  assert.equal(requests[1].config.taskType, 'RETRIEVAL_QUERY')
  assert.deepEqual(embeddings.getModelInfo(), {
    provider: 'gemini',
    model: 'gemini-embedding-001',
    dimensions: 2,
    embeddingModel: 'gemini:gemini-embedding-001',
  })
})

test('Gemini embedding adapter reports missing credentials without constructing a client', async () => {
  const provider = createGeminiEmbeddingProvider({
    getApiKey: () => '',
    createClient() {
      assert.fail('Gemini client must not be constructed without credentials.')
    },
  })

  await assert.rejects(
    provider.embedQuery('question'),
    (error) =>
      error instanceof EmbeddingServiceError &&
      error.code === 'EMBEDDING_API_KEY_MISSING',
  )
})

test('Gemini embedding adapter hides provider API errors', async () => {
  const provider = createGeminiEmbeddingProvider({
    getApiKey: () => 'test-gemini-key',
    createClient: () => ({
      models: {
        async embedContent() {
          throw new Error('private Gemini response')
        },
      },
    }),
  })

  await assert.rejects(
    provider.embedQuery('question'),
    (error) =>
      error instanceof EmbeddingServiceError &&
      error.code === 'EMBEDDING_REQUEST_FAILED' &&
      !error.message.includes('private Gemini'),
  )
})

test('rejects vectors with inconsistent dimensions within a batch', async () => {
  const invalidEmbeddings = createEmbeddingService({
    providerName: 'mock',
    providers: {
      mock: {
        async embedTexts() {
          return [[0.1], [0.2, 0.3]]
        },
      },
    },
  })

  await assert.rejects(
    invalidEmbeddings.embedTexts(['first', 'second']),
    (error) =>
      error instanceof EmbeddingServiceError &&
      error.code === 'INVALID_EMBEDDING_RESPONSE',
  )
})

test('rejects dimension changes between batches', async () => {
  let callCount = 0
  const embeddings = createEmbeddingService({
    providerName: 'mock',
    batchSize: 1,
    providers: {
      mock: {
        modelName: 'model-v1',
        async embedTexts() {
          callCount += 1
          return callCount === 1 ? [[0.1, 0.2]] : [[0.1, 0.2, 0.3]]
        },
      },
    },
  })

  await assert.rejects(
    embeddings.embedDocuments(['first', 'second']),
    (error) =>
      error instanceof EmbeddingServiceError &&
      error.code === 'EMBEDDING_DIMENSION_MISMATCH',
  )
})

test('OpenAI embedding adapter batches document and query inputs and reports dimensions', async () => {
  const requests = []
  const provider = createOpenAIEmbeddingProvider({
    getApiKey: () => 'test-openai-key',
    modelName: 'test-embedding-model',
    createClient(apiKey) {
      assert.equal(apiKey, 'test-openai-key')
      return {
        embeddings: {
          async create(request) {
            requests.push(request)
            return {
              data: request.input.map((_, index) => ({
                embedding: [index + 0.1, index + 0.2, index + 0.3],
              })),
            }
          },
        },
      }
    },
  })

  const documentVectors = await provider.embedDocuments(
    ['first chunk', 'second chunk'],
    { title: 'Guide' },
  )
  const queryVector = await provider.embedQuery('knee pain')

  assert.deepEqual(documentVectors, [
    [0.1, 0.2, 0.3],
    [1.1, 1.2, 1.3],
  ])
  assert.deepEqual(queryVector, [0.1, 0.2, 0.3])
  assert.deepEqual(requests, [
    {
      model: 'test-embedding-model',
      input: ['first chunk', 'second chunk'],
    },
    {
      model: 'test-embedding-model',
      input: ['knee pain'],
    },
  ])
  assert.deepEqual(provider.getModelInfo(), {
    provider: 'openai',
    model: 'test-embedding-model',
    dimensions: 3,
  })
  assert.equal(provider.getModelIdentifier(), 'openai:test-embedding-model:3d')
})

test('OpenAI embedding adapter reports missing credentials and hides API errors', async () => {
  const missingKeyProvider = createOpenAIEmbeddingProvider({
    getApiKey: () => '',
    createClient() {
      assert.fail('OpenAI client must not be constructed without credentials.')
    },
  })
  await assert.rejects(
    missingKeyProvider.embedQuery('question'),
    (error) =>
      error instanceof EmbeddingServiceError &&
      error.code === 'EMBEDDING_API_KEY_MISSING',
  )

  const failingProvider = createOpenAIEmbeddingProvider({
    getApiKey: () => 'test-openai-key',
    createClient: () => ({
      embeddings: {
        async create() {
          throw new Error('private provider response')
        },
      },
    }),
  })
  await assert.rejects(
    failingProvider.embedQuery('question'),
    (error) =>
      error instanceof EmbeddingServiceError &&
      error.code === 'EMBEDDING_REQUEST_FAILED' &&
      !error.message.includes('private provider'),
  )
})

test('Ollama embedding adapter uses the loopback service for documents and queries', async () => {
  const requests = []
  const provider = createOllamaEmbeddingProvider({
    getBaseUrl: () => 'http://127.0.0.1:11434/',
    getModelName: () => 'local-embedding-model',
    timeoutMs: 1000,
    async fetchImpl(url, options) {
      requests.push({ url, options })
      return {
        ok: true,
        async json() {
          const { input } = JSON.parse(options.body)
          return {
            embeddings: input.map((_, index) => [
              index + 0.1,
              index + 0.2,
            ]),
          }
        },
      }
    },
  })

  await provider.embedDocuments(['document chunk'])
  const queryVector = await provider.embedQuery('query text')

  assert.deepEqual(
    requests.map(({ url, options }) => ({
      url,
      method: options.method,
      body: JSON.parse(options.body),
    })),
    [
      {
        url: 'http://127.0.0.1:11434/api/embed',
        method: 'POST',
        body: {
          model: 'local-embedding-model',
          input: ['document chunk'],
        },
      },
      {
        url: 'http://127.0.0.1:11434/api/embed',
        method: 'POST',
        body: {
          model: 'local-embedding-model',
          input: ['query text'],
        },
      },
    ],
  )
  assert.deepEqual(queryVector, [0.1, 0.2])
  assert.deepEqual(provider.getModelInfo(), {
    provider: 'ollama',
    model: 'local-embedding-model',
    dimensions: 2,
  })
  assert.equal(provider.getModelIdentifier(), 'ollama:local-embedding-model:2d')
})

test('Ollama RAG embeddings use the secure remote endpoint configured for AWS', async () => {
  const awsEndpoint = 'https://ollama.example.amazonaws.com'
  const proxySecret = 'a'.repeat(64)
  let request
  const provider = createOllamaEmbeddingProvider({
    getBaseUrl: () => awsEndpoint,
    getProxySecret: () => proxySecret,
    getModelName: () => 'nomic-embed-text',
    async fetchImpl(url, options) {
      request = { url, options }
      return {
        ok: true,
        async json() {
          return { embeddings: [[0.1, 0.2]] }
        },
      }
    },
  })

  assert.deepEqual(await provider.embedQuery('synthetic query'), [0.1, 0.2])
  assert.equal(request.url, `${awsEndpoint}/api/embed`)
  assert.equal(request.options.headers.authorization, `Bearer ${proxySecret}`)
  assert.equal(request.options.redirect, 'error')
  assert.deepEqual(JSON.parse(request.options.body), {
    model: 'nomic-embed-text',
    input: ['synthetic query'],
  })
})

test('Ollama embedding adapter rejects remote URLs without making a request', async () => {
  let fetchCalled = false
  const provider = createOllamaEmbeddingProvider({
    getBaseUrl: () => 'https://remote.example.com',
    getModelName: () => 'local-embedding-model',
    async fetchImpl() {
      fetchCalled = true
    },
  })

  await assert.rejects(
    provider.embedQuery('private question'),
    (error) =>
      error instanceof EmbeddingServiceError &&
      error.code === 'OLLAMA_EMBEDDING_CONFIGURATION_INVALID',
  )
  assert.equal(fetchCalled, false)
})

test('Ollama embedding adapter reports a missing local model without a request', async () => {
  let fetchCalled = false
  const provider = createOllamaEmbeddingProvider({
    getModelName: () => '',
    async fetchImpl() {
      fetchCalled = true
    },
  })

  await assert.rejects(
    provider.embedQuery('question'),
    (error) =>
      error instanceof EmbeddingServiceError &&
      error.code === 'OLLAMA_EMBEDDING_MODEL_NOT_CONFIGURED',
  )
  assert.equal(fetchCalled, false)
})

test('Ollama embedding failures never fall back to another provider', async () => {
  let fallbackCalled = false
  const ollama = createOllamaEmbeddingProvider({
    getBaseUrl: () => 'http://localhost:11434',
    getModelName: () => 'local-embedding-model',
    async fetchImpl() {
      throw new Error('local service unavailable')
    },
  })
  const embeddings = createEmbeddingService({
    providerName: 'ollama',
    providers: {
      ollama,
      openai: {
        modelName: 'must-not-be-used',
        async embedTexts() {
          fallbackCalled = true
          return [[0.1, 0.2]]
        },
      },
      gemini: {
        modelName: 'must-not-be-used',
        async embedTexts() {
          fallbackCalled = true
          return [[0.1, 0.2]]
        },
      },
    },
  })

  await assert.rejects(
    embeddings.embedQuery('private question'),
    (error) =>
      error instanceof EmbeddingServiceError &&
      error.code === 'OLLAMA_EMBEDDING_UNAVAILABLE',
  )
  assert.equal(fallbackCalled, false)
})

test('selects the embedding provider from LLM_PROVIDER', () => {
  const originalProvider = process.env.LLM_PROVIDER
  const originalRagProvider = process.env.RAG_EMBEDDING_PROVIDER
  const providerNames = ['gemini', 'openai', 'ollama']
  const providers = Object.fromEntries(
    providerNames.map((providerName) => [
      providerName,
      {
        modelName: `${providerName}-embedding-model`,
        async embedTexts() {
          return [[0.1, 0.2]]
        },
      },
    ]),
  )

  try {
    delete process.env.RAG_EMBEDDING_PROVIDER
    for (const providerName of providerNames) {
      process.env.LLM_PROVIDER = providerName
      const embeddings = createEmbeddingService({ providers })
      assert.equal(embeddings.providerName, providerName)
    }
  } finally {
    if (originalProvider === undefined) {
      delete process.env.LLM_PROVIDER
    } else {
      process.env.LLM_PROVIDER = originalProvider
    }
    if (originalRagProvider === undefined) {
      delete process.env.RAG_EMBEDDING_PROVIDER
    } else {
      process.env.RAG_EMBEDDING_PROVIDER = originalRagProvider
    }
  }
})

test('requires an explicit RAG embedding provider for Groq and never silently falls back', async () => {
  const originalRagProvider = process.env.RAG_EMBEDDING_PROVIDER
  let fallbackCalled = false
  const providers = {
    groq: {
      modelName: 'must-not-be-used',
      async embedTexts() {
        fallbackCalled = true
        return [[0.1, 0.2]]
      },
    },
    openai: {
      modelName: 'openai-embedding-model',
      async embedTexts() {
        fallbackCalled = true
        return [[0.1, 0.2]]
      },
    },
  }

  try {
    delete process.env.RAG_EMBEDDING_PROVIDER
    const embeddings = createEmbeddingService({
      providerName: 'groq',
      providers,
    })

    await assert.rejects(
      embeddings.embedQuery('knee pain'),
      (error) =>
        error instanceof EmbeddingServiceError &&
        error.code === 'GROQ_EMBEDDING_PROVIDER_NOT_CONFIGURED',
    )
    assert.equal(fallbackCalled, false)
  } finally {
    if (originalRagProvider === undefined) {
      delete process.env.RAG_EMBEDDING_PROVIDER
    } else {
      process.env.RAG_EMBEDDING_PROVIDER = originalRagProvider
    }
  }
})

test('uses the explicitly configured embedding provider for Groq RAG', async () => {
  const originalRagProvider = process.env.RAG_EMBEDDING_PROVIDER
  let embeddingsCalled = false

  try {
    process.env.RAG_EMBEDDING_PROVIDER = 'openai'
    const embeddings = createEmbeddingService({
      providerName: 'groq',
      providers: {
        openai: {
          modelName: 'openai-embedding-model',
          async embedTexts(texts) {
            embeddingsCalled = true
            assert.deepEqual(texts, ['knee pain'])
            return [[0.1, 0.2]]
          },
        },
      },
    })
    const result = await embeddings.embedQuery('knee pain')

    assert.equal(embeddings.providerName, 'openai')
    assert.equal(result.provider, 'openai')
    assert.equal(result.modelName, 'openai-embedding-model')
    assert.deepEqual(result.values, [0.1, 0.2])
    assert.equal(embeddingsCalled, true)
  } finally {
    if (originalRagProvider === undefined) {
      delete process.env.RAG_EMBEDDING_PROVIDER
    } else {
      process.env.RAG_EMBEDDING_PROVIDER = originalRagProvider
    }
  }
})

test('registers Gemini, OpenAI, and Ollama adapters without making requests', () => {
  assert.deepEqual(SUPPORTED_EMBEDDING_PROVIDER_NAMES, [
    'gemini',
    'openai',
    'ollama',
  ])
  for (const providerName of SUPPORTED_EMBEDDING_PROVIDER_NAMES) {
    const embeddings = createEmbeddingService({ providerName })
    assert.equal(embeddings.getModelInfo().provider, providerName)
  }
})

test('reports embedding API failures without exposing provider details', async () => {
  const embeddings = createEmbeddingService({
    providerName: 'mock',
    providers: {
      mock: {
        async embedTexts() {
          throw new Error('provider token and internal response')
        },
      },
    },
  })

  await assert.rejects(
    embeddings.embedText('question'),
    (error) =>
      error instanceof EmbeddingServiceError &&
      error.code === 'EMBEDDING_REQUEST_FAILED' &&
      !error.message.includes('provider token'),
  )
})

test('retrieves relevant chunks using the query embedding, limit, and threshold', async () => {
  const calls = []
  const timings = []
  const service = createRetrievalService({
    limit: 3,
    maxCosineDistance: 0.3,
    onTiming(stage, durationMs) {
      timings.push([stage, durationMs])
    },
    embeddings: {
      async embedQuery(query) {
        calls.push(['embed', query])
        return {
          model: 'mock:model-v1:2d',
          provider: 'mock',
          modelName: 'model-v1',
          dimensions: 2,
          values: [0.2, 0.4],
        }
      },
    },
    repository: {
      async searchRelevantChunks(options) {
        calls.push(['search', options])
        return [{ chunk_id: 'chunk-1', document_title: 'Knee guide' }]
      },
    },
  })

  const result = await service.retrieveRelevantChunks('  knee pain  ')

  assert.deepEqual(result, [
    { chunk_id: 'chunk-1', document_title: 'Knee guide' },
  ])
  assert.deepEqual(calls, [
    ['embed', '  knee pain  '],
    [
      'search',
      {
        embedding: [0.2, 0.4],
        embeddingProvider: 'mock',
        embeddingModel: 'model-v1',
        embeddingProfile: 'mock:model-v1:2d',
        embeddingDimensions: 2,
        limit: 9,
        maxCosineDistance: 0.3,
      },
    ],
  ])
  assert.deepEqual(
    timings.map(([stage]) => stage),
    ['query_embedding', 'vector_search'],
  )
  assert.equal(timings.every(([, duration]) => duration >= 0), true)
})

test('excludes anatomically unrelated references for a specific symptom query', async () => {
  const results = [
    {
      chunk_id: 'knee-reference',
      document_title: 'Knee pain guide',
      chunk_content: 'Pain around the patella may have several causes.',
    },
    {
      chunk_id: 'wrist-reference',
      document_title: 'Broken wrist care',
      chunk_content: 'A wrist fracture can cause swelling and pain.',
    },
    {
      chunk_id: 'shoulder-reference',
      document_title: 'Frozen shoulder',
      chunk_content: 'Shoulder stiffness can limit overhead movement.',
    },
    {
      chunk_id: 'back-reference',
      document_title: 'Back pain',
      chunk_content: 'Lumbar pain may follow lifting.',
    },
    {
      chunk_id: 'general-reference',
      document_title: 'General joint care',
      chunk_content: 'Persistent symptoms should be assessed by a clinician.',
    },
  ]
  const service = createRetrievalService({
    embeddings: {
      async embedQuery() {
        return {
          model: 'mock:model-v1:2d',
          provider: 'mock',
          modelName: 'model-v1',
          dimensions: 2,
          values: [0.2, 0.4],
        }
      },
    },
    repository: {
      async searchRelevantChunks() {
        return results
      },
    },
  })

  assert.deepEqual(
    await service.retrieveRelevantChunks('bilateral knee pain'),
    [results[0], results[4]],
  )
})

test('deduplicates exact and near-duplicate chunks without losing distinct sources', async () => {
  const repeatedText =
    'Knee pain can develop after a sudden increase in activity and may improve with relative rest, gentle movement, and a gradual return to usual activities. Seek care if symptoms are severe, worsening, or do not improve.'
  const nearDuplicateText =
    'Knee pain can develop after a sudden increase in activity and may often improve with relative rest, gentle movement, and a gradual return to usual activities. Seek care if symptoms are severe, worsening, or do not improve.'
  const results = [
    {
      chunk_id: 'chunk-1',
      document_id: 'document-1',
      chunk_content: repeatedText,
    },
    {
      chunk_id: 'chunk-2',
      document_id: 'document-1',
      chunk_content: repeatedText.toUpperCase(),
    },
    {
      chunk_id: 'chunk-3',
      document_id: 'document-1',
      chunk_content: nearDuplicateText,
    },
    {
      chunk_id: 'chunk-4',
      document_id: 'document-2',
      chunk_content: 'A distinct source discusses other knee symptoms and care.',
    },
  ]
  let searchedLimit
  const service = createRetrievalService({
    limit: 2,
    embeddings: {
      async embedQuery() {
        return {
          model: 'mock:model-v1:2d',
          provider: 'mock',
          modelName: 'model-v1',
          dimensions: 2,
          values: [0.2, 0.4],
        }
      },
    },
    repository: {
      async searchRelevantChunks({ limit }) {
        searchedLimit = limit
        return results
      },
    },
  })

  assert.deepEqual(
    await service.retrieveRelevantChunks('joint discomfort'),
    [results[0], results[3]],
  )
  assert.equal(searchedLimit, 6)
})

test('filters retrieved references across common orthopedic body regions', async (t) => {
  const cases = [
    ['shoulder stiffness', 'Wrist fracture', 'Shoulder mobility guide'],
    ['lower back pain radiating down my leg', 'Wrist fracture', 'Back pain guide'],
    ['neck pain', 'Elbow injury', 'Neck movement guide'],
    ['wrist swelling', 'Hip arthritis', 'Wrist injury guide'],
    ['hip pain', 'Ankle sprain', 'Hip mobility guide'],
    ['ankle injury', 'Shoulder stiffness', 'Ankle injury guide'],
    ['elbow pain', 'Back pain', 'Elbow movement guide'],
    ['forearm tingling', 'Knee pain', 'Forearm nerve guide'],
    ['foot pain', 'Frozen shoulder', 'Foot pain guide'],
  ]

  for (const [query, unrelatedTitle, relevantTitle] of cases) {
    await t.test(query, async () => {
      const candidates = [
        {
          document_title: unrelatedTitle,
          chunk_content: `${unrelatedTitle} guidance.`,
        },
        {
          document_title: relevantTitle,
          chunk_content: `${relevantTitle} guidance.`,
        },
      ]
      const service = createRetrievalService({
        limit: 2,
        embeddings: {
          async embedQuery() {
            return {
              model: 'mock:model-v1:2d',
              provider: 'mock',
              modelName: 'model-v1',
              dimensions: 2,
              values: [0.2, 0.4],
            }
          },
        },
        repository: {
          async searchRelevantChunks() {
            return candidates
          },
        },
      })

      assert.deepEqual(
        await service.retrieveRelevantChunks(query),
        [candidates[1]],
      )
    })
  }
})

test('skips empty retrieval queries without generating embeddings', async () => {
  const service = createRetrievalService({
    embeddings: {
      async embedQuery() {
        assert.fail('Empty queries must not be embedded.')
      },
    },
    repository: {
      async searchRelevantChunks() {
        assert.fail('Empty queries must not be searched.')
      },
    },
  })

  assert.deepEqual(await service.retrieveRelevantChunks('  '), [])
})

test('returns an empty result set when no chunks meet the search criteria', async () => {
  const service = createRetrievalService({
    embeddings: {
      async embedQuery() {
        return {
          model: 'mock:model-v1:2d',
          provider: 'mock',
          modelName: 'model-v1',
          dimensions: 2,
          values: [0.2, 0.4],
        }
      },
    },
    repository: {
      async searchRelevantChunks() {
        return []
      },
    },
  })

  assert.deepEqual(
    await service.retrieveRelevantChunks('general joint pain'),
    [],
  )
})

test('wraps embedding and repository errors instead of suppressing retrieval failures', async () => {
  const service = createRetrievalService({
    embeddings: {
      async embedQuery() {
        throw new Error('private provider response')
      },
    },
    repository: {
      async searchRelevantChunks() {
        assert.fail('Failed embedding must prevent the database search.')
      },
    },
  })

  await assert.rejects(
    service.retrieveRelevantChunks('knee pain'),
    (error) =>
      error.name === 'RAGServiceError' &&
      error.code === 'RAG_RETRIEVAL_FAILED' &&
      !error.message.includes('private provider'),
  )
})

test('ingests extracted chunks with embeddings and avoids re-embedding duplicates', async (t) => {
  const document = {
    title: 'Knee Guide',
    filename: 'knee-guide.txt',
    sourceUrl: 'https://example.org/knee-guide.txt',
    documentType: 'txt',
    segments: [
      { text: 'First paragraph.', pageOrSection: 'Overview' },
      { text: 'Second paragraph.', pageOrSection: 'Care' },
    ],
  }

  await t.test('stores chunks and document metadata', async () => {
    const calls = []
    const service = createDocumentIngestionService({
      extractor: async () => document,
      chunkSize: 50,
      overlap: 5,
      embeddings: {
        getModelInfo() {
          return { provider: 'mock', model: 'embed-v1', dimensions: null }
        },
        async embedDocuments(texts, options) {
          calls.push(['embed', texts, options])
          return {
            model: 'mock:embed-v1:2d',
            provider: 'mock',
            modelName: 'embed-v1',
            dimensions: 2,
            embeddings: texts.map(() => [0.1, 0.2]),
          }
        },
      },
      repository: {
        async findDocumentBySource(sourceUrl) {
          calls.push(['find', sourceUrl])
          return null
        },
        async storeDocument(input) {
          calls.push(['store', input])
          return {
            document_id: 'document-1',
            title: input.document.title,
            source_url: input.document.sourceUrl,
            duplicate: false,
            chunkCount: input.chunks.length,
          }
        },
      },
    })

    test('persists Markdown frontmatter and embeds only the document body', async () => {
      const markdown = `---
title: "NHS knee guide"
publisher: NHS
source_url: https://www.nhs.uk/conditions/knee-pain/
publication_date: 2026-03-05
document_version: review-2
---
# Knee pain

This is the actual educational content.`
      const embedCalls = []
      let storedDocument
      const extractor = createDocumentExtractor({
        async readFileImpl() {
          return Buffer.from(markdown)
        },
      })
      const service = createDocumentIngestionService({
        extractor,
        chunkSize: 500,
        overlap: 0,
        embeddings: {
          getModelInfo() {
            return { provider: 'mock', model: 'embed-v1' }
          },
          async embedDocuments(texts, options) {
            embedCalls.push({ texts, options })
            return {
              model: 'mock:embed-v1:2d',
              provider: 'mock',
              modelName: 'embed-v1',
              dimensions: 2,
              embeddings: texts.map(() => [0.1, 0.2]),
            }
          },
        },
        repository: {
          async findDocumentBySource(sourceUrl) {
            assert.equal(sourceUrl, 'https://www.nhs.uk/conditions/knee-pain/')
            return null
          },
          async storeDocument(input) {
            storedDocument = input.document
            return {
              document_id: 'markdown-document',
              title: input.document.title,
              source_url: input.document.sourceUrl,
              duplicate: false,
              chunkCount: input.chunks.length,
            }
          },
        },
      })

      const result = await service.ingestDocument('knee-reference.md')

      assert.equal(result.title, 'NHS knee guide')
      assert.deepEqual(embedCalls, [
        {
          texts: ['# Knee pain\n\nThis is the actual educational content.'],
          options: { title: 'NHS knee guide' },
        },
      ])
      assert.deepEqual(storedDocument, {
        title: 'NHS knee guide',
        documentType: 'markdown',
        sourceUrl: 'https://www.nhs.uk/conditions/knee-pain/',
        publisher: 'NHS',
        publicationDate: '2026-03-05',
        documentVersion: 'review-2',
      })
    })

    const result = await service.ingestDocument('knee-guide.txt', {
      publisher: 'Example Health',
    })

    assert.equal(result.duplicate, false)
    assert.equal(result.chunkCount, 2)
    assert.deepEqual(calls[0], ['find', document.sourceUrl])
    assert.deepEqual(calls[1], [
      'embed',
      ['First paragraph.', 'Second paragraph.'],
      { title: 'Knee Guide' },
    ])
    assert.deepEqual(calls[2][1].embeddingProfile, {
      embeddingProvider: 'mock',
      embeddingModel: 'embed-v1',
      embeddingProfile: 'mock:embed-v1:2d',
      embeddingDimensions: 2,
    })
    assert.equal(calls[2][1].document.publisher, 'Example Health')
    assert.deepEqual(
      calls[2][1].chunks.map(({ chunkIndex, pageOrSection, embedding }) => ({
        chunkIndex,
        pageOrSection,
        embedding,
      })),
      [
        { chunkIndex: 0, pageOrSection: 'Overview', embedding: [0.1, 0.2] },
        { chunkIndex: 1, pageOrSection: 'Care', embedding: [0.1, 0.2] },
      ],
    )
  })

  await t.test('returns existing source when its selected profile is already indexed', async () => {
    const service = createDocumentIngestionService({
      extractor: async () => document,
      repository: {
        async findDocumentBySource() {
          return {
            document_id: 'existing-document',
            title: 'Existing Knee Guide',
          }
        },
          async findChunksMissingEmbeddingProfile() {
            return []
          },
        async storeDocument() {
          assert.fail('Duplicate documents must not be stored again.')
        },
      },
      embeddings: {
          getModelInfo() {
            return { provider: 'mock', model: 'embed-v1' }
          },
        async embedDocuments() {
          assert.fail('Duplicate documents must not be embedded again.')
        },
      },
    })

    const result = await service.ingestDocument('knee-guide.txt')

    assert.equal(result.documentId, 'existing-document')
    assert.equal(result.duplicate, true)
    assert.equal(result.chunkCount, 0)
  })

  await t.test('adds the selected provider profile to existing chunk IDs', async () => {
    const calls = []
    const service = createDocumentIngestionService({
      extractor: async () => document,
      repository: {
        async findDocumentBySource() {
          return { document_id: 'existing-document', title: 'Existing Guide' }
        },
        async findChunksMissingEmbeddingProfile(input) {
          calls.push(['missing', input])
          return [
            {
              chunk_id: 'existing-chunk',
              chunk_content: 'Stored chunk content.',
            },
          ]
        },
        async storeChunkEmbeddings(input) {
          calls.push(['store-embedding', input])
          return 1
        },
      },
      embeddings: {
        getModelInfo() {
          return { provider: 'ollama', model: 'local-embed' }
        },
        async embedDocuments(texts) {
          calls.push(['embed', texts])
          return {
            model: 'ollama:local-embed:2d',
            provider: 'ollama',
            modelName: 'local-embed',
            dimensions: 2,
            embeddings: [[0.3, 0.4]],
          }
        },
      },
    })

    const result = await service.ingestDocument('knee-guide.txt')

    assert.equal(result.documentId, 'existing-document')
    assert.equal(result.duplicate, true)
    assert.equal(result.chunkCount, 1)
    assert.deepEqual(calls[0], [
      'missing',
      {
        documentId: 'existing-document',
        embeddingProvider: 'ollama',
        embeddingModel: 'local-embed',
      },
    ])
    assert.deepEqual(calls[1], ['embed', ['Stored chunk content.']])
    assert.deepEqual(calls[2][1], {
      embeddingProfile: {
        embeddingProvider: 'ollama',
        embeddingModel: 'local-embed',
        embeddingProfile: 'ollama:local-embed:2d',
        embeddingDimensions: 2,
      },
      chunks: [{ chunkId: 'existing-chunk', embedding: [0.3, 0.4] }],
    })
  })

  await t.test('does not store incomplete embedding output', async () => {
    const service = createDocumentIngestionService({
      extractor: async () => document,
      repository: {
        async findDocumentBySource() {
          return null
        },
        async storeDocument() {
          assert.fail('Incomplete embedding output must not be stored.')
        },
      },
      embeddings: {
        getModelInfo() {
          return { provider: 'mock', model: 'model' }
        },
        async embedDocuments() {
          return { embeddings: [] }
        },
      },
    })

    await assert.rejects(
      service.ingestDocument('knee-guide.txt'),
      (error) =>
        error instanceof DocumentIngestionError &&
        error.code === 'INVALID_EMBEDDING_RESPONSE',
    )
  })
})
