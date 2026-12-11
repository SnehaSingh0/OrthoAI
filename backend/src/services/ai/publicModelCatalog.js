import {
  getConfiguredModelId,
  modelRegistry,
} from './modelRegistry.js'
import { openRouterModelDiscovery } from './openRouterModelDiscovery.js'

const SAFE_UNAVAILABLE_REASONS = new Set([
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

function safeReason(reason) {
  return SAFE_UNAVAILABLE_REASONS.has(reason) ? reason : 'service_unavailable'
}

function toPublicModel(model, providerStatus, options = {}) {
  const providerConfig = modelRegistry.providers[model.provider]
  const available =
    providerConfig.enabled &&
    model.enabled &&
    providerStatus?.available === true &&
    options.catalogVerified !== false
  const reason = available
    ? null
    : !providerConfig.enabled || !model.enabled
      ? 'disabled'
      : options.catalogVerified === false
        ? options.catalogReason ?? 'catalog_unavailable'
        : safeReason(providerStatus?.reason ?? 'not_configured')
  const pricing =
    model.pricing === 'local'
      ? { status: 'local' }
      : model.pricing === 'catalog-zero-only' && options.catalogVerified
        ? { status: 'verified_zero_cost' }
        : { status: 'unverified' }

  return {
    id: model.id,
    name: model.name,
    provider: model.provider,
    modelId: model.modelId,
    hosting: providerConfig.hosting,
    capabilities: model.capabilities,
    supportsStreaming: model.supportsStreaming,
    enabled: model.enabled && providerConfig.enabled,
    available,
    reason,
    pricing,
  }
}

function isSameOllamaModel(left, right) {
  return (
    left === right ||
    (typeof left === 'string' &&
      !left.includes(':') &&
      right === `${left}:latest`)
  )
}

export async function getPublicModelCatalog({
  providerStatuses = {},
  environment = process.env,
  discoverOpenRouterModels = () => openRouterModelDiscovery.discover(),
} = {}) {
  const publicModels = []
  let discoveredOpenRouterModels = []
  let openRouterCatalogReason = 'catalog_unavailable'
  try {
    discoveredOpenRouterModels = await discoverOpenRouterModels()
    openRouterCatalogReason = null
  } catch {
    openRouterCatalogReason = 'catalog_unavailable'
  }

  const discoveredById = new Map(
    discoveredOpenRouterModels.map((model) => [model.id, model]),
  )
  const emittedIds = new Set()

  for (const configuredModel of modelRegistry.models) {
    const model =
      configuredModel.provider === 'openrouter'
        ? discoveredById.get(configuredModel.id) ?? configuredModel
        : {
            ...configuredModel,
            modelId:
              getConfiguredModelId(configuredModel.provider, environment) ??
              configuredModel.modelId,
          }
    const isOpenRouter = configuredModel.provider === 'openrouter'
    const catalogVerified =
      !isOpenRouter || discoveredById.has(configuredModel.id)
    const catalogReason =
      !isOpenRouter
        ? undefined
        : openRouterCatalogReason ??
          (catalogVerified ? undefined : 'model_unavailable')
    let providerStatus = isOpenRouter
      ? {
          ...providerStatuses.openrouter,
          available:
            providerStatuses.openrouter?.available === true &&
            catalogVerified,
          reason: catalogReason ?? providerStatuses.openrouter?.reason,
        }
      : providerStatuses[configuredModel.provider]

    if (configuredModel.provider === 'ollama') {
      const configuredModelAvailable =
        providerStatuses.ollama?.configuredModelAvailable
      if (typeof configuredModelAvailable === 'boolean') {
        providerStatus = {
          ...providerStatuses.ollama,
          available: configuredModelAvailable,
          reason: configuredModelAvailable
            ? null
            : (providerStatuses.ollama?.reason ?? 'model_not_installed'),
        }
      }
    }

    publicModels.push(
      toPublicModel(model, providerStatus, {
        catalogVerified,
        catalogReason,
      }),
    )
    emittedIds.add(configuredModel.id)
  }

  const installedOllamaModels = Array.isArray(
    providerStatuses.ollama?.installedModels,
  )
    ? providerStatuses.ollama.installedModels
    : []
  for (const modelName of installedOllamaModels.slice(0, 100)) {
    if (
      typeof modelName !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,255}$/.test(modelName)
    ) {
      continue
    }
    const alreadyConfigured = publicModels.some(
      (model) =>
        model.provider === 'ollama' &&
        isSameOllamaModel(model.modelId, modelName),
    )
    if (alreadyConfigured) {
      continue
    }

    publicModels.push(
      toPublicModel(
        {
          id: `ollama:${modelName}`,
          name: `Ollama: ${modelName}`,
          provider: 'ollama',
          modelId: modelName,
          capabilities: ['text'],
          enabled: true,
          supportsStreaming: true,
          pricing: 'local',
        },
        {
          ...providerStatuses.ollama,
          available: providerStatuses.ollama?.serviceAvailable === true,
          reason:
            providerStatuses.ollama?.serviceAvailable === true
              ? null
              : providerStatuses.ollama?.reason,
        },
      ),
    )
  }

  for (const model of discoveredOpenRouterModels) {
    if (emittedIds.has(model.id)) {
      continue
    }
    publicModels.push(
      toPublicModel(model, providerStatuses.openrouter, {
        catalogVerified: true,
      }),
    )
  }

  return publicModels
}

export function sanitizePublicModel(model) {
  if (
    !model ||
    typeof model.id !== 'string' ||
    typeof model.name !== 'string' ||
    typeof model.provider !== 'string' ||
    typeof model.modelId !== 'string' ||
    !['hosted', 'local'].includes(model.hosting) ||
    !Array.isArray(model.capabilities) ||
    typeof model.supportsStreaming !== 'boolean' ||
    typeof model.enabled !== 'boolean' ||
    typeof model.available !== 'boolean' ||
    (model.reason !== null && typeof model.reason !== 'string') ||
    !['local', 'unverified', 'verified_zero_cost'].includes(
      model.pricing?.status,
    )
  ) {
    return null
  }

  return {
    id: model.id,
    name: model.name,
    provider: model.provider,
    modelId: model.modelId,
    hosting: model.hosting,
    capabilities: model.capabilities.filter((value) =>
      ['text', 'image'].includes(value),
    ),
    supportsStreaming: model.supportsStreaming,
    enabled: model.enabled,
    available: model.available,
    reason: model.reason,
    pricing: { status: model.pricing.status },
  }
}
