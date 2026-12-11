const EMBEDDING_PROVIDER_LABELS = Object.freeze({
  gemini: 'Gemini',
  openai: 'OpenAI',
  ollama: 'Ollama',
})

const REASON_MESSAGES = Object.freeze({
  configuration_invalid: 'the embedding configuration is invalid',
  embedding_model_not_installed: 'the embedding model is not installed',
  embedding_profile_unavailable: 'no matching indexed embedding profile exists',
  embedding_provider_not_configured: 'the embedding provider is not configured',
  service_unavailable: 'the embedding service is unavailable',
})

export function getRagReadinessWarning(ragEmbedding) {
  if (!ragEmbedding || ragEmbedding.available === true) {
    return null
  }

  const provider =
    EMBEDDING_PROVIDER_LABELS[ragEmbedding.provider] ?? 'Configured'
  const model = ragEmbedding.model ? ` (${ragEmbedding.model})` : ''
  const reason =
    REASON_MESSAGES[ragEmbedding.reason] ??
    'the embedding service is unavailable'

  return `Orthopedic retrieval is unavailable: ${provider} embeddings${model}; ${reason}.`
}
