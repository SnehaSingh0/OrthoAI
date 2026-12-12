const apiBaseUrl = import.meta.env?.VITE_API_BASE_URL

const PROVIDER_STATUSES = new Set([
  'available',
  'configured',
  'not_configured',
  'temporarily_unavailable',
  'rate_limited',
  'quota_exceeded',
])
const PROVIDER_ID_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/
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

function isProviderId(value) {
  return typeof value === 'string' && PROVIDER_ID_PATTERN.test(value)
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

function sanitizeProviderStatus(data, name) {
  const provider = data.providers?.[name]
  const enabled = provider?.enabled !== false
  const available = provider?.available === true && enabled
  const allowedReasons = new Set([
    'not_configured',
    'embedding_provider_not_configured',
    'embedding_profile_unavailable',
    'configuration_invalid',
    'model_not_configured',
    'model_not_installed',
    'catalog_unavailable',
    'model_unavailable',
    'disabled',
    'service_unavailable',
  ])
  const reason = enabled
    ? getProviderReason(provider?.reason, available, allowedReasons)
    : 'disabled'
  const result = {
    available,
    reason,
    status: getProviderStatus(provider?.status, available, reason),
  }
  if (
    typeof provider?.displayName === 'string' &&
    provider.displayName.trim() &&
    provider.displayName.length <= 100
  ) {
    result.displayName = provider.displayName
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .trim()
  }
  if (['hosted', 'local'].includes(provider?.hosting)) {
    result.hosting = provider.hosting
  }
  if (typeof provider?.enabled === 'boolean') {
    result.enabled = provider.enabled
  }
  for (const field of [
    'embeddingModelAvailable',
    'embeddingProfileAvailable',
  ]) {
    if (
      typeof provider?.[field] === 'boolean' ||
      (name === 'ollama' && field === 'embeddingProfileAvailable')
    ) {
      result[field] = provider?.[field] === true
    }
  }
  if ('embeddingReason' in (provider ?? {})) {
    result.embeddingReason = allowedReasons.has(provider.embeddingReason)
      ? provider.embeddingReason
      : 'service_unavailable'
  }
  if (isProviderId(provider?.embeddingProvider)) {
    result.embeddingProvider = provider.embeddingProvider
  }
  return result
}

function sanitizeModel(model, providerIds) {
  if (
    typeof model?.id !== 'string' ||
    !/^[A-Za-z0-9~][A-Za-z0-9._:/~+-]{0,299}$/.test(model.id) ||
    typeof model?.name !== 'string' ||
    !model.name.trim() ||
    model.name.length > 160 ||
    !providerIds.has(model?.provider) ||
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

  const provider = isProviderId(status.provider) ? status.provider : null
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
      const rawProviders =
        data?.providers &&
        typeof data.providers === 'object' &&
        !Array.isArray(data.providers)
          ? data.providers
          : {}
      const providerIds = new Set(
        Object.keys(rawProviders).filter(isProviderId),
      )
      if (
        !isProviderId(data?.configuredProvider) ||
        !providerIds.has(data.configuredProvider)
      ) {
        throw new Error('Provider configuration could not be checked.')
      }

      const providers = Object.fromEntries(
        [...providerIds].map((providerName) => [
          providerName,
          sanitizeProviderStatus(data, providerName),
        ]),
      )

      return {
        configuredProvider: data.configuredProvider,
        supportsRequestSelection: data.supportsRequestSelection === true,
        providers,
        ragEmbedding: sanitizeRagEmbeddingStatus(data.ragEmbedding),
        models: Array.isArray(data.models)
          ? data.models
              .map((model) => sanitizeModel(model, providerIds))
              .filter(Boolean)
          : [],
      }
    },
  }
}

export function sanitizeRuntimeProviderStatus(providerStatus) {
  if (
    !isProviderId(providerStatus?.provider) ||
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
