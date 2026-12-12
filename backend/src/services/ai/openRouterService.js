import OpenAI from 'openai'
import { AIProviderError } from './aiProviderError.js'
import { createOpenAIService } from './openaiService.js'
import {
  getConfiguredModelId,
  getProviderConfig,
  getRegistryCredential,
} from './modelRegistry.js'

const openRouterConfig = getProviderConfig('openrouter')

export class OpenRouterServiceError extends AIProviderError {
  constructor(message, code, options) {
    super(message, code, options)
    this.name = 'OpenRouterServiceError'
  }
}

function getRequiredProviderRouting(providerRouting = {}) {
  if (
    !providerRouting ||
    typeof providerRouting !== 'object' ||
    Array.isArray(providerRouting)
  ) {
    throw new OpenRouterServiceError(
      'OpenRouter privacy and zero-cost routing restrictions cannot be relaxed.',
      'OPENROUTER_ROUTING_RESTRICTIONS_REQUIRED',
    )
  }

  const maxPrice = providerRouting.max_price
  const hasInvalidMaxPrice =
    maxPrice !== undefined &&
    (!maxPrice ||
      typeof maxPrice !== 'object' ||
      Array.isArray(maxPrice) ||
      Object.values(maxPrice).some((price) => price !== 0))
  if (
    (providerRouting.allow_fallbacks !== undefined &&
      providerRouting.allow_fallbacks !== false) ||
    (providerRouting.data_collection !== undefined &&
      providerRouting.data_collection !== 'deny') ||
    (providerRouting.zdr !== undefined && providerRouting.zdr !== true) ||
    hasInvalidMaxPrice
  ) {
    throw new OpenRouterServiceError(
      'OpenRouter privacy and zero-cost routing restrictions cannot be relaxed.',
      'OPENROUTER_ROUTING_RESTRICTIONS_REQUIRED',
    )
  }

  return {
    ...providerRouting,
    allow_fallbacks: false,
    data_collection: 'deny',
    zdr: true,
    max_price: {
      ...maxPrice,
      prompt: 0,
      completion: 0,
    },
  }
}

export function getConfiguredOpenRouterModel(environment = process.env) {
  const model = getConfiguredModelId('openrouter', environment) ?? ''
  if (model && !model.endsWith(':free')) {
    throw new OpenRouterServiceError(
      'OpenRouter configuration must select a zero-cost model variant.',
      'OPENROUTER_MODEL_NOT_FREE',
    )
  }
  return model
}

export function isOpenRouterConfigured(environment = process.env) {
  return Boolean(getRegistryCredential('openrouter', environment))
}

function mapOpenRouterError(error) {
  if (error instanceof OpenRouterServiceError) {
    return error
  }
  const cause = error?.cause ?? error
  const status = Number(cause?.status ?? cause?.statusCode)
  if (status === 404) {
    return new OpenRouterServiceError(
      'No privacy-compatible OpenRouter endpoint was found for the selected model. The model itself may also be unavailable.',
      'OPENROUTER_PRIVACY_PROVIDER_UNAVAILABLE',
      { cause },
    )
  }
  const code =
    typeof error?.code === 'string' && error.code.startsWith('OPENAI_')
      ? error.code.replace(/^OPENAI_/, 'OPENROUTER_')
      : 'OPENROUTER_REQUEST_FAILED'
  const message =
    typeof error?.message === 'string'
      ? error.message.replace(/\bOpenAI\b/g, 'OpenRouter')
      : 'OpenRouter could not generate a response.'
  return new OpenRouterServiceError(message, code, {
    cause: error?.cause ?? error,
  })
}

export function createOpenRouterService({
  createClient = (apiKey, timeout, maxRetries, baseURL) =>
    new OpenAI({
      apiKey,
      baseURL,
      timeout,
      maxRetries,
    }),
  getApiKey = () => getRegistryCredential('openrouter'),
  getModelName = getConfiguredOpenRouterModel,
  timeoutMs = 120000,
} = {}) {
  if (!openRouterConfig?.enabled || !openRouterConfig.baseUrl) {
    throw new TypeError('OpenRouter is not enabled in the server model registry.')
  }

  const service = createOpenAIService({
    createClient,
    baseURL: openRouterConfig.baseUrl,
    getApiKey,
    getModelName,
    timeoutMs,
    maxOutputTokenParameter: 'max_tokens',
  })

  async function generateOpenRouterResponse(
    message,
    conversationHistory = [],
    retrievedReferences = [],
    attachments = [],
    { modelName, providerRouting } = {},
  ) {
    try {
      const requiredProviderRouting =
        getRequiredProviderRouting(providerRouting)
      return await service(
        message,
        conversationHistory,
        retrievedReferences,
        attachments,
        { modelName, providerRouting: requiredProviderRouting },
      )
    } catch (error) {
      throw mapOpenRouterError(error)
    }
  }

  async function* streamOpenRouterResponse(
    message,
    conversationHistory = [],
    retrievedReferences = [],
    attachments = [],
    { signal, modelName, providerRouting } = {},
  ) {
    try {
      const requiredProviderRouting =
        getRequiredProviderRouting(providerRouting)
      yield* service.streamResponse(
        message,
        conversationHistory,
        retrievedReferences,
        attachments,
        { signal, modelName, providerRouting: requiredProviderRouting },
      )
    } catch (error) {
      throw mapOpenRouterError(error)
    }
  }

  generateOpenRouterResponse.streamResponse = streamOpenRouterResponse
  return generateOpenRouterResponse
}

export const generateOpenRouterResponse = createOpenRouterService()
