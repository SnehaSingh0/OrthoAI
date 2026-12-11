import {
  getProviderConfig,
  modelRegistry,
} from './modelRegistry.js'
import { AIProviderError } from './aiProviderError.js'
import {
  getInstalledOllamaModelNames as discoverInstalledOllamaModels,
} from './ollamaService.js'

const CATALOG_TIMEOUT_MS = 5000
const CATALOG_CACHE_MS = 60_000
const MAX_CATALOG_RESPONSE_CHARACTERS = 5 * 1024 * 1024
const MODEL_ID_PATTERN = /^[A-Za-z0-9~][A-Za-z0-9._:/~+-]{0,255}$/

function isZeroPrice(value) {
  return (
    (typeof value === 'string' || typeof value === 'number') &&
    String(value).trim() !== '' &&
    Number(value) === 0
  )
}

function hasOnlyZeroPricing(pricing) {
  if (
    !pricing ||
    typeof pricing !== 'object' ||
    Array.isArray(pricing)
  ) {
    return false
  }
  const prices = Object.values(pricing)
  return prices.length > 0 && prices.every(isZeroPrice)
}

function cleanDisplayName(value) {
  return typeof value === 'string'
    ? value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 160)
    : ''
}

function isUsableChatModel(model) {
  const description =
    typeof model?.description === 'string' ? model.description : ''
  return (
    model &&
    typeof model.id === 'string' &&
    MODEL_ID_PATTERN.test(model.id) &&
    cleanDisplayName(model.name) &&
    hasOnlyZeroPricing(model.pricing) &&
    Array.isArray(model.architecture?.input_modalities) &&
    model.architecture.input_modalities.includes('text') &&
    Array.isArray(model.architecture?.output_modalities) &&
    model.architecture.output_modalities.length === 1 &&
    model.architecture.output_modalities[0] === 'text' &&
    Array.isArray(model.endpoints) &&
    model.endpoints.includes('/api/v1/chat/completions') &&
    !/never generates text|only returns (?:the )?tool/i.test(description)
  )
}

function toDiscoveredModel(model) {
  return {
    id: `openrouter:${model.id}`,
    name: cleanDisplayName(model.name),
    provider: 'openrouter',
    modelId: model.id,
    hosting: 'hosted',
    capabilities: ['text'],
    supportsStreaming: true,
    enabled: true,
    pricing: 'catalog-zero-only',
    availability: 'available',
  }
}

export function createOpenRouterModelDiscovery({
  fetchImpl = globalThis.fetch,
  now = Date.now,
  cacheDurationMs = CATALOG_CACHE_MS,
  timeoutMs = CATALOG_TIMEOUT_MS,
} = {}) {
  let cachedModels = []
  let cacheExpiresAt = 0
  let inFlight

  async function discover({ forceRefresh = false } = {}) {
    if (typeof fetchImpl !== 'function') {
      throw new Error('OpenRouter model discovery is unavailable.')
    }
    if (!forceRefresh && cacheExpiresAt > now()) {
      return cachedModels
    }
    if (inFlight) {
      return inFlight
    }

    inFlight = (async () => {
      const endpoint = getProviderConfig('openrouter')?.baseUrl
      if (!endpoint || endpoint !== 'https://openrouter.ai/api/v1') {
        throw new Error('OpenRouter model discovery configuration is invalid.')
      }
      const controller = new AbortController()
      const timeout = setTimeout(() => controller.abort(), timeoutMs)
      try {
        const response = await fetchImpl(
          `${endpoint}/models?output_modalities=text&limit=1000`,
          {
            method: 'GET',
            headers: { accept: 'application/json' },
            signal: controller.signal,
          },
        )
        if (!response.ok) {
          throw new Error('OpenRouter model discovery is unavailable.')
        }
        const body = await response.text()
        if (body.length > MAX_CATALOG_RESPONSE_CHARACTERS) {
          throw new Error('OpenRouter model catalogue exceeded the safe size limit.')
        }
        let payload
        try {
          payload = JSON.parse(body)
        } catch {
          throw new Error('OpenRouter returned an invalid model catalogue.')
        }
        if (!Array.isArray(payload?.data) || payload.data.length > 1000) {
          throw new Error('OpenRouter returned an invalid model catalogue.')
        }

        const modelsById = new Map()
        for (const model of payload.data) {
          if (isUsableChatModel(model)) {
            modelsById.set(model.id, toDiscoveredModel(model))
          }
        }
        const models = [...modelsById.values()]
        cachedModels = models
        cacheExpiresAt = now() + cacheDurationMs
        return models
      } catch (error) {
        if (controller.signal.aborted || error?.name === 'AbortError') {
          throw new Error('OpenRouter model discovery timed out.')
        }
        throw error
      } finally {
        clearTimeout(timeout)
        inFlight = undefined
      }
    })()
    return inFlight
  }

  return { discover }
}

export const openRouterModelDiscovery = createOpenRouterModelDiscovery()

export async function resolveSelectableModel(
  modelId,
  { getInstalledOllamaModelNames = discoverInstalledOllamaModels } = {},
) {
  if (
    typeof modelId === 'string' &&
    modelId.startsWith('ollama:') &&
    modelRegistry.providers.ollama.enabled
  ) {
    const installedModelName = modelId.slice('ollama:'.length)
    if (!MODEL_ID_PATTERN.test(installedModelName)) {
      return null
    }

    let installedModels
    try {
      installedModels = await getInstalledOllamaModelNames()
    } catch (error) {
      throw new AIProviderError(
        'The local Ollama model list could not be checked.',
        'OLLAMA_CATALOG_UNAVAILABLE',
        { cause: error },
      )
    }
    if (!installedModels.includes(installedModelName)) {
      return null
    }
    return {
      id: modelId,
      name: `Ollama: ${installedModelName}`,
      provider: 'ollama',
      modelId: installedModelName,
      hosting: 'local',
      capabilities: ['text'],
      supportsStreaming: true,
      enabled: true,
      pricing: 'local',
    }
  }

  const configuredModel = modelRegistry.models.find(
    (model) => model.id === modelId,
  )
  if (
    configuredModel &&
    (!configuredModel.enabled ||
      !modelRegistry.providers[configuredModel.provider]?.enabled)
  ) {
    return null
  }
  const staticModel = configuredModel?.enabled ? configuredModel : null
  if (staticModel && staticModel.provider !== 'openrouter') {
    return {
      ...staticModel,
      modelId:
        modelRegistry.providers[staticModel.provider].modelEnv
          ? process.env[
              modelRegistry.providers[staticModel.provider].modelEnv
            ]?.trim() || staticModel.modelId
          : staticModel.modelId,
      hosting: modelRegistry.providers[staticModel.provider].hosting,
    }
  }

  if (
    (staticModel && staticModel.provider !== 'openrouter') ||
    !modelRegistry.providers.openrouter.enabled ||
    typeof modelId !== 'string' ||
    !modelId.startsWith('openrouter:')
  ) {
    return null
  }

  let discovered
  try {
    discovered = await openRouterModelDiscovery.discover()
  } catch (error) {
    throw new AIProviderError(
      'OpenRouter model pricing could not be verified.',
      'OPENROUTER_CATALOG_UNAVAILABLE',
      { cause: error },
    )
  }
  return discovered.find((model) => model.id === modelId) ?? null
}
