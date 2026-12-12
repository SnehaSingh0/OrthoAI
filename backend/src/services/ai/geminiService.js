import { GoogleGenAI } from '@google/genai'
import { AIProviderError } from './aiProviderError.js'
import {
  getConfiguredModelId,
  getProviderConfig,
  getRegistryCredential,
} from './modelRegistry.js'
import {
  buildConversationMessages,
  buildSystemInstruction,
} from './conversationFormatter.js'
import { MAX_OUTPUT_TOKENS } from './generationLimits.js'

export { ORTHOPEDIC_SYSTEM_INSTRUCTION } from './systemInstruction.js'

const DEFAULT_GEMINI_TIMEOUT_MS = 60000
const GEMINI_THINKING_LEVELS = new Set(['low', 'medium', 'high'])
const GEMINI_MAX_RETRIES = 1
const GEMINI_MAX_RETRY_DELAY_MS = 2000
const GEMINI_DEFAULT_503_RETRY_DELAY_MS = 500

export class GeminiServiceError extends AIProviderError {
  constructor(message, code, options) {
    super(message, code, options)
    this.name = 'GeminiServiceError'
  }
}

const GEMINI_NORMAL_FINISH_REASONS = new Set(['STOP'])
const GEMINI_SAFETY_FINISH_REASONS = new Set([
  'SAFETY',
  'BLOCKLIST',
  'PROHIBITED_CONTENT',
  'SPII',
  'IMAGE_SAFETY',
  'IMAGE_PROHIBITED_CONTENT',
])

function getSafeNumber(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function getGeminiFinishReason(response) {
  if (typeof response?.finishReason === 'string') {
    return response.finishReason
  }
  if (!Array.isArray(response?.candidates)) {
    return null
  }
  const finishReason = response.candidates[0]?.finishReason
  return typeof finishReason === 'string' && finishReason.trim()
    ? finishReason.trim()
    : null
}

function getGeminiCompletion(response) {
  const finishReason = getGeminiFinishReason(response)
  const usage = response?.usageMetadata
  const usageMetadata = usage
    ? {
        ...(getSafeNumber(usage.promptTokenCount) !== undefined
          ? { promptTokenCount: getSafeNumber(usage.promptTokenCount) }
          : {}),
        ...(getSafeNumber(usage.candidatesTokenCount) !== undefined
          ? { candidatesTokenCount: getSafeNumber(usage.candidatesTokenCount) }
          : {}),
        ...(getSafeNumber(usage.thoughtsTokenCount) !== undefined
          ? { thoughtsTokenCount: getSafeNumber(usage.thoughtsTokenCount) }
          : {}),
        ...(getSafeNumber(usage.totalTokenCount) !== undefined
          ? { totalTokenCount: getSafeNumber(usage.totalTokenCount) }
          : {}),
      }
    : {}
  const promptBlockReason =
    typeof response?.promptFeedback?.blockReason === 'string'
      ? response.promptFeedback.blockReason
      : null

  if (GEMINI_NORMAL_FINISH_REASONS.has(finishReason)) {
    return {
      status: 'completed',
      finishReason,
      ...(promptBlockReason ? { promptBlockReason } : {}),
      ...(Object.keys(usageMetadata).length > 0
        ? { usageMetadata }
        : {}),
    }
  }
  if (finishReason === 'MAX_TOKENS') {
    return {
      status: 'truncated',
      finishReason,
      ...(Object.keys(usageMetadata).length > 0
        ? { usageMetadata }
        : {}),
    }
  }
  if (
    GEMINI_SAFETY_FINISH_REASONS.has(finishReason) ||
    promptBlockReason
  ) {
    return {
      status: 'safety',
      finishReason: finishReason ?? 'PROMPT_BLOCKED',
      ...(promptBlockReason ? { promptBlockReason } : {}),
      ...(Object.keys(usageMetadata).length > 0
        ? { usageMetadata }
        : {}),
    }
  }
  if (finishReason) {
    return {
      status: 'abnormal',
      finishReason,
      ...(Object.keys(usageMetadata).length > 0
        ? { usageMetadata }
        : {}),
    }
  }
  return {
    status: 'completed_without_finish_metadata',
    finishReason: null,
    ...(Object.keys(usageMetadata).length > 0
      ? { usageMetadata }
      : {}),
  }
}

function createGeminiCompletionError(completion, partialText = '') {
  const partial = typeof partialText === 'string' ? partialText.trim() : ''
  let error
  if (completion.status === 'truncated') {
    error = new GeminiServiceError(
      'Gemini reached the output token limit before completing the response.',
      'GEMINI_RESPONSE_MAX_TOKENS',
      {
        completion,
        ...(partial ? { partialText: partial } : {}),
      },
    )
  } else if (completion.status === 'safety') {
    error = new GeminiServiceError(
      'Gemini stopped the response because of a safety or content filter.',
      'GEMINI_RESPONSE_SAFETY',
      {
        completion,
        ...(partial ? { partialText: partial } : {}),
      },
    )
  } else {
    error = new GeminiServiceError(
      'Gemini stopped the response for an abnormal completion reason.',
      'GEMINI_RESPONSE_ABNORMAL',
      {
        completion,
        ...(partial ? { partialText: partial } : {}),
      },
    )
  }
  error.completion = completion
  if (partial) {
    error.partialText = partial
  }
  return error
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

async function isClearlyRateLimited(response) {
  if (typeof response.clone !== 'function') {
    return false
  }

  let payload
  try {
    payload = await response.clone().json()
  } catch {
    return false
  }

  const error = payload?.error
  const message = [
    payload?.message,
    error?.message,
    error?.status,
    error?.code,
  ]
    .filter((value) => typeof value === 'string')
    .join(' ')
    .toLowerCase()

  if (/quota|billing|insufficient[_ ]quota|usage limit|credits/.test(message)) {
    return false
  }

  return /rate.?limit|too many requests|requests per|tokens per/.test(message)
}

async function getRetryDelayMs(response, retries) {
  if (
    retries >= GEMINI_MAX_RETRIES ||
    (response.status !== 429 && response.status !== 503)
  ) {
    return null
  }

  const retryAfterMs = getRetryAfterMs(response.headers)
  if (
    response.status === 429 &&
    (retryAfterMs === null || !(await isClearlyRateLimited(response)))
  ) {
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
      const delayMs = await getRetryDelayMs(response, retries)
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
  attachments = [],
  references = [],
) {
  const messages = buildConversationMessages(
    message,
    conversationHistory,
    attachments,
    references,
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
  systemInstruction,
  message,
  conversationHistory,
  contents,
  references,
  attachments,
  streaming,
}) {
  const safeReferences = Array.isArray(references) ? references : []
  const safeAttachments = Array.isArray(attachments) ? attachments : []
  const textParts = getTextParts(contents)
  const historyMessages = (Array.isArray(conversationHistory)
    ? conversationHistory
    : []
  ).filter(
    (entry) =>
      (entry?.role === 'user' || entry?.role === 'assistant') &&
      typeof entry.message_content === 'string' &&
      entry.message_content.trim(),
  )
  const mostRecent = historyMessages.at(-1)
  if (
    mostRecent?.role === 'user' &&
    mostRecent.message_content.trim() === message.trim()
  ) {
    historyMessages.pop()
  }
  const historyMessageCount = historyMessages.length
  const historyTextCharacters = historyMessages.reduce(
    (total, entry) => total + entry.message_content.length,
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
    systemInstructionCharacters: systemInstruction.length,
    currentMessageCharacters: message.trim().length,
    conversationHistoryMessageCount: historyMessageCount,
    conversationHistoryTextCharacters: historyTextCharacters,
    retrievedReferenceCount: safeReferences.length,
    retrievedReferenceTextCharacters: referenceTextCharacters,
    attachmentCount: safeAttachments.length,
    attachmentPayloadBytes,
    inputTextCharacters,
    totalPromptTextCharacters: systemInstruction.length + inputTextCharacters,
  }
}

export function getConfiguredGeminiModel() {
  return getConfiguredModelId('gemini') ?? ''
}

export function getConfiguredGeminiTimeoutMs(environment = process.env) {
  const configuredTimeout = environment.GEMINI_TIMEOUT_MS
  if (
    configuredTimeout === undefined ||
    (typeof configuredTimeout === 'string' && !configuredTimeout.trim())
  ) {
    return DEFAULT_GEMINI_TIMEOUT_MS
  }

  const timeoutMs = Number(configuredTimeout)
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1) {
    throw new GeminiServiceError(
      'GEMINI_TIMEOUT_MS must be a positive integer.',
      'GEMINI_TIMEOUT_INVALID',
    )
  }

  return timeoutMs
}

export function getConfiguredGeminiThinkingLevel(environment = process.env) {
  const configuredLevel = environment.GEMINI_THINKING_LEVEL
  if (configuredLevel === undefined) {
    return undefined
  }

  if (typeof configuredLevel !== 'string') {
    throw new GeminiServiceError(
      'GEMINI_THINKING_LEVEL must be low, medium, or high.',
      'GEMINI_THINKING_LEVEL_INVALID',
    )
  }

  const thinkingLevel = configuredLevel.trim().toLowerCase()
  if (!thinkingLevel) {
    return undefined
  }

  if (!GEMINI_THINKING_LEVELS.has(thinkingLevel)) {
    throw new GeminiServiceError(
      'GEMINI_THINKING_LEVEL must be low, medium, or high.',
      'GEMINI_THINKING_LEVEL_INVALID',
    )
  }

  return thinkingLevel
}

export function isGeminiConfigured() {
  return Boolean(getRegistryCredential('gemini'))
}

export function createGeminiService({
  createClient = (apiKey, options) => new GoogleGenAI({ apiKey, ...options }),
  fetchImpl = globalThis.fetch,
  sleep = waitForRetry,
  onRetry = (metadata) =>
    console.warn('Retrying transient Gemini request', metadata),
  getApiKey = () => getRegistryCredential('gemini'),
  getModelName = getConfiguredGeminiModel,
  getTimeoutMs = () => getConfiguredGeminiTimeoutMs(),
  getThinkingLevel = () => getConfiguredGeminiThinkingLevel(),
  onRequestMetrics = (metrics) =>
    console.info('OrthoAI Gemini request metrics', metrics),
} = {}) {
  function getGenerationConfig() {
    const thinkingLevel = getThinkingLevel()
    return {
      systemInstruction: buildSystemInstruction(),
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      ...(thinkingLevel
        ? { thinkingConfig: { thinkingLevel } }
        : {}),
    }
  }

  function createClientOptions(signal) {
    const timeoutMs = getTimeoutMs()
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1) {
      throw new GeminiServiceError(
        'Gemini timeout configuration is invalid.',
        'GEMINI_TIMEOUT_INVALID',
      )
    }

    return {
      httpOptions: {
        baseUrl: getProviderConfig('gemini').baseUrl,
        fetch: createRetryingFetch(fetchImpl, signal, sleep, onRetry),
        timeout: timeoutMs,
        retryOptions: { attempts: 1 },
      },
    }
  }

  async function generateGeminiResponse(
    message,
    conversationHistory = [],
    retrievedReferences = [],
    attachments = [],
    { modelName } = {},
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
      const model = modelName ?? getModelName()
      const config = getGenerationConfig()
      const contents = toGeminiContents(
        message,
        conversationHistory,
        attachments,
        retrievedReferences,
      )
      onRequestMetrics(
        getRequestMetrics({
          model,
          systemInstruction: config.systemInstruction,
          message,
          conversationHistory,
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
        config,
      })

      const text =
        typeof response?.text === 'string' ? response.text.trim() : ''
      const completion = getGeminiCompletion(response)
      if (
        completion.status === 'truncated' ||
        completion.status === 'safety' ||
        completion.status === 'abnormal'
      ) {
        throw createGeminiCompletionError(completion, text)
      }
      if (!text) {
        const emptyError = new GeminiServiceError(
          'Gemini returned an empty response.',
          'GEMINI_INVALID_RESPONSE',
          { completion },
        )
        emptyError.completion = completion
        throw emptyError
      }

      return text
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
    { signal, modelName } = {},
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
      const model = modelName ?? getModelName()
      const config = getGenerationConfig()
      const contents = toGeminiContents(
        message,
        conversationHistory,
        attachments,
        retrievedReferences,
      )
      onRequestMetrics(
        getRequestMetrics({
          model,
          systemInstruction: config.systemInstruction,
          message,
          conversationHistory,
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
        config,
      })
      let receivedText = false
      let receivedTextContent = ''
      let completion = null
      for await (const chunk of stream) {
        const chunkCompletion = getGeminiCompletion(chunk)
        if (
          chunkCompletion.status !== 'completed_without_finish_metadata'
        ) {
          completion = chunkCompletion
        }
        if (typeof chunk?.text === 'string' && chunk.text.length > 0) {
          receivedText = true
          receivedTextContent += chunk.text
        }
      }

      if (!receivedText) {
        if (
          completion &&
          (completion.status === 'truncated' ||
            completion.status === 'safety' ||
            completion.status === 'abnormal')
        ) {
          throw createGeminiCompletionError(completion)
        }
        const emptyError = new GeminiServiceError(
          'Gemini returned an empty response.',
          'GEMINI_INVALID_RESPONSE',
          { completion: completion ?? { status: 'missing', finishReason: null } },
        )
        emptyError.completion =
          completion ?? { status: 'missing', finishReason: null }
        throw emptyError
      }
      if (
        !completion ||
        completion.status === 'completed_without_finish_metadata'
      ) {
        const incompleteError = new GeminiServiceError(
          'Gemini stream ended without a valid completion signal.',
          'GEMINI_STREAM_INCOMPLETE',
          { completion: completion ?? { status: 'missing', finishReason: null } },
        )
        incompleteError.completion =
          completion ?? { status: 'missing', finishReason: null }
        if (receivedTextContent) {
          incompleteError.partialText = receivedTextContent
        }
        throw incompleteError
      }
      if (
        completion.status === 'truncated' ||
        completion.status === 'safety' ||
        completion.status === 'abnormal'
      ) {
        throw createGeminiCompletionError(completion, receivedTextContent)
      }
      yield receivedTextContent
    } catch (error) {
      if (signal?.aborted) {
        throw makeAbortError(signal)
      }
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
