import { AIProviderError } from './aiProviderError.js'
import { getConfiguredModelId } from './modelRegistry.js'
import { buildConversationMessages } from './conversationFormatter.js'
import { OLLAMA_SYSTEM_INSTRUCTION } from './systemInstruction.js'
import { MAX_OUTPUT_TOKENS } from './generationLimits.js'
import { getConfiguredOllamaEmbeddingModel } from '../rag/ollamaEmbeddingProvider.js'

const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434'
const DEFAULT_OLLAMA_TIMEOUT_MS = 120000
const DEFAULT_OLLAMA_MAX_OUTPUT_TOKENS = 256
const OLLAMA_PROXY_SECRET_PATTERN = /^[A-Fa-f0-9]{64}$/
const QUICK_TUNNEL_HOST_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.trycloudflare\.com$/
const NGROK_FREE_TUNNEL_HOST_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.ngrok-free\.dev$/

export class OllamaServiceError extends AIProviderError {
  constructor(message, code, options = {}) {
    super(message, code, options)
    this.name = 'OllamaServiceError'
    if (options.diagnostics) {
      this.diagnostics = options.diagnostics
    }
  }
}

export function getConfiguredOllamaModel() {
  return getConfiguredModelId('ollama') ?? ''
}

function getOllamaConnection(baseUrl) {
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
  const isLoopback = ['localhost', '127.0.0.1', '::1'].includes(hostname)
  const isQuickTunnel = QUICK_TUNNEL_HOST_PATTERN.test(hostname)
  const isNgrokFreeTunnel = NGROK_FREE_TUNNEL_HOST_PATTERN.test(hostname)
  const hasCredentials = Boolean(url.username || url.password)
  if (isLoopback) {
    if (!['http:', 'https:'].includes(url.protocol) || hasCredentials) {
      throw new OllamaServiceError(
        'Ollama configuration is invalid.',
        'OLLAMA_CONFIGURATION_INVALID',
      )
    }
    return { origin: url.origin, isRemote: false }
  }

  if (
    !(isQuickTunnel || isNgrokFreeTunnel) ||
    url.protocol !== 'https:' ||
    hasCredentials ||
    url.port ||
    !['', '/'].includes(url.pathname) ||
    url.search ||
    url.hash ||
    ![url.origin, `${url.origin}/`].includes(baseUrl)
  ) {
    throw new OllamaServiceError(
      'Ollama must use a loopback URL or an HTTPS Cloudflare Quick Tunnel or ngrok free tunnel URL.',
      'OLLAMA_CONFIGURATION_INVALID',
    )
  }

  return { origin: url.origin, isRemote: true }
}

function createOllamaRequest(
  baseUrl,
  path,
  getProxySecret,
  options,
) {
  const connection = getOllamaConnection(baseUrl)
  const headers = { ...options.headers }

  if (connection.isRemote) {
    const secret =
      typeof getProxySecret === 'function' ? getProxySecret() : ''
    if (
      typeof secret !== 'string' ||
      !OLLAMA_PROXY_SECRET_PATTERN.test(secret.trim())
    ) {
      throw new OllamaServiceError(
        'Ollama proxy authentication is not configured.',
        'OLLAMA_CONFIGURATION_INVALID',
      )
    }
    headers.authorization = `Bearer ${secret.trim()}`
  }

  return {
    url: `${connection.origin}${path}`,
    options: {
      ...options,
      headers,
      ...(connection.isRemote ? { redirect: 'error' } : {}),
    },
  }
}

function isMissingModel(status, message) {
  return (
    status === 404 ||
    /model.{0,30}(not found|does not exist)|pull.{0,20}model/i.test(message)
  )
}

function getOllamaFailureCategory(status, message = '') {
  if (status === 401 || status === 403) {
    return 'authentication'
  }
  if (isMissingModel(status, message)) {
    return 'model_unavailable'
  }
  if (status === 429) {
    return /quota|billing|usage limit|credits/i.test(message)
      ? 'quota_or_billing_limit'
      : 'rate_limited'
  }
  if (status === 408 || status === 504 || /timed?\s*out|timeout/i.test(message)) {
    return 'timeout'
  }
  if (/context.{0,30}(?:length|size|window)|num_ctx/i.test(message)) {
    return 'context_limit'
  }
  if (
    /out of memory|insufficient memory|resource exhausted|requires?.{0,30}more memory/i.test(
      message,
    )
  ) {
    return 'resource_exhausted'
  }
  if (Number.isInteger(status) && status >= 500) {
    return 'service_unavailable'
  }
  if (Number.isInteger(status) && status >= 400) {
    return 'request_rejected'
  }
  return 'upstream_error'
}

function createOllamaDiagnostics({
  stage,
  upstreamStatus,
  upstreamCategory,
  streamEndedWithoutCompletion = null,
}) {
  return {
    stage,
    ...(Number.isInteger(upstreamStatus) &&
    upstreamStatus >= 100 &&
    upstreamStatus <= 599
      ? { upstreamStatus }
      : {}),
    upstreamCategory,
    streamEndedWithoutCompletion,
  }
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

function getOllamaMaxOutputTokens(requestedLimit, configuredLimit) {
  const limit = requestedLimit ?? configuredLimit
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > MAX_OUTPUT_TOKENS
  ) {
    throw new OllamaServiceError(
      'Ollama output token configuration is invalid.',
      'OLLAMA_CONFIGURATION_INVALID',
    )
  }
  return limit
}

const OLLAMA_MODEL_NAME_PATTERN =
  /^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,255}$/

function getOptionalOllamaMetric(response, field) {
  const value = response?.[field]
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function createOllamaGenerationMetrics({
  model,
  numPredict,
  response,
  requestDurationMs,
  streamCompleted,
}) {
  const safeModel =
    typeof model === 'string' && OLLAMA_MODEL_NAME_PATTERN.test(model)
      ? model
      : 'unknown'
  const metrics = {
    provider: 'ollama',
    model: safeModel,
    numPredict,
    requestDurationMs: Math.round(requestDurationMs * 10) / 10,
  }
  const responseMetrics = [
    ['promptEvalCount', 'prompt_eval_count'],
    ['promptEvalDurationNs', 'prompt_eval_duration'],
    ['evalCount', 'eval_count'],
    ['evalDurationNs', 'eval_duration'],
    ['totalDurationNs', 'total_duration'],
  ]

  for (const [metricName, responseField] of responseMetrics) {
    const value = getOptionalOllamaMetric(response, responseField)
    if (value !== undefined) {
      metrics[metricName] = value
    }
  }
  if (typeof streamCompleted === 'boolean') {
    metrics.streamCompleted = streamCompleted
  }

  return metrics
}

function emitOllamaGenerationMetrics(onGenerationMetrics, metrics) {
  try {
    onGenerationMetrics(metrics)
  } catch {
    // Telemetry failures must not affect generation or cleanup.
  }
}

function getInstalledModelNames(models) {
  if (!Array.isArray(models)) {
    return []
  }
  return [
    ...new Set(
      models
        .map((model) =>
          typeof model?.name === 'string' ? model.name.trim() : '',
        )
        .filter((name) => OLLAMA_MODEL_NAME_PATTERN.test(name)),
    ),
  ].slice(0, 100)
}

async function fetchInstalledModelNames({
  fetchImpl,
  getBaseUrl,
  getProxySecret,
  timeoutMs,
}) {
  if (typeof fetchImpl !== 'function') {
    throw new OllamaServiceError(
      'Ollama is unavailable.',
      'OLLAMA_CONNECTION_FAILED',
    )
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1) {
    throw new OllamaServiceError(
      'Ollama timeout configuration is invalid.',
      'OLLAMA_CONFIGURATION_INVALID',
    )
  }

  let request
  try {
    request = createOllamaRequest(
      getBaseUrl(),
      '/api/tags',
      getProxySecret,
      {
        method: 'GET',
        headers: { accept: 'application/json' },
      },
    )
  } catch (error) {
    throw new OllamaServiceError(
      'Ollama configuration is invalid.',
      'OLLAMA_CONFIGURATION_INVALID',
      { cause: error },
    )
  }

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  try {
    request.options.signal = controller.signal
    const response = await fetchImpl(request.url, request.options)
    if (!response.ok) {
      throw new OllamaServiceError(
        'Ollama is unavailable.',
        'OLLAMA_CONNECTION_FAILED',
      )
    }

    let payload
    try {
      payload = await response.json()
    } catch (error) {
      throw new OllamaServiceError(
        'Ollama returned an invalid model list.',
        'OLLAMA_INVALID_RESPONSE',
        { cause: error },
      )
    }
    if (!Array.isArray(payload?.models)) {
      throw new OllamaServiceError(
        'Ollama returned an invalid model list.',
        'OLLAMA_INVALID_RESPONSE',
      )
    }
    return getInstalledModelNames(payload.models)
  } catch (error) {
    if (error instanceof AIProviderError) {
      throw error
    }
    if (controller.signal.aborted || error?.name === 'AbortError') {
      throw new OllamaServiceError(
        'Ollama did not respond in time.',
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

export async function getInstalledOllamaModelNames({
  fetchImpl = globalThis.fetch,
  getBaseUrl = () =>
    process.env.OLLAMA_BASE_URL?.trim() || DEFAULT_OLLAMA_BASE_URL,
  getProxySecret = () => process.env.OLLAMA_PROXY_SECRET?.trim() || '',
  timeoutMs = 1000,
} = {}) {
  return fetchInstalledModelNames({
    fetchImpl,
    getBaseUrl,
    getProxySecret,
    timeoutMs,
  })
}

export async function checkOllamaAvailability({
  fetchImpl = globalThis.fetch,
  getBaseUrl = () =>
    process.env.OLLAMA_BASE_URL?.trim() || DEFAULT_OLLAMA_BASE_URL,
  getProxySecret = () => process.env.OLLAMA_PROXY_SECRET?.trim() || '',
  getModelName = getConfiguredOllamaModel,
  getEmbeddingModelName = getConfiguredOllamaEmbeddingModel,
  timeoutMs = 1000,
} = {}) {
  if (typeof fetchImpl !== 'function') {
    return {
      available: false,
      reason: 'service_unavailable',
      serviceAvailable: false,
      configuredModelAvailable: false,
      installedModels: [],
      embeddingModelAvailable: false,
    }
  }

  const model = getModelName()
  if (typeof model !== 'string' || !model.trim()) {
    return {
      available: false,
      reason: 'model_not_configured',
      serviceAvailable: false,
      configuredModelAvailable: false,
      installedModels: [],
      embeddingModelAvailable: false,
    }
  }
  const embeddingModel = getEmbeddingModelName()
  if (typeof embeddingModel !== 'string' || !embeddingModel.trim()) {
    return {
      available: false,
      reason: 'model_not_configured',
      serviceAvailable: false,
      configuredModelAvailable: false,
      installedModels: [],
      embeddingModelAvailable: false,
    }
  }

  try {
    const installedModels = await fetchInstalledModelNames({
      fetchImpl,
      getBaseUrl,
      getProxySecret,
      timeoutMs,
    })
    const configuredModelAvailable = isConfiguredModelListed(
      installedModels.map((name) => ({ name })),
      model,
    )
    return {
      available: configuredModelAvailable,
      reason: configuredModelAvailable ? null : 'model_not_installed',
      serviceAvailable: true,
      configuredModelAvailable,
      installedModels,
      embeddingModelAvailable: isConfiguredModelListed(
        installedModels.map((name) => ({ name })),
        embeddingModel,
      ),
    }
  } catch (error) {
    return {
      available: false,
      reason:
        error.code === 'OLLAMA_CONFIGURATION_INVALID'
          ? 'configuration_invalid'
          : 'service_unavailable',
      serviceAvailable: false,
      configuredModelAvailable: false,
      installedModels: [],
      embeddingModelAvailable: false,
    }
  }
}

export function createOllamaService({
  fetchImpl = globalThis.fetch,
  getBaseUrl = () =>
    process.env.OLLAMA_BASE_URL?.trim() || DEFAULT_OLLAMA_BASE_URL,
  getProxySecret = () => process.env.OLLAMA_PROXY_SECRET?.trim() || '',
  getModelName = getConfiguredOllamaModel,
  timeoutMs = Number.parseInt(
    process.env.OLLAMA_TIMEOUT_MS || String(DEFAULT_OLLAMA_TIMEOUT_MS),
    10,
  ),
  maxOutputTokens = Number(
    process.env.OLLAMA_MAX_OUTPUT_TOKENS ||
      String(DEFAULT_OLLAMA_MAX_OUTPUT_TOKENS),
  ),
  onGenerationMetrics = (metrics) =>
    console.info('Ollama generation metrics', metrics),
} = {}) {
  const visionCapabilities = new Map()

  async function validateAttachments(attachments = [], { modelName } = {}) {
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

    const model = modelName ?? getModelName()
    if (typeof model !== 'string' || !model.trim()) {
      throw new OllamaServiceError(
        'Ollama model configuration is missing.',
        'OLLAMA_MODEL_NOT_CONFIGURED',
      )
    }
    const normalizedModel = model.trim()
    const request = createOllamaRequest(
      getBaseUrl(),
      '/api/show',
      getProxySecret,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: normalizedModel }),
      },
    )
    const capabilityKey = `${request.url}\0${normalizedModel}`
    if (visionCapabilities.get(capabilityKey) === true) {
      return
    }

    const controller = new AbortController()
    let timedOut = false
    const timeout = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)
    let stage = 'response_headers'
    let upstreamStatus

    try {
      request.options.signal = controller.signal
      const response = await fetchImpl(request.url, request.options)
      upstreamStatus = response.status

      let payload
      try {
        payload = await response.json()
      } catch (error) {
        throw new OllamaServiceError(
          'Ollama returned an invalid response.',
          'OLLAMA_INVALID_RESPONSE',
          {
            cause: error,
            diagnostics: createOllamaDiagnostics({
              stage: 'response_headers',
              upstreamStatus,
              upstreamCategory: 'malformed_response',
            }),
          },
        )
      }

      if (!response.ok) {
        const providerMessage =
          typeof payload?.error === 'string' ? payload.error : ''
        const diagnostics = createOllamaDiagnostics({
          stage: 'response_headers',
          upstreamStatus,
          upstreamCategory: getOllamaFailureCategory(
            upstreamStatus,
            providerMessage,
          ),
        })
        if (isMissingModel(response.status, providerMessage)) {
          throw new OllamaServiceError(
            'The configured Ollama model is not available locally.',
            'OLLAMA_MODEL_NOT_FOUND',
            { diagnostics },
          )
        }
        throw new OllamaServiceError(
          'Ollama could not inspect the configured model.',
          'OLLAMA_REQUEST_FAILED',
          { diagnostics },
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
      if (timedOut || controller.signal.aborted || error?.name === 'AbortError') {
        throw new OllamaServiceError(
          'Ollama took too long to respond.',
          'OLLAMA_TIMEOUT',
          {
            cause: error,
            diagnostics: createOllamaDiagnostics({
              stage,
              upstreamStatus,
              upstreamCategory: 'timeout',
            }),
          },
        )
      }
      throw new OllamaServiceError(
        'Ollama is unavailable.',
        'OLLAMA_CONNECTION_FAILED',
        {
          cause: error,
          diagnostics: createOllamaDiagnostics({
            stage,
            upstreamStatus,
            upstreamCategory: 'connection_failure',
          }),
        },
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
    { modelName, maxOutputTokens: requestedMaxOutputTokens } = {},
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
    const outputTokenLimit = getOllamaMaxOutputTokens(
      requestedMaxOutputTokens,
      maxOutputTokens,
    )

    if (typeof fetchImpl !== 'function') {
      throw new OllamaServiceError(
        'Ollama is unavailable.',
        'OLLAMA_CONNECTION_FAILED',
      )
    }

    const model = modelName ?? getModelName()
    if (typeof model !== 'string' || !model.trim()) {
      throw new OllamaServiceError(
        'Ollama model configuration is missing.',
        'OLLAMA_MODEL_NOT_CONFIGURED',
      )
    }

    await validateAttachments(attachments, { modelName: model })
    const messages = [
      {
        role: 'system',
        content: OLLAMA_SYSTEM_INSTRUCTION,
      },
      ...buildConversationMessages(
        message,
        conversationHistory,
        attachments,
        retrievedReferences,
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
    const request = createOllamaRequest(
      getBaseUrl(),
      '/api/chat',
      getProxySecret,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: model.trim(),
          messages,
          options: { num_predict: outputTokenLimit },
          stream: false,
        }),
      },
    )
    const controller = new AbortController()
    let timedOut = false
    const timeout = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)
    const startedAt = performance.now()
    let stage = 'response_headers'
    let upstreamStatus
    let responseMetrics

    try {
      request.options.signal = controller.signal
      const response = await fetchImpl(request.url, request.options)
      upstreamStatus = response.status

      let payload
      try {
        payload = await response.json()
        responseMetrics = payload
      } catch (error) {
        throw new OllamaServiceError(
          'Ollama returned an invalid response.',
          'OLLAMA_INVALID_RESPONSE',
          {
            cause: error,
            diagnostics: createOllamaDiagnostics({
              stage: 'response_headers',
              upstreamStatus,
              upstreamCategory: 'malformed_response',
            }),
          },
        )
      }

      if (!response.ok) {
        const providerMessage =
          typeof payload?.error === 'string' ? payload.error : ''
        const diagnostics = createOllamaDiagnostics({
          stage: 'response_headers',
          upstreamStatus,
          upstreamCategory: getOllamaFailureCategory(
            upstreamStatus,
            providerMessage,
          ),
        })
        if (isMissingModel(response.status, providerMessage)) {
          throw new OllamaServiceError(
            'The configured Ollama model is not available locally.',
            'OLLAMA_MODEL_NOT_FOUND',
            { diagnostics },
          )
        }

        throw new OllamaServiceError(
          'Ollama could not generate a response.',
          'OLLAMA_REQUEST_FAILED',
          { diagnostics },
        )
      }

      stage = 'generation'
      const reply = payload?.message?.content
      if (typeof reply !== 'string' || !reply.trim()) {
        throw new OllamaServiceError(
          'Ollama returned an invalid response.',
          'OLLAMA_INVALID_RESPONSE',
          {
            diagnostics: createOllamaDiagnostics({
              stage,
              upstreamStatus,
              upstreamCategory: 'empty_response',
            }),
          },
        )
      }

      return reply.trim()
    } catch (error) {
      if (error instanceof AIProviderError) {
        throw error
      }
      if (timedOut || controller.signal.aborted || error?.name === 'AbortError') {
        throw new OllamaServiceError(
          'Ollama took too long to respond.',
          'OLLAMA_TIMEOUT',
          {
            cause: error,
            diagnostics: createOllamaDiagnostics({
              stage,
              upstreamStatus,
              upstreamCategory: 'timeout',
            }),
          },
        )
      }
      throw new OllamaServiceError(
        'Ollama is unavailable.',
        'OLLAMA_CONNECTION_FAILED',
        {
          cause: error,
          diagnostics: createOllamaDiagnostics({
            stage,
            upstreamStatus,
            upstreamCategory: 'connection_failure',
          }),
        },
      )
    } finally {
      clearTimeout(timeout)
      emitOllamaGenerationMetrics(
        onGenerationMetrics,
        createOllamaGenerationMetrics({
          model: model.trim(),
          numPredict: outputTokenLimit,
          response: responseMetrics,
          requestDurationMs: performance.now() - startedAt,
        }),
      )
    }
  }

  async function* streamOllamaResponse(
    message,
    conversationHistory = [],
    retrievedReferences = [],
    attachments = [],
    {
      signal,
      modelName,
      maxOutputTokens: requestedMaxOutputTokens,
    } = {},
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
    const outputTokenLimit = getOllamaMaxOutputTokens(
      requestedMaxOutputTokens,
      maxOutputTokens,
    )

    if (typeof fetchImpl !== 'function') {
      throw new OllamaServiceError(
        'Ollama is unavailable.',
        'OLLAMA_CONNECTION_FAILED',
      )
    }

    const model = modelName ?? getModelName()
    if (typeof model !== 'string' || !model.trim()) {
      throw new OllamaServiceError(
        'Ollama model configuration is missing.',
        'OLLAMA_MODEL_NOT_CONFIGURED',
      )
    }

    await validateAttachments(attachments, { modelName: model })
    const messages = [
      {
        role: 'system',
        content: OLLAMA_SYSTEM_INSTRUCTION,
      },
      ...buildConversationMessages(
        message,
        conversationHistory,
        attachments,
        retrievedReferences,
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

    const request = createOllamaRequest(
      getBaseUrl(),
      '/api/chat',
      getProxySecret,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          model: model.trim(),
          messages,
          options: { num_predict: outputTokenLimit },
          stream: true,
        }),
      },
    )
    const controller = new AbortController()
    const abortRequest = () => controller.abort()
    if (signal?.aborted) {
      controller.abort()
    } else {
      signal?.addEventListener('abort', abortRequest, { once: true })
    }
    let timedOut = false
    const timeout = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)
    const startedAt = performance.now()
    let reader
    let completed = false
    let stage = 'response_headers'
    let upstreamStatus
    let completionMetrics

    try {
      request.options.signal = controller.signal
      const response = await fetchImpl(request.url, request.options)
      upstreamStatus = response.status

      if (!response.ok) {
        let payload
        try {
          payload = await response.json()
        } catch (error) {
          throw new OllamaServiceError(
            'Ollama returned an invalid response.',
            'OLLAMA_INVALID_RESPONSE',
            {
              cause: error,
              diagnostics: createOllamaDiagnostics({
                stage: 'response_headers',
                upstreamStatus,
                upstreamCategory: 'malformed_response',
              }),
            },
          )
        }
        const providerMessage =
          typeof payload?.error === 'string' ? payload.error : ''
        const diagnostics = createOllamaDiagnostics({
          stage: 'response_headers',
          upstreamStatus,
          upstreamCategory: getOllamaFailureCategory(
            upstreamStatus,
            providerMessage,
          ),
        })
        if (isMissingModel(response.status, providerMessage)) {
          throw new OllamaServiceError(
            'The configured Ollama model is not available locally.',
            'OLLAMA_MODEL_NOT_FOUND',
            { diagnostics },
          )
        }
        throw new OllamaServiceError(
          'Ollama could not generate a response.',
          'OLLAMA_REQUEST_FAILED',
          { diagnostics },
        )
      }

      if (typeof response.body?.getReader !== 'function') {
        throw new OllamaServiceError(
          'Ollama returned an invalid response.',
          'OLLAMA_INVALID_RESPONSE',
          {
            diagnostics: createOllamaDiagnostics({
              stage: 'streaming',
              upstreamStatus,
              upstreamCategory: 'malformed_response',
              streamEndedWithoutCompletion: false,
            }),
          },
        )
      }

      reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let receivedText = false
      let streamDone = false
      let sawCompletion = false

      const parseRecord = (line, streamEndedWithoutCompletion = null) => {
        stage = 'ndjson_parsing'
        let record
        try {
          record = JSON.parse(line)
        } catch (error) {
          throw new OllamaServiceError(
            'Ollama returned an invalid response.',
            'OLLAMA_INVALID_RESPONSE',
            {
              cause: error,
              diagnostics: createOllamaDiagnostics({
                stage: 'ndjson_parsing',
                upstreamStatus,
                upstreamCategory: 'malformed_ndjson',
                streamEndedWithoutCompletion,
              }),
            },
          )
        }
        stage = 'generation'
        if (typeof record?.error === 'string') {
          throw new OllamaServiceError(
            'Ollama could not generate a response.',
            'OLLAMA_REQUEST_FAILED',
            {
              diagnostics: createOllamaDiagnostics({
                stage: 'generation',
                upstreamStatus,
                upstreamCategory: getOllamaFailureCategory(
                  upstreamStatus,
                  record.error,
                ),
                streamEndedWithoutCompletion: null,
              }),
            },
          )
        }
        return record
      }

      const recordText = (record) => {
        if (record?.done === true) {
          sawCompletion = true
          completionMetrics = record
        }
        const text = record?.message?.content
        if (typeof text === 'string' && text.length > 0) {
          receivedText = true
          return text
        }
        return ''
      }

      while (!streamDone) {
        stage = 'streaming'
        const { done, value } = await reader.read()
        buffer += decoder.decode(value, { stream: !done })
        const lines = buffer.split(/\r?\n/)
        buffer = lines.pop() ?? ''

        for (const line of lines) {
          if (!line.trim()) {
            continue
          }
          const record = parseRecord(line)
          const text = recordText(record)
          stage = 'streaming'
          if (text) {
            yield text
          }
        }

        if (done) {
          streamDone = true
        }
      }

      if (buffer.trim()) {
        const record = parseRecord(buffer, !sawCompletion)
        const text = recordText(record)
        if (text) {
          yield text
        }
      }

      if (!sawCompletion) {
        throw new OllamaServiceError(
          'Ollama returned an incomplete response.',
          'OLLAMA_INVALID_RESPONSE',
          {
            diagnostics: createOllamaDiagnostics({
              stage: 'streaming',
              upstreamStatus,
              upstreamCategory: 'incomplete_stream',
              streamEndedWithoutCompletion: true,
            }),
          },
        )
      }
      if (!receivedText) {
        throw new OllamaServiceError(
          'Ollama returned an invalid response.',
          'OLLAMA_INVALID_RESPONSE',
          {
            diagnostics: createOllamaDiagnostics({
              stage: 'generation',
              upstreamStatus,
              upstreamCategory: 'empty_response',
              streamEndedWithoutCompletion: false,
            }),
          },
        )
      }
      completed = true
    } catch (error) {
      if (error instanceof AIProviderError) {
        throw error
      }
      if (signal?.aborted && !timedOut) {
        throw error
      }
      if (timedOut || controller.signal.aborted || error?.name === 'AbortError') {
        throw new OllamaServiceError(
          'Ollama took too long to respond.',
          'OLLAMA_TIMEOUT',
          {
            cause: error,
            diagnostics: createOllamaDiagnostics({
              stage,
              upstreamStatus,
              upstreamCategory: 'timeout',
              streamEndedWithoutCompletion: null,
            }),
          },
        )
      }
      throw new OllamaServiceError(
        'Ollama is unavailable.',
        'OLLAMA_CONNECTION_FAILED',
        {
          cause: error,
          diagnostics: createOllamaDiagnostics({
            stage,
            upstreamStatus,
            upstreamCategory: 'connection_failure',
            streamEndedWithoutCompletion: null,
          }),
        },
      )
    } finally {
      clearTimeout(timeout)
      emitOllamaGenerationMetrics(
        onGenerationMetrics,
        createOllamaGenerationMetrics({
          model: model.trim(),
          numPredict: outputTokenLimit,
          response: completed ? completionMetrics : undefined,
          requestDurationMs: performance.now() - startedAt,
          streamCompleted: completed,
        }),
      )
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
