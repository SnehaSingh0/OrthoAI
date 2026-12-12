import OpenAI from 'openai'
import {
  createEmbeddingProvider,
  EmbeddingServiceError,
} from './embeddingProvider.js'
import {
  getProviderConfig,
  getRegistryCredential,
} from '../ai/modelRegistry.js'

export const DEFAULT_OPENAI_EMBEDDING_MODEL = 'text-embedding-3-small'

export function createOpenAIEmbeddingProvider({
  createClient = (apiKey) =>
    new OpenAI({
      apiKey,
      baseURL: getProviderConfig('openai').baseUrl,
    }),
  getApiKey = () => getRegistryCredential('openai'),
  modelName = process.env.OPENAI_EMBEDDING_MODEL?.trim() ||
    DEFAULT_OPENAI_EMBEDDING_MODEL,
} = {}) {
  let client

  return createEmbeddingProvider({
    providerName: 'openai',
    modelName,
    async generateEmbeddings(texts) {
      const apiKey = getApiKey()
      if (typeof apiKey !== 'string' || !apiKey.trim()) {
        throw new EmbeddingServiceError(
          'OpenAI embeddings are not configured.',
          'EMBEDDING_API_KEY_MISSING',
        )
      }

      try {
        client ??= createClient(apiKey.trim())
        const response = await client.embeddings.create({
          model: modelName,
          input: texts,
        })
        return response.data?.map((entry) => entry?.embedding)
      } catch (error) {
        if (error instanceof EmbeddingServiceError) {
          throw error
        }
        throw new EmbeddingServiceError(
          'The OpenAI embedding provider could not process the text.',
          'EMBEDDING_REQUEST_FAILED',
          { cause: error },
        )
      }
    },
  })
}
