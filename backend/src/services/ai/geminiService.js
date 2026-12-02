import { GoogleGenAI } from '@google/genai'
import { AIProviderError } from './aiProviderError.js'
import { buildConversationMessages } from './conversationFormatter.js'
import { ORTHOPEDIC_SYSTEM_INSTRUCTION } from './systemInstruction.js'

export { ORTHOPEDIC_SYSTEM_INSTRUCTION } from './systemInstruction.js'

const DEFAULT_GEMINI_MODEL = 'gemini-3.6-flash'
const GEMINI_MAX_RETRIES = 1
const GEMINI_MAX_RETRY_DELAY_MS = 2000
const GEMINI_DEFAULT_503_RETRY_DELAY_MS = 500

export class GeminiServiceError extends AIProviderError {
  constructor(message, code, options) {
    super(message, code, options)
    this.name = 'GeminiServiceError'
  }
}

function getHeaderValue(headers, name) {
  if (typeof headers?.get === 'function') {
    return headers.get(name)
  }

  const value = headers?.[name] ?? headers?.[name.toLowerCase()]
  return typeof value === 'string' ? value : null
}

function getRetryAfterMs(headers) {
  const retryAfterMs = getHeaderValue(headers, 'retry-after-ms')
  if (retryAfterMs?.trim()) {
    const parsedMilliseconds = Number(retryAfterMs)
    if (Number.isFinite(parsedMilliseconds) && parsedMilliseconds >= 0) {
      return parsedMilliseconds
    }
  }

  const retryAfter = getHeaderValue(headers, 'retry-after')
  if (!retryAfter?.trim()) {
    return null
  }

  const parsedSeconds = Number(retryAfter)
  if (Number.isFinite(parsedSeconds) && parsedSeconds >= 0) {
    return parsedSeconds * 1000
  }

  const retryAt = Date.parse(retryAfter)
  return Number.isFinite(retryAt) ? Math.max(0, retryAt - Date.now()) : null
}

function getRetryDelayMs(response, retries) {
  if (
    retries >= GEMINI_MAX_RETRIES ||
    (response.status !== 429 && response.status !== 503)
  ) {
    return null
  }

  const retryAfterMs = getRetryAfterMs(response.headers)
  if (response.status === 429 && retryAfterMs === null) {
    return null
  }

  const delayMs = retryAfterMs ?? GEMINI_DEFAULT_503_RETRY_DELAY_MS
  return delayMs <= GEMINI_MAX_RETRY_DELAY_MS ? delayMs : null
}

function makeAbortError(signal) {
  return signal?.reason instanceof Error
    ? signal.reason
    : Object.assign(new Error('The operation was aborted.'), {
        name: 'AbortError',
      })
}

function waitForRetry(delayMs, signal) {
  if (signal?.aborted) {
    return Promise.reject(makeAbortError(signal))
  }

  return new Promise((resolve, reject) => {
    const cleanup = () => {
      signal?.removeEventListener('abort', abort)
    }
    const abort = () => {
      clearTimeout(timer)
      cleanup()
      reject(makeAbortError(signal))
    }
    const timer = setTimeout(() => {
      cleanup()
      resolve()
    }, delayMs)

    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) {
      abort()
    }
  })
}

function createRetryingFetch(
  fetchImpl,
  requestSignal,
  sleep,
  onRetry,
) {
  return async (input, init = {}) => {
    const signal =
      requestSignal && init.signal
        ? AbortSignal.any([requestSignal, init.signal])
        : requestSignal ?? init.signal
    let retries = 0

    while (true) {
      const response = await fetchImpl(
        input,
        signal ? { ...init, signal } : init,
      )
      const delayMs = getRetryDelayMs(response, retries)
      if (delayMs === null) {
        return response
      }

      await response.body?.cancel()
      onRetry({ status: response.status, attempt: retries + 1, delayMs })
      await sleep(delayMs, signal)
      retries += 1
    }
  }
}

function toGeminiContents(
  message,
  conversationHistory,
  references,
  attachments = [],
) {
  const messages = buildConversationMessages(
    message,
    conversationHistory,
    references,
    attachments,
  )

  if (
    messages.length === 1 &&
    messages[0].role === 'user' &&
    messages[0].content === message.trim()
  ) {
    return message.trim()
  }

  const imageParts = attachments
    .filter(
      (attachment) =>
        attachment.kind === 'image' && Buffer.isBuffer(attachment.buffer),
    )
    .map((attachment) => ({
      inlineData: {
        mimeType: attachment.mimeType,
        data: attachment.buffer.toString('base64'),
      },
    }))

  return messages.map((entry, index) => {
    const parts = [{ text: entry.content }]
    if (index === messages.length - 1) {
      parts.push(...imageParts)
    }
    return {
      role: entry.role === 'assistant' ? 'model' : 'user',
      parts,
    }
  })
}

function getTextParts(contents) {
  if (typeof contents === 'string') {
    return [contents]
  }

  if (!Array.isArray(contents)) {
    return []
  }

  return contents.flatMap((entry) =>
    Array.isArray(entry?.parts)
      ? entry.parts
          .map((part) => (typeof part?.text === 'string' ? part.text : ''))
          .filter(Boolean)
      : [],
  )
}

function getRequestMetrics({
  model,
  message,
  contents,
  references,
  attachments,
  streaming,
}) {
  const safeReferences = Array.isArray(references) ? references : []
  const safeAttachments = Array.isArray(attachments) ? attachments : []
  const textParts = getTextParts(contents)
  const historyTextParts =
    typeof contents === 'string' ? [] : textParts.slice(0, -1)
  const historyMessageCount =
    typeof contents === 'string' ? 0 : Math.max(0, contents.length - 1)
  const historyTextCharacters = historyTextParts.reduce(
    (total, text) => total + text.length,
    0,
  )
  const inputTextCharacters = textParts.reduce(
    (total, text) => total + text.length,
    0,
  )
  const referenceTextCharacters = safeReferences.reduce(
    (total, reference) =>
      total +
      (typeof reference?.chunk_content === 'string'
        ? reference.chunk_content.length
        : 0),
    0,
  )
  const attachmentPayloadBytes = safeAttachments.reduce(
    (total, attachment) =>
      total +
      (Buffer.isBuffer(attachment?.buffer) ? attachment.buffer.length : 0),
    0,
  )

  return {
    model,
    streaming,
    systemInstructionCharacters: ORTHOPEDIC_SYSTEM_INSTRUCTION.length,
    currentMessageCharacters: message.trim().length,
    conversationHistoryMessageCount: historyMessageCount,
    conversationHistoryTextCharacters: historyTextCharacters,
    retrievedReferenceCount: safeReferences.length,
    retrievedReferenceTextCharacters: referenceTextCharacters,
    attachmentCount: safeAttachments.length,
    attachmentPayloadBytes,
    inputTextCharacters,
    totalPromptTextCharacters:
      ORTHOPEDIC_SYSTEM_INSTRUCTION.length + inputTextCharacters,
  }
}

export function getConfiguredGeminiModel() {
  return process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL
}

export function isGeminiConfigured() {
  return Boolean(process.env.GEMINI_API_KEY?.trim())
}

export function createGeminiService({
  createClient = (apiKey, options) => new GoogleGenAI({ apiKey, ...options }),
  fetchImpl = globalThis.fetch,
  sleep = waitForRetry,
  onRetry = (metadata) =>
    console.warn('Retrying transient Gemini request', metadata),
  getApiKey = () => process.env.GEMINI_API_KEY,
  getModelName = getConfiguredGeminiModel,
  onRequestMetrics = (metrics) =>
    console.info('OrthoAI Gemini request metrics', metrics),
} = {}) {
function createClientOptions(signal) {
  return {
    httpOptions: {
      fetch: createRetryingFetch(fetchImpl, signal, sleep, onRetry),
      retryOptions: { attempts: 1 },
    },
  }
}

  async function generateGeminiResponse(
    message,
    conversationHistory = [],
    retrievedReferences = [],
    attachments = [],
  ) {
    if (typeof message !== 'string' || !message.trim()) {
      throw new TypeError('Gemini message must be a non-empty string.')
    }

    const apiKey = getApiKey()
    if (!apiKey) {
      throw new GeminiServiceError(
        'Gemini is not configured on the backend.',
        'GEMINI_API_KEY_MISSING',
      )
    }

    try {
      const model = getModelName()
      const contents = toGeminiContents(
        message,
        conversationHistory,
        retrievedReferences,
        attachments,
      )
      onRequestMetrics(
        getRequestMetrics({
          model,
          message,
          contents,
          references: retrievedReferences,
          attachments,
          streaming: false,
        }),
      )
      const client = createClient(apiKey, createClientOptions())
      const response = await client.models.generateContent({
        model,
        contents,
        config: {
          systemInstruction: ORTHOPEDIC_SYSTEM_INSTRUCTION,
        },
      })

      if (typeof response.text !== 'string' || !response.text.trim()) {
        throw new Error('Gemini returned an empty response.')
      }

      return response.text.trim()
    } catch (error) {
      if (error instanceof GeminiServiceError) {
        throw error
      }

      throw new GeminiServiceError(
        'Gemini could not generate a response.',
        'GEMINI_REQUEST_FAILED',
        { cause: error },
      )
    }
  }

  async function* streamGeminiResponse(
    message,
    conversationHistory = [],
    retrievedReferences = [],
    attachments = [],
    { signal } = {},
  ) {
    if (typeof message !== 'string' || !message.trim()) {
      throw new TypeError('Gemini message must be a non-empty string.')
    }

    const apiKey = getApiKey()
    if (!apiKey) {
      throw new GeminiServiceError(
        'Gemini is not configured on the backend.',
        'GEMINI_API_KEY_MISSING',
      )
    }

    try {
      const model = getModelName()
      const contents = toGeminiContents(
        message,
        conversationHistory,
        retrievedReferences,
        attachments,
      )
      onRequestMetrics(
        getRequestMetrics({
          model,
          message,
          contents,
          references: retrievedReferences,
          attachments,
          streaming: true,
        }),
      )
      const client = createClient(apiKey, createClientOptions(signal))
      const stream = await client.models.generateContentStream({
        model,
        contents,
        config: {
          systemInstruction: ORTHOPEDIC_SYSTEM_INSTRUCTION,
        },
      })
      let receivedText = false
      for await (const chunk of stream) {
        if (typeof chunk?.text === 'string' && chunk.text.length > 0) {
          receivedText = true
          yield chunk.text
        }
      }

      if (!receivedText) {
        throw new GeminiServiceError(
          'Gemini returned an empty response.',
          'GEMINI_INVALID_RESPONSE',
        )
      }
    } catch (error) {
      if (error instanceof GeminiServiceError) {
        throw error
      }

      throw new GeminiServiceError(
        'Gemini could not generate a response.',
        'GEMINI_REQUEST_FAILED',
        { cause: error },
      )
    }
  }

  generateGeminiResponse.streamResponse = streamGeminiResponse
  return generateGeminiResponse
}

export const generateGeminiResponse = createGeminiService()
