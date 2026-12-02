import { AIProviderError } from './aiProviderError.js'
import {
  generateGeminiResponse,
  getConfiguredGeminiModel,
} from './geminiService.js'
import {
  generateOllamaResponse,
  getConfiguredOllamaModel,
  validateOllamaAttachments,
} from './ollamaService.js'
import {
  generateOpenAIResponse,
  getConfiguredOpenAIModel,
} from './openaiService.js'
import {
  generateGroqResponse,
  getConfiguredGroqModel,
  validateGroqAttachments,
} from './groqService.js'

const DEFAULT_PROVIDERS = {
  gemini: {
    generateResponse: generateGeminiResponse,
    streamResponse: generateGeminiResponse.streamResponse,
    getModelName: getConfiguredGeminiModel,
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
    supportsRag: true,
  },
  groq: {
    generateResponse: generateGroqResponse,
    streamResponse: generateGroqResponse.streamResponse,
    validateAttachments: validateGroqAttachments,
    getModelName: getConfiguredGroqModel,
    supportsRag: true,
  },
}

export const SUPPORTED_PROVIDER_NAMES = Object.freeze(
  Object.keys(DEFAULT_PROVIDERS),
)

export function createLLMProvider({
  providerName = process.env.LLM_PROVIDER?.trim() || 'gemini',
  providers = DEFAULT_PROVIDERS,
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

  return {
    name,
    generateResponse: selectedProvider.generateResponse,
    streamResponse: selectedProvider.streamResponse,
    validateAttachments: selectedProvider.validateAttachments,
    getModelName: selectedProvider.getModelName,
    supportsRag: selectedProvider.supportsRag === true,
  }
}

export const llmProvider = createLLMProvider()
