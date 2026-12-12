const STORAGE_KEY = 'orthoai.ai-selection'
const MODEL_SELECTION_ID = /^[A-Za-z0-9~][A-Za-z0-9._:/~+-]{0,299}$/
const PROVIDER_SELECTION_ID = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/
const PROVIDER_DEFAULT_PREFIX = '@provider-default:'

function isValidModelId(modelId) {
  return typeof modelId === 'string' && MODEL_SELECTION_ID.test(modelId)
}

function isValidCloudProvider(provider) {
  return (
    typeof provider === 'string' &&
    provider !== 'ollama' &&
    PROVIDER_SELECTION_ID.test(provider)
  )
}

export function getSavedAISelection(storage = globalThis.localStorage) {
  try {
    const saved = JSON.parse(storage.getItem(STORAGE_KEY))
    if (
      saved?.mode === 'local' &&
      (saved.provider === 'ollama' || !saved.provider)
    ) {
      return {
        mode: 'local',
        provider: 'ollama',
        ...(isValidModelId(saved.modelId) ? { modelId: saved.modelId } : {}),
      }
    }
    if (saved?.mode === 'cloud' && isValidCloudProvider(saved.provider)) {
      return {
        mode: 'cloud',
        provider: saved.provider,
        ...(isValidModelId(saved.modelId) ? { modelId: saved.modelId } : {}),
      }
    }
  } catch {
    return null
  }
  return null
}

export function saveAISelection(selection, storage = globalThis.localStorage) {
  try {
    const safeSelection =
      selection?.mode === 'local' && selection.provider === 'ollama'
        ? {
            mode: 'local',
            provider: 'ollama',
            ...(isValidModelId(selection.modelId)
              ? { modelId: selection.modelId }
              : {}),
          }
        : selection?.mode === 'cloud' &&
            isValidCloudProvider(selection.provider)
          ? {
              mode: 'cloud',
              provider: selection.provider,
              ...(isValidModelId(selection.modelId)
                ? { modelId: selection.modelId }
                : {}),
            }
          : null
    if (!safeSelection) {
      return false
    }
    storage.setItem(STORAGE_KEY, JSON.stringify(safeSelection))
    return true
  } catch {
    return false
  }
}

export function getDefaultAISelection(configuredProvider) {
  if (
    typeof configuredProvider === 'string' &&
    configuredProvider.toLowerCase() === 'ollama'
  ) {
    return { mode: 'local', provider: 'ollama' }
  }
  const provider = isValidCloudProvider(configuredProvider)
    ? configuredProvider
    : 'gemini'
  return {
    mode: 'cloud',
    provider,
  }
}

export function getProviderModelGroups(models, providerAvailability, mode) {
  const hosting = mode === 'local' ? 'local' : 'hosted'
  const configuredProviders =
    providerAvailability && typeof providerAvailability === 'object'
      ? providerAvailability
      : {}

  return Object.entries(configuredProviders)
    .filter(([, provider]) => provider?.hosting === hosting)
    .map(([providerId, provider]) => ({
      provider: providerId,
      displayName:
        typeof provider.displayName === 'string' && provider.displayName.trim()
          ? provider.displayName.trim()
          : providerId,
      enabled: provider.enabled !== false,
      available: provider.enabled !== false && provider.available === true,
      reason: provider.reason ?? null,
      status: provider.status,
      models: (Array.isArray(models) ? models : []).filter(
        (model) =>
          model?.provider === providerId &&
          model.hosting === hosting &&
          model.enabled === true,
      ),
    }))
}

export function getProviderDefaultSelectionValue(providerId) {
  return `${PROVIDER_DEFAULT_PREFIX}${providerId}`
}

export function getCombinedSelectionValue(selection, providerGroups) {
  const group = providerGroups.find(
    (provider) => provider.provider === selection?.provider,
  )
  const model = group?.models.find(
    (entry) =>
      group.available &&
      entry.available === true &&
      entry.id === selection?.modelId,
  )

  return model?.id ?? (group ? getProviderDefaultSelectionValue(group.provider) : '')
}

export function getAISelectionFromCombinedValue(value, providerGroups, mode) {
  if (typeof value !== 'string' || !value) {
    return null
  }

  if (value.startsWith(PROVIDER_DEFAULT_PREFIX)) {
    const provider = value.slice(PROVIDER_DEFAULT_PREFIX.length)
    const group = providerGroups.find(
      (entry) => entry.provider === provider && entry.available,
    )
    return group ? { mode, provider } : null
  }

  for (const group of providerGroups) {
    const model = group.models.find(
      (entry) =>
        group.available && entry.available === true && entry.id === value,
    )
    if (model) {
      return {
        mode: model.hosting === 'local' ? 'local' : 'cloud',
        provider: model.provider,
        modelId: model.id,
      }
    }
  }

  return null
}

export function getModelOptionLabel(model) {
  const pricingLabel =
    model.pricing?.status === 'verified_zero_cost'
      ? 'free tier, limits apply'
      : model.pricing?.status === 'local'
        ? 'local'
        : 'pricing unverified'
  return `${model.name} · ${pricingLabel}${
    model.available === false ? ' · unavailable' : ''
  }`
}
