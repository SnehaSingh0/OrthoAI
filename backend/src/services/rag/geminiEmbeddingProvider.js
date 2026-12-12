import { GoogleGenAI } from '@google/genai'
import {
  createEmbeddingProvider,
  EmbeddingServiceError,
} from './embeddingProvider.js'
import {
  getProviderConfig,
  getRegistryCredential,
} from '../ai/modelRegistry.js'

export const DEFAULT_GEMINI_EMBEDDING_MODEL = 'gemini-embedding-001'
export const DEFAULT_GEMINI_EMBEDDING_DIMENSIONS = 3072

export function createGeminiEmbeddingProvider({
  createClient = (apiKey) =>
    new GoogleGenAI({
      apiKey,
      httpOptions: { baseUrl: getProviderConfig('gemini').baseUrl },
    }),
  getApiKey = () => getRegistryCredential('gemini'),
  modelName = process.env.GEMINI_EMBEDDING_MODEL?.trim() ||
    DEFAULT_GEMINI_EMBEDDING_MODEL,
} = {}) {
  let client

  return createEmbeddingProvider({
    providerName: 'gemini',
    modelName,
    preserveModelIdentifier: true,
    async generateEmbeddings(texts, { purpose, title } = {}) {
      const apiKey = getApiKey()
      if (typeof apiKey !== 'string' || !apiKey.trim()) {
        throw new EmbeddingServiceError(
          'Gemini embeddings are not configured.',
          'EMBEDDING_API_KEY_MISSING',
        )
      }

      try {
        client ??= createClient(apiKey.trim())
        const response = await client.models.embedContent({
          model: modelName,
          contents: texts,
          config: {
            taskType:
              purpose === 'document' ? 'RETRIEVAL_DOCUMENT' : 'RETRIEVAL_QUERY',
            ...(purpose === 'document' && title ? { title } : {}),
          },
        })
        return response.embeddings?.map((embedding) => embedding?.values)
      } catch (error) {
        if (error instanceof EmbeddingServiceError) {
          throw error
        }
        throw new EmbeddingServiceError(
          'The Gemini embedding provider could not process the text.',
          'EMBEDDING_REQUEST_FAILED',
          { cause: error },
        )
      }
    },
  })
}
