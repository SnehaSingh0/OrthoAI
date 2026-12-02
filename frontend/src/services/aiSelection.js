const STORAGE_KEY = 'orthoai.ai-selection'

export function getSavedAISelection(storage = globalThis.localStorage) {
  try {
    const saved = JSON.parse(storage.getItem(STORAGE_KEY))
    if (
      saved?.mode === 'local' &&
      (saved.provider === 'ollama' || !saved.provider)
    ) {
      return { mode: 'local', provider: 'ollama' }
    }
    if (
      saved?.mode === 'cloud' &&
      ['gemini', 'openai', 'groq'].includes(saved.provider)
    ) {
      return { mode: 'cloud', provider: saved.provider }
    }
  } catch {
    return null
  }
  return null
}

export function saveAISelection(selection, storage = globalThis.localStorage) {
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(selection))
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
    provider: ['openai', 'groq'].includes(configuredProvider)
      ? configuredProvider
      : 'gemini',
  }
}
