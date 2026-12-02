export function getPrivacyDisclosure(modeOrProvider, selectedProvider) {
  const provider =
    selectedProvider ??
    (modeOrProvider === 'local' ? 'ollama' : modeOrProvider)

  if (provider === 'ollama') {
    return 'Local AI chat uses Ollama on the OrthoAI backend host. RAG retrieval uses RAG_EMBEDDING_PROVIDER when configured, otherwise it follows the chat provider; a compatible indexed profile is required and there is no automatic fallback. The selected embedding provider may be a cloud service. Privacy and database location depend on deployment configuration.'
  }

  if (provider === 'groq') {
    return 'Groq processes messages, conversation history, and supported text attachments. RAG query embeddings use the backend-configured RAG_EMBEDDING_PROVIDER (Gemini, OpenAI, or Ollama); this is separate from Groq and has no automatic fallback. Privacy depends on both providers and their configuration.'
  }

  if (provider !== 'gemini' && provider !== 'openai') {
    return 'The backend-configured AI provider processes messages, conversation history, and attachments. Privacy and data location depend on that provider and the deployment configuration.'
  }

  const providerName = provider === 'openai' ? 'OpenAI' : 'Gemini'
  return `Cloud AI uses ${providerName} to process messages, conversation history, and attachments. RAG query embeddings use RAG_EMBEDDING_PROVIDER when configured, otherwise they follow the chat provider; there is no automatic fallback. Privacy depends on both providers and their configuration.`
}
