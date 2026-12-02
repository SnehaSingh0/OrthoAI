const apiBaseUrl = import.meta.env?.VITE_API_BASE_URL

const PROVIDER_STATUSES = new Set([
  'available',
  'configured',
  'not_configured',
  'temporarily_unavailable',
  'rate_limited',
  'quota_exceeded',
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
        !['gemini', 'openai', 'groq', 'ollama'].includes(
          data?.configuredProvider,
        )
      ) {
        throw new Error('Provider configuration could not be checked.')
      }

      return {
        configuredProvider: data.configuredProvider,
        supportsRequestSelection: data.supportsRequestSelection === true,
        providers: {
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
        },
      }
    },
  }
}

export function sanitizeRuntimeProviderStatus(providerStatus) {
  if (
    !['gemini', 'openai', 'groq', 'ollama'].includes(
      providerStatus?.provider,
    ) ||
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
