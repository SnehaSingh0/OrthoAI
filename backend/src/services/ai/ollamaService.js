import { AIProviderError } from './aiProviderError.js'
import { buildConversationMessages } from './conversationFormatter.js'
import { ORTHOPEDIC_SYSTEM_INSTRUCTION } from './systemInstruction.js'
import { getConfiguredOllamaEmbeddingModel } from '../rag/ollamaEmbeddingProvider.js'

const DEFAULT_OLLAMA_MODEL = 'llama3.2'
const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434'
const DEFAULT_OLLAMA_TIMEOUT_MS = 120000

export class OllamaServiceError extends AIProviderError {
  constructor(message, code, options) {
    super(message, code, options)
    this.name = 'OllamaServiceError'
  }
}

export function getConfiguredOllamaModel() {
  return process.env.OLLAMA_MODEL?.trim() || DEFAULT_OLLAMA_MODEL
}

function getLocalOllamaEndpoint(baseUrl) {
  let url
  try {
    url = new URL(baseUrl)
  } catch (error) {
    throw new OllamaServiceError(
      'Ollama configuration is invalid.',
      'OLLAMA_CONFIGURATION_INVALID',
      { cause: error },
    )
  }

  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1', '::1'].includes(hostname) ||
    url.username ||
    url.password
  ) {
    throw new OllamaServiceError(
      'Ollama must use a local service URL.',
      'OLLAMA_CONFIGURATION_INVALID',
    )
  }

  return `${url.origin.replace(/\/+$/, '')}/api/chat`
}

function getLocalOllamaShowEndpoint(baseUrl) {
  const chatEndpoint = getLocalOllamaEndpoint(baseUrl)
  return `${chatEndpoint.slice(0, -'/api/chat'.length)}/api/show`
}

function getLocalOllamaTagsEndpoint(baseUrl) {
  const chatEndpoint = getLocalOllamaEndpoint(baseUrl)
  return `${chatEndpoint.slice(0, -'/api/chat'.length)}/api/tags`
}

function isMissingModel(status, message) {
  return (
    status === 404 ||
    /model.{0,30}(not found|does not exist)|pull.{0,20}model/i.test(message)
  )
}

function isConfiguredModelListed(models, configuredModel) {
  const configuredName = configuredModel.trim()
  return models.some((model) => {
    if (model?.name === configuredName) {
      return true
    }
    return (
      !configuredName.includes(':') &&
      model?.name === `${configuredName}:latest`
    )
  })
}

export async function checkOllamaAvailability({
  fetchImpl = globalThis.fetch,
  getBaseUrl = () =>
    process.env.OLLAMA_BASE_URL?.trim() || DEFAULT_OLLAMA_BASE_URL,
  getModelName = getConfiguredOllamaModel,
  getEmbeddingModelName = getConfiguredOllamaEmbeddingModel,
  timeoutMs = 1000,
} = {}) {
  if (typeof fetchImpl !== 'function') {
    return {
      available: false,
      reason: 'service_unavailable',
      embeddingModelAvailable: false,
    }
  }

  const model = getModelName()
  if (typeof model !== 'string' || !model.trim()) {
    return {
      available: false,
      reason: 'model_not_configured',
      embeddingModelAvailable: false,
    }
  }
  const embeddingModel = getEmbeddingModelName()
  if (typeof embeddingModel !== 'string' || !embeddingModel.trim()) {
    return {
      available: false,
      reason: 'model_not_configured',
      embeddingModelAvailable: false,
    }
  }

  let endpoint
  try {
    endpoint = getLocalOllamaTagsEndpoint(getBaseUrl())
  } catch {
    return {
      available: false,
      reason: 'configuration_invalid',
      embeddingModelAvailable: false,
    }
  }

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const response = await fetchImpl(endpoint, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: controller.signal,
    })
    if (!response.ok) {
      return {
        available: false,
        reason: 'service_unavailable',
        embeddingModelAvailable: false,
      }
    }

    let payload
    try {
      payload = await response.json()
    } catch {
      return {
        available: false,
        reason: 'service_unavailable',
        embeddingModelAvailable: false,
      }
    }
    if (!Array.isArray(payload?.models)) {
      return {
        available: false,
        reason: 'service_unavailable',
        embeddingModelAvailable: false,
      }
    }

    return {
      ...(isConfiguredModelListed(payload.models, model)
        ? { available: true, reason: null }
        : { available: false, reason: 'model_not_installed' }),
      embeddingModelAvailable: isConfiguredModelListed(
        payload.models,
        embeddingModel,
      ),
    }
  } catch {
    return {
      available: false,
      reason: 'service_unavailable',
      embeddingModelAvailable: false,
    }
  } finally {
    clearTimeout(timeout)
  }
}

export function createOllamaService({
  fetchImpl = globalThis.fetch,
  getBaseUrl = () =>
    process.env.OLLAMA_BASE_URL?.trim() || DEFAULT_OLLAMA_BASE_URL,
  getModelName = getConfiguredOllamaModel,
  timeoutMs = Number.parseInt(
    process.env.OLLAMA_TIMEOUT_MS || String(DEFAULT_OLLAMA_TIMEOUT_MS),
    10,
  ),
} = {}) {
  const visionCapabilities = new Map()

  async function validateAttachments(attachments = []) {
    const imageAttachments = attachments.filter(
      (attachment) => attachment.kind === 'image',
    )
    if (imageAttachments.length === 0) {
      return
    }
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1) {
      throw new OllamaServiceError(
        'Ollama timeout configuration is invalid.',
        'OLLAMA_CONFIGURATION_INVALID',
      )
    }
    if (typeof fetchImpl !== 'function') {
      throw new OllamaServiceError(
        'Ollama is unavailable.',
        'OLLAMA_CONNECTION_FAILED',
      )
    }

    const model = getModelName()
    if (typeof model !== 'string' || !model.trim()) {
      throw new OllamaServiceError(
        'Ollama model configuration is missing.',
        'OLLAMA_MODEL_NOT_CONFIGURED',
      )
    }
    const normalizedModel = model.trim()
    const endpoint = getLocalOllamaShowEndpoint(getBaseUrl())
    const capabilityKey = `${endpoint}\0${normalizedModel}`
    if (visionCapabilities.get(capabilityKey) === true) {
      return
    }

    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), timeoutMs)

    try {
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: normalizedModel }),
        signal: controller.signal,
      })

      let payload
      try {
        payload = await response.json()
      } catch (error) {
        throw new OllamaServiceError(
          'Ollama returned an invalid response.',
          'OLLAMA_INVALID_RESPONSE',
          { cause: error },
        )
      }

      if (!response.ok) {
        const providerMessage =
          typeof payload?.error === 'string' ? payload.error : ''
        if (isMissingModel(response.status, providerMessage)) {
          throw new OllamaServiceError(
            'The configured Ollama model is not available locally.',
            'OLLAMA_MODEL_NOT_FOUND',
          )
        }
        throw new OllamaServiceError(
          'Ollama could not inspect the configured model.',
          'OLLAMA_REQUEST_FAILED',
        )
      }

      if (
        !Array.isArray(payload?.capabilities) ||
        !payload.capabilities.includes('vision')
      ) {
        throw new OllamaServiceError(
          'The configured Ollama model cannot process images. Choose a local vision-capable model or remove the image.',
          'OLLAMA_VISION_UNAVAILABLE',
        )
      }
      visionCapabilities.set(capabilityKey, true)
    } catch (error) {
      if (error instanceof AIProviderError) {
        throw error
      }
      if (controller.signal.aborted || error?.name === 'AbortError') {
        throw new OllamaServiceError(
          'Ollama took too long to respond.',
          'OLLAMA_TIMEOUT',
          { cause: error },
        )
      }
      throw new OllamaServiceError(
        'Ollama is unavailable.',
        'OLLAMA_CONNECTION_FAILED',
        { cause: error },
      )
    } finally {
      clearTimeout(timeout)
    }
  }

  async function generateOllamaResponse(
    message,
    conversationHistory = [],
    retrievedReferences = [],
    attachments = [],
  ) {
    if (typeof message !== 'string' || !message.trim()) {
      throw new TypeError('Ollama message must be a non-empty string.')
    }

    if (!Number.isInteger(timeoutMs) || timeoutMs < 1) {
      throw new OllamaServiceError(
        'Ollama timeout configuration is invalid.',
        'OLLAMA_CONFIGURATION_INVALID',
      )
    }

    if (typeof fetchImpl !== 'function') {
      throw new OllamaServiceError(
        'Ollama is unavailable.',
        'OLLAMA_CONNECTION_FAILED',
      )
    }

    const endpoint = getLocalOllamaEndpoint(getBaseUrl())
    const model = getModelName()
    if (typeof model !== 'string' || !model.trim()) {
      throw new OllamaServiceError(
        'Ollama model configuration is missing.',
        'OLLAMA_MODEL_NOT_CONFIGURED',
      )
    }

    await validateAttachments(attachments)
    const messages = [
      { role: 'system', content: ORTHOPEDIC_SYSTEM_INSTRUCTION },
      ...buildConversationMessages(
        message,
        conversationHistory,
        retrievedReferences,
        attachments,
      ),
    ]
    const imageData = attachments
      .filter(
        (attachment) =>
          attachment.kind === 'image' && Buffer.isBuffer(attachment.buffer),
      )
      .map((attachment) => attachment.buffer.toString('base64'))
    if (imageData.length > 0) {
      messages.at(-1).images = imageData
    }
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), timeoutMs)

    try {
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: model.trim(),
          messages,
          stream: false,
        }),
        signal: controller.signal,
      })

      let payload
      try {
        payload = await response.json()
      } catch (error) {
        throw new OllamaServiceError(
          'Ollama returned an invalid response.',
          'OLLAMA_INVALID_RESPONSE',
          { cause: error },
        )
      }

      if (!response.ok) {
        const providerMessage =
          typeof payload?.error === 'string' ? payload.error : ''
        if (isMissingModel(response.status, providerMessage)) {
          throw new OllamaServiceError(
            'The configured Ollama model is not available locally.',
            'OLLAMA_MODEL_NOT_FOUND',
          )
        }

        throw new OllamaServiceError(
          'Ollama could not generate a response.',
          'OLLAMA_REQUEST_FAILED',
        )
      }

      const reply = payload?.message?.content
      if (typeof reply !== 'string' || !reply.trim()) {
        throw new OllamaServiceError(
          'Ollama returned an invalid response.',
          'OLLAMA_INVALID_RESPONSE',
        )
      }

      return reply.trim()
    } catch (error) {
      if (error instanceof AIProviderError) {
        throw error
      }
      if (controller.signal.aborted || error?.name === 'AbortError') {
        throw new OllamaServiceError(
          'Ollama took too long to respond.',
          'OLLAMA_TIMEOUT',
          { cause: error },
        )
      }
      throw new OllamaServiceError(
        'Ollama is unavailable.',
        'OLLAMA_CONNECTION_FAILED',
        { cause: error },
      )
    } finally {
      clearTimeout(timeout)
    }
  }

  async function* streamOllamaResponse(
    message,
    conversationHistory = [],
    retrievedReferences = [],
    attachments = [],
    { signal } = {},
  ) {
    if (typeof message !== 'string' || !message.trim()) {
      throw new TypeError('Ollama message must be a non-empty string.')
    }

    if (!Number.isInteger(timeoutMs) || timeoutMs < 1) {
      throw new OllamaServiceError(
        'Ollama timeout configuration is invalid.',
        'OLLAMA_CONFIGURATION_INVALID',
      )
    }

    if (typeof fetchImpl !== 'function') {
      throw new OllamaServiceError(
        'Ollama is unavailable.',
        'OLLAMA_CONNECTION_FAILED',
      )
    }

    const endpoint = getLocalOllamaEndpoint(getBaseUrl())
    const model = getModelName()
    if (typeof model !== 'string' || !model.trim()) {
      throw new OllamaServiceError(
        'Ollama model configuration is missing.',
        'OLLAMA_MODEL_NOT_CONFIGURED',
      )
    }

    await validateAttachments(attachments)
    const messages = [
      { role: 'system', content: ORTHOPEDIC_SYSTEM_INSTRUCTION },
      ...buildConversationMessages(
        message,
        conversationHistory,
        retrievedReferences,
        attachments,
      ),
    ]
    const imageData = attachments
      .filter(
        (attachment) =>
          attachment.kind === 'image' && Buffer.isBuffer(attachment.buffer),
      )
      .map((attachment) => attachment.buffer.toString('base64'))
    if (imageData.length > 0) {
      messages.at(-1).images = imageData
    }

    const controller = new AbortController()
    const abortRequest = () => controller.abort()
    if (signal?.aborted) {
      controller.abort()
    } else {
      signal?.addEventListener('abort', abortRequest, { once: true })
    }
    const timeout = setTimeout(() => controller.abort(), timeoutMs)
    let reader
    let completed = false

    try {
      const response = await fetchImpl(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: model.trim(),
          messages,
          stream: true,
        }),
        signal: controller.signal,
      })

      if (!response.ok) {
        let payload
        try {
          payload = await response.json()
        } catch (error) {
          throw new OllamaServiceError(
            'Ollama returned an invalid response.',
            'OLLAMA_INVALID_RESPONSE',
            { cause: error },
          )
        }
        const providerMessage =
          typeof payload?.error === 'string' ? payload.error : ''
        if (isMissingModel(response.status, providerMessage)) {
          throw new OllamaServiceError(
            'The configured Ollama model is not available locally.',
            'OLLAMA_MODEL_NOT_FOUND',
          )
        }
        throw new OllamaServiceError(
          'Ollama could not generate a response.',
          'OLLAMA_REQUEST_FAILED',
        )
      }

      if (typeof response.body?.getReader !== 'function') {
        throw new OllamaServiceError(
          'Ollama returned an invalid response.',
          'OLLAMA_INVALID_RESPONSE',
        )
      }

      reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let receivedText = false
      let streamDone = false

      while (!streamDone) {
        const { done, value } = await reader.read()
        buffer += decoder.decode(value, { stream: !done })
        const lines = buffer.split(/\r?\n/)
        buffer = lines.pop() ?? ''

        for (const line of lines) {
          if (!line.trim()) {
            continue
          }
          let record
          try {
            record = JSON.parse(line)
          } catch (error) {
            throw new OllamaServiceError(
              'Ollama returned an invalid response.',
              'OLLAMA_INVALID_RESPONSE',
              { cause: error },
            )
          }
          if (typeof record?.error === 'string') {
            throw new OllamaServiceError(
              'Ollama could not generate a response.',
              'OLLAMA_REQUEST_FAILED',
            )
          }
          const text = record?.message?.content
          if (typeof text === 'string' && text.length > 0) {
            receivedText = true
            yield text
          }
        }

        if (done) {
          streamDone = true
        }
      }

      if (buffer.trim()) {
        let record
        try {
          record = JSON.parse(buffer)
        } catch (error) {
          throw new OllamaServiceError(
            'Ollama returned an invalid response.',
            'OLLAMA_INVALID_RESPONSE',
            { cause: error },
          )
        }
        if (typeof record?.error === 'string') {
          throw new OllamaServiceError(
            'Ollama could not generate a response.',
            'OLLAMA_REQUEST_FAILED',
          )
        }
        const text = record?.message?.content
        if (typeof text === 'string' && text.length > 0) {
          receivedText = true
          yield text
        }
      }

      if (!receivedText) {
        throw new OllamaServiceError(
          'Ollama returned an invalid response.',
          'OLLAMA_INVALID_RESPONSE',
        )
      }
      completed = true
    } catch (error) {
      if (error instanceof AIProviderError) {
        throw error
      }
      if (controller.signal.aborted || error?.name === 'AbortError') {
        throw new OllamaServiceError(
          'Ollama took too long to respond.',
          'OLLAMA_TIMEOUT',
          { cause: error },
        )
      }
      throw new OllamaServiceError(
        'Ollama is unavailable.',
        'OLLAMA_CONNECTION_FAILED',
        { cause: error },
      )
    } finally {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', abortRequest)
      if (reader) {
        if (!completed) {
          await reader.cancel().catch(() => {})
        }
        reader.releaseLock()
      }
    }
  }

  generateOllamaResponse.validateAttachments = validateAttachments
  generateOllamaResponse.streamResponse = streamOllamaResponse
  return generateOllamaResponse
}

export const generateOllamaResponse = createOllamaService()
export const validateOllamaAttachments =
  generateOllamaResponse.validateAttachments
