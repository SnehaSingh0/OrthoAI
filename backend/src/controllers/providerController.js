import { isGeminiConfigured } from '../services/ai/geminiService.js'
import { isGroqConfigured } from '../services/ai/groqService.js'
import { checkOllamaAvailability } from '../services/ai/ollamaService.js'
import { isOpenAIConfigured } from '../services/ai/openaiService.js'
import {
  getProviderAdapterReadiness,
  llmProvider,
} from '../services/ai/llmProvider.js'
import knowledgeRepository from '../repositories/knowledgeRepository.js'
import {
  createEmbeddingService,
  getConfiguredEmbeddingProviderName,
  getConfiguredRagEmbeddingProviderName,
  SUPPORTED_EMBEDDING_PROVIDER_NAMES,
} from '../services/rag/embeddingService.js'
import {
  DEFAULT_GEMINI_EMBEDDING_DIMENSIONS,
  DEFAULT_GEMINI_EMBEDDING_MODEL,
} from '../services/rag/geminiEmbeddingProvider.js'
import { getConfiguredOllamaEmbeddingModel } from '../services/rag/ollamaEmbeddingProvider.js'
import { getPublicModelCatalog } from '../services/ai/publicModelCatalog.js'
import { isOpenRouterConfigured } from '../services/ai/openRouterService.js'
import { modelRegistry } from '../services/ai/modelRegistry.js'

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
  const serviceAvailable =
    status?.serviceAvailable === true ||
    (status?.serviceAvailable === undefined && status?.available === true)
  const configuredModelAvailable =
    status?.configuredModelAvailable ?? status?.available === true
  const installedModels = Array.isArray(status?.installedModels)
    ? [
        ...new Set(
          status.installedModels
            .filter(
              (name) =>
                typeof name === 'string' &&
                /^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,255}$/.test(name),
            )
            .slice(0, 100),
        ),
      ]
    : []
  const reason = serviceAvailable
    ? null
    : OLLAMA_UNAVAILABLE_REASONS.has(status?.reason)
      ? status.reason
      : 'service_unavailable'
  return {
    available: serviceAvailable,
    reason,
    serviceAvailable,
    configuredModelAvailable: configuredModelAvailable === true,
    installedModels,
    embeddingModelAvailable: status.embeddingModelAvailable === true,
  }
}

export function createProviderController({
  configuredProvider = llmProvider.name,
  registry = modelRegistry,
  checkProviderAdapter = getProviderAdapterReadiness,
  isGeminiReady = isGeminiConfigured,
  isOpenAIReady = isOpenAIConfigured,
  isGroqReady = isGroqConfigured,
  isOpenRouterReady = isOpenRouterConfigured,
  getModelCatalog = getPublicModelCatalog,
  checkOllama = checkOllamaAvailability,
  getRagEmbeddingProviderName = () =>
    getConfiguredRagEmbeddingProviderName(configuredProvider),
  getRagEmbeddingModelInfo = (providerName) =>
    createEmbeddingService({ providerName }).getModelInfo(),
  checkRagEmbeddingProfile = (profile) =>
    knowledgeRepository.hasCompatibleEmbeddingProfile(profile),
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
  checkOpenRouterEmbeddingProfile = async () => {
    const modelInfo = createEmbeddingService({
      providerName: 'gemini',
    }).getModelInfo()
    if (!modelInfo.provider || !modelInfo.embeddingModel) {
      return false
    }
    return knowledgeRepository.hasEmbeddingProfile({
      embeddingProvider: modelInfo.provider,
      embeddingModel: modelInfo.embeddingModel,
    })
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
      let openrouterConfigured = false
      let openrouterEmbeddingProfileAvailable = false
      let openrouterEmbeddingReason = 'not_configured'
      const openrouterEmbeddingProviderName =
        getConfiguredEmbeddingProviderName('gemini')
      let ollamaStatus
      let ollamaEmbeddingProfileAvailable = false
      let ollamaEmbeddingProfileCheckFailed = false
      let ragEmbedding = {
        provider: null,
        model: null,
        dimensions: null,
        available: false,
        reason: 'embedding_provider_not_configured',
      }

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
        openrouterConfigured = isOpenRouterReady()
      } catch {
        openrouterConfigured = false
      }

      try {
        ollamaStatus = safeOllamaStatus(await checkOllama())
      } catch {
        ollamaStatus = {
          available: false,
          reason: 'service_unavailable',
          serviceAvailable: false,
          configuredModelAvailable: false,
          installedModels: [],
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

      try {
        const embeddingProviderName = getRagEmbeddingProviderName()
        if (
          !SUPPORTED_EMBEDDING_PROVIDER_NAMES.includes(
            embeddingProviderName,
          )
        ) {
          ragEmbedding = {
            ...ragEmbedding,
            reason: embeddingProviderName
              ? 'configuration_invalid'
              : 'embedding_provider_not_configured',
          }
        } else {
          const modelInfo = getRagEmbeddingModelInfo(embeddingProviderName)
          const model = modelInfo?.model ?? null
          const dimensions =
            modelInfo?.dimensions ??
            (embeddingProviderName === 'gemini' &&
            model === DEFAULT_GEMINI_EMBEDDING_MODEL
              ? DEFAULT_GEMINI_EMBEDDING_DIMENSIONS
              : null)
          const embeddingProfile =
            modelInfo?.embeddingModel ??
            (embeddingProviderName === 'gemini' && model
              ? `gemini:${model}`
              : null)
          ragEmbedding = {
            provider: embeddingProviderName,
            model,
            dimensions,
            available: false,
            reason: 'service_unavailable',
          }

          if (!modelInfo?.provider || !model) {
            ragEmbedding.reason = 'configuration_invalid'
          } else if (
            (embeddingProviderName === 'gemini' && !geminiAvailable) ||
            (embeddingProviderName === 'openai' && !openaiAvailable)
          ) {
            ragEmbedding.reason = 'embedding_provider_not_configured'
          } else if (
            embeddingProviderName === 'ollama' &&
            !ollamaStatus.serviceAvailable
          ) {
            ragEmbedding.reason = 'service_unavailable'
          } else if (
            embeddingProviderName === 'ollama' &&
            !ollamaStatus.embeddingModelAvailable
          ) {
            ragEmbedding.reason = 'embedding_model_not_installed'
          } else {
            const profileAvailable =
              (await checkRagEmbeddingProfile({
                embeddingProvider: embeddingProviderName,
                embeddingModel: model,
                embeddingProfile,
                embeddingDimensions: dimensions,
              })) === true
            ragEmbedding.available = profileAvailable
            ragEmbedding.reason = profileAvailable
              ? null
              : 'embedding_profile_unavailable'
          }
        }
      } catch {
        ragEmbedding = {
          ...ragEmbedding,
          available: false,
          reason: 'service_unavailable',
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

      if (openrouterConfigured) {
        if (
          !SUPPORTED_EMBEDDING_PROVIDER_NAMES.includes(
            openrouterEmbeddingProviderName,
          )
        ) {
          openrouterEmbeddingReason = 'configuration_invalid'
        } else if (
          (openrouterEmbeddingProviderName === 'gemini' && !geminiAvailable) ||
          (openrouterEmbeddingProviderName === 'openai' && !openaiAvailable) ||
          (openrouterEmbeddingProviderName === 'ollama' &&
            (!ollamaStatus.available ||
              !ollamaStatus.embeddingModelAvailable))
        ) {
          openrouterEmbeddingReason = 'embedding_provider_not_configured'
        } else {
          try {
            openrouterEmbeddingProfileAvailable =
              (await checkOpenRouterEmbeddingProfile()) === true
            openrouterEmbeddingReason = openrouterEmbeddingProfileAvailable
              ? null
              : 'embedding_profile_unavailable'
          } catch {
            openrouterEmbeddingReason = 'service_unavailable'
          }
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

      const providers = {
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
        openrouter: {
          available: openrouterConfigured,
          reason: !openrouterConfigured
            ? 'not_configured'
            : null,
          status:
            openrouterConfigured
              ? 'configured'
              : 'not_configured',
          embeddingProfileAvailable: openrouterEmbeddingProfileAvailable,
          embeddingProvider: openrouterEmbeddingProviderName,
        },
      }
      for (const [providerName, providerConfig] of Object.entries(
        registry.providers,
      )) {
        if (Object.prototype.hasOwnProperty.call(providers, providerName)) {
          continue
        }

        let available = false
        let reason = 'not_configured'
        if (providerConfig.enabled) {
          try {
            const adapterReady = checkProviderAdapter(providerName)
            available = adapterReady === true
            reason = available
              ? null
              : adapterReady === null
                ? 'configuration_invalid'
                : 'not_configured'
          } catch {
            console.error('Provider readiness check failed.', {
              provider: providerName,
            })
            reason = 'service_unavailable'
          }
        }
        providers[providerName] = {
          available,
          reason,
          status: available ? 'configured' : 'not_configured',
        }
      }

      const models = await getModelCatalog({
        providerStatuses: {
          ...providers,
          ollama: {
            ...providers.ollama,
            serviceAvailable: ollamaStatus.serviceAvailable,
            configuredModelAvailable:
              ollamaStatus.configuredModelAvailable,
            installedModels: ollamaStatus.installedModels,
          },
        },
      })

      const publicProviders = Object.fromEntries(
        Object.entries(registry.providers).map(
          ([providerName, providerConfig]) => {
            const status = providers[providerName] ?? {
              available: false,
              reason: 'not_configured',
              status: 'not_configured',
            }
            return [
              providerName,
              {
                ...status,
                ...(providerConfig.displayName
                  ? { displayName: providerConfig.displayName }
                  : {}),
                ...(providerConfig.hosting
                  ? { hosting: providerConfig.hosting }
                  : {}),
                enabled: providerConfig.enabled === true,
                ...(providerConfig.enabled === false
                  ? {
                      available: false,
                      reason: 'disabled',
                      status: 'not_configured',
                    }
                  : {}),
              },
            ]
          },
        ),
      )

      return response.status(200).json({
        configuredProvider,
        supportsRequestSelection: true,
        providers: publicProviders,
        ragEmbedding,
        models,
      })
    },
  }
}

export const providerController = createProviderController()
