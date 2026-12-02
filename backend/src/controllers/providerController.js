import { isGeminiConfigured } from '../services/ai/geminiService.js'
import { isGroqConfigured } from '../services/ai/groqService.js'
import { checkOllamaAvailability } from '../services/ai/ollamaService.js'
import { isOpenAIConfigured } from '../services/ai/openaiService.js'
import { llmProvider } from '../services/ai/llmProvider.js'
import knowledgeRepository from '../repositories/knowledgeRepository.js'
import {
  createEmbeddingService,
  getConfiguredEmbeddingProviderName,
  SUPPORTED_EMBEDDING_PROVIDER_NAMES,
} from '../services/rag/embeddingService.js'
import { getConfiguredOllamaEmbeddingModel } from '../services/rag/ollamaEmbeddingProvider.js'

const OLLAMA_UNAVAILABLE_REASONS = new Set([
  'configuration_invalid',
  'model_not_configured',
  'model_not_installed',
  'service_unavailable',
])

const OLLAMA_EMBEDDING_UNAVAILABLE_REASONS = new Set([
  'embedding_model_not_installed',
  'embedding_profile_unavailable',
  'service_unavailable',
])

function safeOllamaStatus(status) {
  if (status?.available === true) {
    return {
      available: true,
      reason: null,
      embeddingModelAvailable: status.embeddingModelAvailable === true,
    }
  }

  const reason = OLLAMA_UNAVAILABLE_REASONS.has(status?.reason)
    ? status.reason
    : 'service_unavailable'
  return {
    available: false,
    reason,
    embeddingModelAvailable: status.embeddingModelAvailable === true,
  }
}

export function createProviderController({
  configuredProvider = llmProvider.name,
  isGeminiReady = isGeminiConfigured,
  isOpenAIReady = isOpenAIConfigured,
  isGroqReady = isGroqConfigured,
  checkOllama = checkOllamaAvailability,
  checkOllamaEmbeddingProfile = async () =>
    knowledgeRepository.hasEmbeddingProfile({
      embeddingProvider: 'ollama',
      embeddingModel: getConfiguredOllamaEmbeddingModel(),
    }),
  getGroqEmbeddingProviderName = () =>
    getConfiguredEmbeddingProviderName('groq'),
  checkGroqEmbeddingProfile = async () => {
    const embeddingProviderName =
      getConfiguredEmbeddingProviderName('groq')
    if (!SUPPORTED_EMBEDDING_PROVIDER_NAMES.includes(embeddingProviderName)) {
      return {
        available: false,
        reason: embeddingProviderName
          ? 'configuration_invalid'
          : 'embedding_provider_not_configured',
      }
    }

    const modelInfo = createEmbeddingService({
      providerName: 'groq',
    }).getModelInfo()
    if (!modelInfo.provider || !modelInfo.model) {
      return { available: false, reason: 'service_unavailable' }
    }

    return {
      available: await knowledgeRepository.hasEmbeddingProfile({
        embeddingProvider: modelInfo.provider,
        embeddingModel: modelInfo.model,
      }),
      reason: 'embedding_profile_unavailable',
    }
  },
} = {}) {
  return {
    async getProviderAvailability(_request, response) {
      let geminiAvailable = false
      let openaiAvailable = false
      let groqConfigured = false
      let groqEmbeddingProfileAvailable = false
      let groqEmbeddingReason = 'embedding_provider_not_configured'
      let groqEmbeddingProviderName = ''
      let ollamaStatus
      let ollamaEmbeddingProfileAvailable = false
      let ollamaEmbeddingProfileCheckFailed = false

      try {
        geminiAvailable = isGeminiReady()
      } catch {
        geminiAvailable = false
      }

      try {
        openaiAvailable = isOpenAIReady()
      } catch {
        openaiAvailable = false
      }

      try {
        groqConfigured = isGroqReady()
      } catch {
        groqConfigured = false
      }

      try {
        ollamaStatus = safeOllamaStatus(await checkOllama())
      } catch {
        ollamaStatus = {
          available: false,
          reason: 'service_unavailable',
          embeddingModelAvailable: false,
        }
      }

      if (ollamaStatus.available && ollamaStatus.embeddingModelAvailable) {
        try {
          ollamaEmbeddingProfileAvailable =
            (await checkOllamaEmbeddingProfile()) === true
        } catch {
          ollamaEmbeddingProfileAvailable = false
          ollamaEmbeddingProfileCheckFailed = true
        }
      }

      if (groqConfigured) {
        try {
          groqEmbeddingProviderName = getGroqEmbeddingProviderName()
          if (
            !SUPPORTED_EMBEDDING_PROVIDER_NAMES.includes(
              groqEmbeddingProviderName,
            )
          ) {
            groqEmbeddingReason = groqEmbeddingProviderName
              ? 'configuration_invalid'
              : 'embedding_provider_not_configured'
          } else {
            const embeddingProviderConfigured =
              (groqEmbeddingProviderName === 'gemini' &&
                geminiAvailable) ||
              (groqEmbeddingProviderName === 'openai' && openaiAvailable) ||
              (groqEmbeddingProviderName === 'ollama' &&
                ollamaStatus.available &&
                ollamaStatus.embeddingModelAvailable)

            if (!embeddingProviderConfigured) {
              groqEmbeddingReason =
                groqEmbeddingProviderName === 'ollama' &&
                !ollamaStatus.available
                  ? 'service_unavailable'
                  : 'embedding_provider_not_configured'
            } else {
              const status = await checkGroqEmbeddingProfile()
              if (typeof status === 'boolean') {
                groqEmbeddingProfileAvailable = status
                groqEmbeddingReason = status
                  ? null
                  : 'embedding_profile_unavailable'
              } else {
                groqEmbeddingProfileAvailable = status?.available === true
                groqEmbeddingReason = groqEmbeddingProfileAvailable
                  ? null
                  : [
                        'embedding_provider_not_configured',
                        'configuration_invalid',
                        'embedding_profile_unavailable',
                        'service_unavailable',
                      ].includes(status?.reason)
                    ? status.reason
                    : 'service_unavailable'
              }
            }
          }
        } catch {
          groqEmbeddingProfileAvailable = false
          groqEmbeddingReason = 'service_unavailable'
        }
      }

      let embeddingReason = null
      if (
        ollamaEmbeddingProfileCheckFailed ||
        (!ollamaStatus.available &&
          ollamaStatus.reason === 'service_unavailable')
      ) {
        embeddingReason = 'service_unavailable'
      } else if (!ollamaStatus.embeddingModelAvailable) {
        embeddingReason = 'embedding_model_not_installed'
      } else if (!ollamaEmbeddingProfileAvailable) {
        embeddingReason = 'embedding_profile_unavailable'
      }

      return response.status(200).json({
        configuredProvider,
        supportsRequestSelection: true,
        providers: {
          gemini: {
            available: geminiAvailable,
            reason: geminiAvailable ? null : 'not_configured',
            status: geminiAvailable ? 'configured' : 'not_configured',
          },
          openai: {
            available: openaiAvailable,
            reason: openaiAvailable ? null : 'not_configured',
            status: openaiAvailable ? 'configured' : 'not_configured',
          },
          groq: {
            available: groqConfigured && groqEmbeddingProfileAvailable,
            reason: !groqConfigured
              ? 'not_configured'
              : groqEmbeddingProfileAvailable
                ? null
                : groqEmbeddingReason,
            status:
              groqConfigured && groqEmbeddingProfileAvailable
                ? 'configured'
                : !groqConfigured
                  ? 'not_configured'
                  : 'temporarily_unavailable',
            embeddingProfileAvailable: groqEmbeddingProfileAvailable,
            embeddingReason: groqEmbeddingReason,
          },
          ollama: {
            available: ollamaStatus.available,
            reason: ollamaStatus.reason,
            status: ollamaStatus.available
              ? 'available'
              : 'temporarily_unavailable',
            embeddingModelAvailable: ollamaStatus.embeddingModelAvailable,
            embeddingProfileAvailable: ollamaEmbeddingProfileAvailable,
            embeddingReason: OLLAMA_EMBEDDING_UNAVAILABLE_REASONS.has(
              embeddingReason,
            )
              ? embeddingReason
              : 'service_unavailable',
          },
        },
      })
    },
  }
}

export const providerController = createProviderController()
