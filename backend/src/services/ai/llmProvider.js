import { AIProviderError } from './aiProviderError.js'
import {
  generateGeminiResponse,
  getConfiguredGeminiModel,
  isGeminiConfigured,
} from './geminiService.js'
import {
  generateOllamaResponse,
  getConfiguredOllamaModel,
  validateOllamaAttachments,
} from './ollamaService.js'
import {
  generateOpenAIResponse,
  getConfiguredOpenAIModel,
  isOpenAIConfigured,
} from './openaiService.js'
import {
  generateGroqResponse,
  getConfiguredGroqModel,
  isGroqConfigured,
  validateGroqAttachments,
} from './groqService.js'
import {
  generateOpenRouterResponse,
  getConfiguredOpenRouterModel,
  isOpenRouterConfigured,
} from './openRouterService.js'

const DEFAULT_PROVIDERS = {
  gemini: {
    generateResponse: generateGeminiResponse,
    streamResponse: generateGeminiResponse.streamResponse,
    getModelName: getConfiguredGeminiModel,
    isConfigured: isGeminiConfigured,
    supportsRag: true,
  },
  ollama: {
    generateResponse: generateOllamaResponse,
    streamResponse: generateOllamaResponse.streamResponse,
    validateAttachments: validateOllamaAttachments,
    getModelName: getConfiguredOllamaModel,
    supportsRag: true,
  },
  openai: {
    generateResponse: generateOpenAIResponse,
    streamResponse: generateOpenAIResponse.streamResponse,
    getModelName: getConfiguredOpenAIModel,
    isConfigured: isOpenAIConfigured,
    supportsRag: true,
  },
  groq: {
    generateResponse: generateGroqResponse,
    streamResponse: generateGroqResponse.streamResponse,
    validateAttachments: validateGroqAttachments,
    getModelName: getConfiguredGroqModel,
    isConfigured: isGroqConfigured,
    supportsRag: true,
  },
  openrouter: {
    generateResponse: generateOpenRouterResponse,
    streamResponse: generateOpenRouterResponse.streamResponse,
    getModelName: getConfiguredOpenRouterModel,
    isConfigured: isOpenRouterConfigured,
    supportsRag: true,
  },
}

export const SUPPORTED_PROVIDER_NAMES = Object.freeze(
  Object.keys(DEFAULT_PROVIDERS),
)

export function getProviderAdapterReadiness(providerName) {
  const isConfigured = DEFAULT_PROVIDERS[providerName]?.isConfigured
  if (typeof isConfigured !== 'function') {
    return null
  }
  return isConfigured() === true
}

export function createLLMProvider({
  providerName = process.env.LLM_PROVIDER?.trim() || 'gemini',
  providers = DEFAULT_PROVIDERS,
  modelName,
  modelCapabilities,
} = {}) {
  const name =
    typeof providerName === 'string' ? providerName.trim().toLowerCase() : ''
  const selectedProvider = providers[name]

  if (
    !selectedProvider ||
    typeof selectedProvider.generateResponse !== 'function' ||
    typeof selectedProvider.getModelName !== 'function'
  ) {
    throw new AIProviderError(
      `The configured chat provider "${providerName}" is not supported.`,
      'LLM_PROVIDER_UNSUPPORTED',
    )
  }

  const selectedModelName =
    typeof modelName === 'string' && modelName.trim()
      ? modelName.trim()
      : selectedProvider.getModelName()
  const requestOptions =
    name === 'openrouter'
      ? {
          modelName: selectedModelName,
          providerRouting: {
            allow_fallbacks: false,
            max_price: { prompt: 0, completion: 0 },
          },
        }
      : modelName
        ? { modelName: selectedModelName }
        : null
  const withRequestOptions = (method) => {
    if (!method || !requestOptions) {
      return method
    }
    return (...args) => {
      const lastArgument = args.at(-1)
      if (
        args.length >= 5 &&
        lastArgument &&
        typeof lastArgument === 'object' &&
        !Array.isArray(lastArgument)
      ) {
        args[args.length - 1] = { ...lastArgument, ...requestOptions }
      } else {
        args.push(requestOptions)
      }
      return method(...args)
    }
  }

  return {
    name,
    generateResponse: withRequestOptions(selectedProvider.generateResponse),
    streamResponse: withRequestOptions(selectedProvider.streamResponse),
    validateAttachments(attachments = []) {
      if (
        name === 'openrouter' &&
        Array.isArray(modelCapabilities) &&
        !modelCapabilities.includes('image') &&
        attachments.some((attachment) => attachment.kind === 'image')
      ) {
        throw new AIProviderError(
          'The selected OpenRouter model cannot process images.',
          'OPENROUTER_VISION_UNAVAILABLE',
        )
      }
      if (typeof selectedProvider.validateAttachments === 'function') {
        return selectedProvider.validateAttachments(attachments, {
          modelName: selectedModelName,
        })
      }
    },
    getModelName: () => selectedModelName,
    supportsRag: selectedProvider.supportsRag === true,
  }
}

export const llmProvider = createLLMProvider()
