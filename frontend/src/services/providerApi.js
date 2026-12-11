const apiBaseUrl = import.meta.env?.VITE_API_BASE_URL

const PROVIDER_STATUSES = new Set([
  'available',
  'configured',
  'not_configured',
  'temporarily_unavailable',
  'rate_limited',
  'quota_exceeded',
])
const PROVIDER_IDS = new Set([
  'gemini',
  'openai',
  'groq',
  'ollama',
  'openrouter',
])
const MODEL_UNAVAILABLE_REASONS = new Set([
  'not_configured',
  'configuration_invalid',
  'model_not_configured',
  'model_not_installed',
  'service_unavailable',
  'embedding_provider_not_configured',
  'embedding_profile_unavailable',
  'catalog_unavailable',
  'model_unavailable',
  'disabled',
])
const RAG_UNAVAILABLE_REASONS = new Set([
  'configuration_invalid',
  'embedding_model_not_installed',
  'embedding_profile_unavailable',
  'embedding_provider_not_configured',
  'service_unavailable',
])
const MODEL_PRICING_STATUSES = new Set([
  'local',
  'unverified',
  'verified_zero_cost',
])

function getProviderReason(reason, available, allowedReasons) {
  if (available) {
    return null
  }
  return allowedReasons.has(reason) ? reason : 'not_configured'
}

function getProviderStatus(status, available, reason) {
  if (PROVIDER_STATUSES.has(status)) {
    return status
  }
  if (available) {
    return 'available'
  }
  return reason === 'not_configured' ? 'not_configured' : 'temporarily_unavailable'
}

function getCloudProvider(data, name) {
  const provider = data.providers?.[name]
  const available = provider?.available === true
  const allowedReasons = new Set([
    'not_configured',
    'embedding_provider_not_configured',
    'embedding_profile_unavailable',
    'configuration_invalid',
    'service_unavailable',
  ])
  const reason = getProviderReason(provider?.reason, available, allowedReasons)
  return {
    available,
    reason,
    status: getProviderStatus(provider?.status, available, reason),
    ...(name === 'groq'
      ? {
          embeddingProfileAvailable:
            provider?.embeddingProfileAvailable === true,
          embeddingReason: allowedReasons.has(provider?.embeddingReason)
            ? provider.embeddingReason
            : 'service_unavailable',
        }
      : {}),
  }
}

function sanitizeModel(model) {
  if (
    typeof model?.id !== 'string' ||
    !/^[A-Za-z0-9~][A-Za-z0-9._:/~+-]{0,299}$/.test(model.id) ||
    typeof model?.name !== 'string' ||
    !model.name.trim() ||
    model.name.length > 160 ||
    !PROVIDER_IDS.has(model?.provider) ||
    typeof model?.modelId !== 'string' ||
    !/^[A-Za-z0-9~][A-Za-z0-9._:/~+-]{0,255}$/.test(model.modelId) ||
    !['hosted', 'local'].includes(model?.hosting) ||
    !Array.isArray(model?.capabilities) ||
    typeof model?.supportsStreaming !== 'boolean' ||
    typeof model?.enabled !== 'boolean' ||
    typeof model?.available !== 'boolean' ||
    (model?.reason !== null &&
      !MODEL_UNAVAILABLE_REASONS.has(model?.reason)) ||
    !MODEL_PRICING_STATUSES.has(model?.pricing?.status)
  ) {
    return null
  }

  const capabilities = model.capabilities.filter((capability) =>
    ['text', 'image'].includes(capability),
  )
  if (capabilities.length === 0) {
    return null
  }

  return {
    id: model.id,
    name: model.name.replace(/[\u0000-\u001f\u007f]/g, '').trim(),
    provider: model.provider,
    modelId: model.modelId,
    hosting: model.hosting,
    capabilities,
    supportsStreaming: model.supportsStreaming,
    enabled: model.enabled,
    available: model.available,
    reason: model.reason,
    pricing: { status: model.pricing.status },
  }
}

function sanitizeRagEmbeddingStatus(status) {
  if (!status || typeof status.available !== 'boolean') {
    return null
  }

  const provider = PROVIDER_IDS.has(status.provider) ? status.provider : null
  const model =
    typeof status.model === 'string' &&
    /^[A-Za-z0-9~][A-Za-z0-9._:/~+-]{0,255}$/.test(status.model)
      ? status.model
      : null
  const dimensions =
    Number.isInteger(status.dimensions) && status.dimensions > 0
      ? status.dimensions
      : null

  return {
    provider,
    model,
    dimensions,
    available: status.available,
    reason: status.available
      ? null
      : RAG_UNAVAILABLE_REASONS.has(status.reason)
        ? status.reason
        : 'service_unavailable',
  }
}

export function createProviderApi({
  baseUrl = apiBaseUrl,
  fetchRequest = fetch,
} = {}) {
  return {
    async fetchProviderAvailability() {
      if (!baseUrl) {
        throw new Error('Backend URL is not configured.')
      }

      let response
      try {
        response = await fetchRequest(
          `${baseUrl.replace(/\/+$/, '')}/api/providers`,
          { method: 'GET', credentials: 'include' },
        )
      } catch {
        throw new Error('Provider configuration could not be checked.')
      }

      if (!response.ok) {
        throw new Error('Provider configuration could not be checked.')
      }

      const data = await response.json().catch(() => null)
      if (
        !PROVIDER_IDS.has(data?.configuredProvider)
      ) {
        throw new Error('Provider configuration could not be checked.')
      }

      const providers = {
        gemini: getCloudProvider(data, 'gemini'),
        openai: getCloudProvider(data, 'openai'),
        groq: getCloudProvider(data, 'groq'),
        ollama: {
          available: data.providers?.ollama?.available === true,
          reason: getProviderReason(
            data.providers?.ollama?.reason,
            data.providers?.ollama?.available === true,
            new Set([
              'configuration_invalid',
              'model_not_configured',
              'model_not_installed',
              'service_unavailable',
            ]),
          ),
          status: getProviderStatus(
            data.providers?.ollama?.status,
            data.providers?.ollama?.available === true,
            data.providers?.ollama?.reason,
          ),
          embeddingProfileAvailable:
            data.providers?.ollama?.embeddingProfileAvailable === true,
        },
        openrouter: getCloudProvider(data, 'openrouter'),
      }

      return {
        configuredProvider: data.configuredProvider,
        supportsRequestSelection: data.supportsRequestSelection === true,
        providers,
        ragEmbedding: sanitizeRagEmbeddingStatus(data.ragEmbedding),
        models: Array.isArray(data.models)
          ? data.models.map(sanitizeModel).filter(Boolean)
          : [],
      }
    },
  }
}

export function sanitizeRuntimeProviderStatus(providerStatus) {
  if (
    !PROVIDER_IDS.has(providerStatus?.provider) ||
    !PROVIDER_STATUSES.has(providerStatus?.status)
  ) {
    return null
  }
  return {
    provider: providerStatus.provider,
    status: providerStatus.status,
  }
}

export const { fetchProviderAvailability } = createProviderApi()
