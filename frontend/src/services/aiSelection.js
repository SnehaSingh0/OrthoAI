const STORAGE_KEY = 'orthoai.ai-selection'
const CLOUD_PROVIDERS = ['gemini', 'openai', 'groq', 'openrouter']
const MODEL_SELECTION_ID = /^[A-Za-z0-9~][A-Za-z0-9._:/~+-]{0,299}$/

function isValidModelId(modelId) {
  return typeof modelId === 'string' && MODEL_SELECTION_ID.test(modelId)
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
    if (
      saved?.mode === 'cloud' &&
      CLOUD_PROVIDERS.includes(saved.provider)
    ) {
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
            CLOUD_PROVIDERS.includes(selection.provider)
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
  if (configuredProvider === 'ollama') {
    return { mode: 'local', provider: 'ollama' }
  }
  return {
    mode: 'cloud',
    provider: ['openai', 'groq', 'openrouter'].includes(configuredProvider)
      ? configuredProvider
      : 'gemini',
  }
}
