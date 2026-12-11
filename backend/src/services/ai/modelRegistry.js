import { readFileSync } from 'node:fs'

const MODEL_REGISTRY_URL = new URL(
  '../../config/model-registry.json',
  import.meta.url,
)
const SUPPORTED_ADAPTERS = new Set([
  'gemini',
  'openai',
  'groq',
  'ollama',
  'openrouter',
])
const SUPPORTED_HOSTING = new Set(['hosted', 'local'])
const SUPPORTED_CAPABILITIES = new Set(['text', 'image'])
const SUPPORTED_PRICING = new Set([
  'unverified',
  'local',
  'catalog-zero-only',
])
const IDENTIFIER_PATTERN = /^[A-Za-z0-9~][A-Za-z0-9._:/~+-]{0,255}$/
const ENVIRONMENT_VARIABLE_PATTERN = /^[A-Z][A-Z0-9_]{0,127}$/

function isNonEmptyString(value, maximumLength = 200) {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= maximumLength
  )
}

export function validateModelRegistry(registry) {
  if (
    !registry ||
    registry.version !== 1 ||
    !registry.providers ||
    typeof registry.providers !== 'object' ||
    Array.isArray(registry.providers) ||
    !Array.isArray(registry.models)
  ) {
    throw new TypeError('The AI model registry has an invalid structure.')
  }

  const providerIds = new Set(Object.keys(registry.providers))
  for (const [providerId, provider] of Object.entries(registry.providers)) {
    if (
      !IDENTIFIER_PATTERN.test(providerId) ||
      !provider ||
      !SUPPORTED_ADAPTERS.has(provider.adapter) ||
      providerId !== provider.adapter ||
      !SUPPORTED_HOSTING.has(provider.hosting) ||
      typeof provider.enabled !== 'boolean'
    ) {
      throw new TypeError(`The AI model registry provider "${providerId}" is invalid.`)
    }

    if (
      provider.credentialEnv !== undefined &&
      !ENVIRONMENT_VARIABLE_PATTERN.test(provider.credentialEnv)
    ) {
      throw new TypeError(
        `The AI model registry provider "${providerId}" has an invalid credential reference.`,
      )
    }

    if (
      provider.modelEnv !== undefined &&
      !ENVIRONMENT_VARIABLE_PATTERN.test(provider.modelEnv)
    ) {
      throw new TypeError(
        `The AI model registry provider "${providerId}" has an invalid model reference.`,
      )
    }

    if (
      provider.defaultModelId !== undefined &&
      (!isNonEmptyString(provider.defaultModelId, 256) ||
        !IDENTIFIER_PATTERN.test(provider.defaultModelId))
    ) {
      throw new TypeError(
        `The AI model registry provider "${providerId}" has an invalid default model.`,
      )
    }

    if (
      provider.discovery !== undefined &&
      (provider.adapter !== 'openrouter' ||
        provider.discovery !== 'openrouter-zero-priced-chat')
    ) {
      throw new TypeError(
        `The AI model registry provider "${providerId}" has an unsupported discovery configuration.`,
      )
    }

    if (
      provider.baseUrl !== undefined &&
      (provider.adapter !== 'openrouter' ||
        !isNonEmptyString(provider.baseUrl, 500) ||
        !isHttpsUrl(provider.baseUrl))
    ) {
      throw new TypeError(
        `The AI model registry provider "${providerId}" has an invalid endpoint.`,
      )
    }
    if (provider.adapter === 'openrouter' && !provider.baseUrl) {
      throw new TypeError('The OpenRouter endpoint must use its fixed HTTPS API origin.')
    }
    if (provider.adapter === 'openrouter') {
      const endpoint = new URL(provider.baseUrl)
      if (
        endpoint.origin !== 'https://openrouter.ai' ||
        endpoint.pathname !== '/api/v1' ||
        endpoint.username ||
        endpoint.password ||
        endpoint.search ||
        endpoint.hash
      ) {
        throw new TypeError('The OpenRouter endpoint must use its fixed HTTPS API origin.')
      }
    }
  }

  const modelIds = new Set()
  for (const model of registry.models) {
    if (
      !model ||
      !isNonEmptyString(model.id, 300) ||
      !IDENTIFIER_PATTERN.test(model.id) ||
      modelIds.has(model.id) ||
      !isNonEmptyString(model.name, 160) ||
      !providerIds.has(model.provider) ||
      !isNonEmptyString(model.modelId, 256) ||
      !IDENTIFIER_PATTERN.test(model.modelId) ||
      !Array.isArray(model.capabilities) ||
      model.capabilities.length === 0 ||
      !model.capabilities.includes('text') ||
      model.capabilities.some(
        (capability) => !SUPPORTED_CAPABILITIES.has(capability),
      ) ||
      typeof model.supportsStreaming !== 'boolean' ||
      typeof model.enabled !== 'boolean' ||
      !SUPPORTED_PRICING.has(model.pricing)
    ) {
      throw new TypeError('The AI model registry contains an invalid model entry.')
    }
    if (
      registry.providers[model.provider].hosting === 'local' &&
      model.pricing !== 'local'
    ) {
      throw new TypeError('Local model entries must use local pricing classification.')
    }
    if (
      registry.providers[model.provider].hosting === 'hosted' &&
      model.pricing === 'local'
    ) {
      throw new TypeError('Hosted model entries cannot use local pricing classification.')
    }
    modelIds.add(model.id)
  }

  if (registry.models.length < 8) {
    throw new TypeError('The AI model registry must contain at least eight model entries.')
  }

  return registry
}

function isHttpsUrl(value) {
  try {
    return new URL(value).protocol === 'https:'
  } catch {
    return false
  }
}

function loadModelRegistry() {
  const contents = readFileSync(MODEL_REGISTRY_URL, 'utf8')
  return validateModelRegistry(JSON.parse(contents))
}

export const modelRegistry = loadModelRegistry()

export function getProviderConfig(providerId) {
  return modelRegistry.providers[providerId] ?? null
}

export function getConfiguredModelId(providerId, environment = process.env) {
  const provider = getProviderConfig(providerId)
  if (!provider) {
    return null
  }
  const configuredValue = provider.modelEnv
    ? environment[provider.modelEnv]
    : undefined
  const configured =
    typeof configuredValue === 'string' ? configuredValue.trim() : ''
  const modelId = configured || provider.defaultModelId || null
  if (
    modelId !== null &&
    (!isNonEmptyString(modelId, 256) || !IDENTIFIER_PATTERN.test(modelId))
  ) {
    throw new TypeError(
      `The configured model for provider "${providerId}" is invalid.`,
    )
  }
  return modelId
}

export function getStaticModelById(modelId) {
  return (
    modelRegistry.models.find(
      (model) => model.id === modelId && model.enabled,
    ) ?? null
  )
}

export function getStaticModelForProvider(providerId) {
  return (
    modelRegistry.models.find(
      (model) => model.provider === providerId && model.enabled,
    ) ?? null
  )
}

export function getRegistryCredential(providerId, environment = process.env) {
  const credentialEnv = getProviderConfig(providerId)?.credentialEnv
  const credential = credentialEnv ? environment[credentialEnv] : undefined
  return typeof credential === 'string' ? credential.trim() : ''
}
