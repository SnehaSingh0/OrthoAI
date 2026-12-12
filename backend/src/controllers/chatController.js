import { AIProviderError } from '../services/ai/aiProviderError.js'
import {
  createLLMProvider,
  llmProvider,
  SUPPORTED_PROVIDER_NAMES,
} from '../services/ai/llmProvider.js'
import conversationRepository from '../repositories/conversationRepository.js'
import {
  AttachmentProcessingError,
  processAttachments,
} from '../services/attachments/attachmentProcessor.js'
import {
  classifyMessageIntent,
  getImmediateReply,
} from '../services/chatIntent.js'
import {
  buildClinicalRetrievalQuery,
  buildClinicalInterviewState,
  enforceClinicalFollowUpPolicy,
  formatClinicalInterviewContext,
  formatOllamaClinicalInterviewContext,
  getEpisodeTransitionClarification,
  getForcedClinicalAssessment,
  getUrgentClinicalAssessment,
  shouldForceClinicalAssessment,
} from '../services/clinicalInterviewGuard.js'
import { RAGServiceError } from '../services/rag/ragError.js'
import {
  createEmbeddingService,
  getConfiguredRagEmbeddingProviderName,
} from '../services/rag/embeddingService.js'
import {
  createRetrievalService,
  hasAnatomicalRegion,
} from '../services/rag/retrievalService.js'
import { mapSourceReferences } from '../services/rag/sourceReferences.js'
import { resolveSelectableModel } from '../services/ai/openRouterModelDiscovery.js'
import { getConfiguredOpenRouterModel } from '../services/ai/openRouterService.js'
import {
  MAX_CHAT_MESSAGE_CHARACTERS,
  MAX_CONTEXT_HISTORY_CHARACTERS,
  MAX_OUTPUT_TOKENS,
} from '../services/ai/generationLimits.js'

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ATTACHMENT_ONLY_MESSAGE =
  'Please review the attached orthopedic information.'
const MAX_CONTEXT_MESSAGES = 20
const MAX_INTERVIEW_HISTORY_MESSAGES = 100

function clearUploadedFiles(files) {
  for (const file of files) {
    if (Buffer.isBuffer(file?.buffer)) {
      file.buffer.fill(0)
    }
  }
}

function storedUserMessage(message, attachments) {
  if (attachments.length === 0) {
    return message
  }

  const content = message || ATTACHMENT_ONLY_MESSAGE
  const filenames = attachments.map((attachment) => attachment.filename)
  return `${content}\n\nAttached files: ${filenames.join(', ')}`
}

function limitHistoryCharacters(history, maximumCharacters) {
  let totalCharacters = 0
  const limitedHistory = []

  for (let index = history.length - 1; index >= 0; index -= 1) {
    const entry = history[index]
    const content =
      typeof entry?.message_content === 'string' ? entry.message_content : ''
    if (totalCharacters + content.length > maximumCharacters) {
      break
    }
    totalCharacters += content.length
    limitedHistory.unshift(entry)
  }

  if (limitedHistory[0]?.role === 'assistant') {
    limitedHistory.shift()
  }

  return limitedHistory
}

function writeSse(response, event, data) {
  response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

function getProviderFailureMetadata(error, provider) {
  const cause = error.cause
  const status = Number(cause?.status ?? cause?.statusCode)
  const causeMessage =
    typeof cause?.message === 'string' ? cause.message.toLowerCase() : ''
  const causeCode = String(cause?.code ?? cause?.error?.code ?? '').toLowerCase()
  const causeName = typeof cause?.name === 'string' ? cause.name : ''
  const upstreamCode =
    typeof cause?.code === 'string' &&
    /^[A-Z0-9_]{1,64}$/.test(cause.code)
      ? cause.code
      : undefined
  let upstreamCategory

  if (
    status === 408 ||
    status === 504 ||
    /timeout/i.test(`${causeName} ${causeCode}`)
  ) {
    upstreamCategory = 'timeout'
  } else if (status === 401 || status === 403) {
    upstreamCategory = 'authentication'
  } else if (status === 404) {
    upstreamCategory = 'model_unavailable'
  } else if (status === 503 || status >= 500) {
    upstreamCategory = 'service_unavailable'
  } else if (status === 429) {
    if (
      /quota|billing|insufficient[_ ]quota|daily|spend|prepay|credits|usage limit|resource_exhausted/.test(
        `${causeMessage} ${causeCode}`,
      )
    ) {
      upstreamCategory = 'quota_or_billing_limit'
    } else if (
      /rate.?limit|too many requests|requests per|tokens per/.test(
        `${causeMessage} ${causeCode}`,
      )
    ) {
      upstreamCategory = 'rate_limited'
    } else {
      upstreamCategory = 'rate_or_quota_limit'
    }
  }

  return {
    provider: provider.name,
    errorCode: error.code,
    ...(Number.isInteger(status) && status > 0
      ? { upstreamStatus: status }
      : {}),
    ...(upstreamCategory ? { upstreamCategory } : {}),
    ...(upstreamCode ? { upstreamCode } : {}),
  }
}

const OLLAMA_FAILURE_STAGES = new Set([
  'response_headers',
  'ndjson_parsing',
  'streaming',
  'generation',
  'unknown',
])
const OLLAMA_FAILURE_CATEGORIES = new Set([
  'authentication',
  'connection_failure',
  'context_limit',
  'empty_response',
  'incomplete_stream',
  'malformed_ndjson',
  'malformed_response',
  'model_unavailable',
  'quota_or_billing_limit',
  'rate_limited',
  'request_rejected',
  'resource_exhausted',
  'service_unavailable',
  'timeout',
  'upstream_error',
  'unknown',
])

function getOllamaFailureMetadata(error, provider) {
  const diagnostics = error?.diagnostics ?? {}
  const status = diagnostics.upstreamStatus
  const errorCode =
    typeof error?.code === 'string' &&
    /^OLLAMA_[A-Z0-9_]{1,64}$/.test(error.code)
      ? error.code
      : 'OLLAMA_UNKNOWN_ERROR'

  return {
    provider: provider.name,
    errorCode,
    failureStage: OLLAMA_FAILURE_STAGES.has(diagnostics.stage)
      ? diagnostics.stage
      : 'unknown',
    upstreamCategory: OLLAMA_FAILURE_CATEGORIES.has(
      diagnostics.upstreamCategory,
    )
      ? diagnostics.upstreamCategory
      : 'unknown',
    ...(Number.isInteger(status) && status >= 100 && status <= 599
      ? { upstreamStatus: status }
      : {}),
    streamEndedWithoutCompletion:
      typeof diagnostics.streamEndedWithoutCompletion === 'boolean'
        ? diagnostics.streamEndedWithoutCompletion
        : null,
  }
}

function logProviderFailure(error, provider) {
  console.error(
    'Chat provider request failed.',
    provider.name === 'ollama'
      ? getOllamaFailureMetadata(error, provider)
      : getProviderFailureMetadata(error, provider),
  )
}

function getProviderRequestFailure(error) {
  const cause = error.cause
  const status = Number(cause?.status ?? cause?.statusCode)
  const causeName = typeof cause?.name === 'string' ? cause.name : ''
  const causeCode = String(cause?.code ?? cause?.error?.code ?? '').toLowerCase()
  const causeMessage =
    typeof cause?.message === 'string' ? cause.message.toLowerCase() : ''

  if (
    status === 408 ||
    status === 504 ||
    /timeout/i.test(`${causeName} ${causeCode}`)
  ) {
    return {
      statusCode: 504,
      message:
        'The selected AI provider took too long to respond. Please try again.',
    }
  }

  if (status === 401 || status === 403) {
    return {
      statusCode: 503,
      message:
        'The selected AI provider is not authorized. Check its server configuration.',
    }
  }

  if (status === 429) {
    if (
      /quota|billing|insufficient[_ ]quota|daily|spend|prepay|credits|usage limit|resource_exhausted/.test(
        `${causeMessage} ${causeCode}`,
      )
    ) {
      return {
        statusCode: 503,
        message:
          'The selected AI provider account has reached a usage quota or billing limit. Check the account limits before retrying.',
      }
    }

    if (
      /rate.?limit|too many requests|requests per|tokens per/.test(
        `${causeMessage} ${causeCode}`,
      )
    ) {
      return {
        statusCode: 503,
        message:
          'The selected AI provider is rate-limited. Wait briefly before trying again.',
      }
    }

    return {
      statusCode: 503,
      message:
        'The selected AI provider has reached a request or usage limit. Please try again later.',
    }
  }

  if (status === 503) {
    return {
      statusCode: 503,
      message:
        'The selected AI provider is temporarily unavailable. Please try again later.',
    }
  }

  if (status === 404) {
    return {
      statusCode: 503,
      message:
        'The selected AI model is unavailable. Check the backend model configuration.',
    }
  }

  return {
    statusCode: 502,
    message: 'The selected AI provider could not generate a response. Please try again.',
  }
}

function getPublicChatFailure(
  error,
  provider,
  getRagEmbeddingProviderName = getConfiguredRagEmbeddingProviderName,
) {
  function groqStatus(status) {
    return { provider: 'groq', status }
  }

  if (error instanceof RAGServiceError) {
    console.error('RAG retrieval failed.')
    if (
      provider.name === 'groq' &&
      error.cause?.code === 'GROQ_EMBEDDING_PROVIDER_NOT_CONFIGURED'
    ) {
      return {
        statusCode: 503,
        message:
          'Groq chat requires RAG_EMBEDDING_PROVIDER to select a supported embedding provider.',
        providerStatus: groqStatus('temporarily_unavailable'),
      }
    }
    if (error.code === 'RAG_EMBEDDING_PROFILE_UNAVAILABLE') {
      return {
        statusCode: 503,
        message: getEmbeddingProfileFailureMessage(
          getRagEmbeddingProviderName(provider.name),
        ),
        ...(provider.name === 'groq'
          ? {
              providerStatus: groqStatus('temporarily_unavailable'),
            }
          : {}),
      }
    }
    return {
      statusCode: 503,
      message: getRagFailureMessage(
        error,
        getRagEmbeddingProviderName(provider.name),
      ),
    }
  }

  if (error instanceof AttachmentProcessingError) {
    return {
      statusCode:
        error.code === 'ATTACHMENT_TOO_LARGE' ||
        error.code === 'ATTACHMENT_COUNT_EXCEEDED'
          ? 413
          : 400,
      message: error.message,
    }
  }

  if (error instanceof AIProviderError) {
    if (
      provider.name === 'openrouter' ||
      error.code.startsWith('OPENROUTER_')
    ) {
      if (error.code === 'OPENROUTER_API_KEY_MISSING') {
        return {
          statusCode: 503,
          message:
            'OpenRouter is not configured on the backend. Set OPENROUTER_API_KEY in the backend environment.',
        }
      }
      if (error.code === 'OPENROUTER_MODEL_NOT_CONFIGURED') {
        return {
          statusCode: 503,
          message: 'OpenRouter has no model configured on the backend.',
        }
      }
      if (error.code === 'OPENROUTER_MODEL_NOT_FREE') {
        return {
          statusCode: 503,
          message:
            'OpenRouter is configured with a model that is not marked as a zero-cost variant. Check the backend model setting.',
        }
      }
      if (error.code === 'OPENROUTER_CATALOG_UNAVAILABLE') {
        return {
          statusCode: 503,
          message:
            'OpenRouter model pricing could not be verified. Try again later; no paid model fallback is used.',
        }
      }
      if (error.code === 'OPENROUTER_ROUTING_RESTRICTIONS_REQUIRED') {
        return {
          statusCode: 503,
          message:
            'OpenRouter privacy and zero-cost routing restrictions must remain enabled. No request was sent.',
        }
      }
      if (error.code === 'OPENROUTER_PRIVACY_PROVIDER_UNAVAILABLE') {
        return {
          statusCode: 503,
          message:
            'No privacy-compatible OpenRouter endpoint was found for the selected model. The model itself may also be unavailable. No fallback was used; try again later or choose another provider.',
        }
      }
      if (error.code === 'OPENROUTER_VISION_UNAVAILABLE') {
        return { statusCode: 422, message: error.message }
      }
      if (
        ['OPENROUTER_REQUEST_FAILED', 'OPENROUTER_INVALID_RESPONSE'].includes(
          error.code,
        )
      ) {
        console.error(
          'Chat provider request failed.',
          getProviderFailureMetadata(error, provider),
        )
        return getProviderRequestFailure(error)
      }
    }

    if (provider.name === 'groq') {
      if (error.code === 'GROQ_API_KEY_MISSING') {
        return {
          statusCode: 503,
          message:
            'Groq is not configured on the backend. Ask the service operator to configure it; OrthoAI will not switch providers automatically.',
          providerStatus: groqStatus('not_configured'),
        }
      }
      if (error.code === 'GROQ_VISION_UNAVAILABLE') {
        return { statusCode: 422, message: error.message }
      }
      if (error.code === 'GROQ_RATE_LIMITED') {
        return {
          statusCode: 503,
          message: 'Groq is rate-limited. Wait briefly before trying again.',
          providerStatus: groqStatus('rate_limited'),
        }
      }
      if (error.code === 'GROQ_QUOTA_EXCEEDED') {
        return {
          statusCode: 503,
          message:
            'The Groq account quota or usage limit has been reached. Check the account limits before retrying.',
          providerStatus: groqStatus('quota_exceeded'),
        }
      }
      if (error.code === 'GROQ_TIMEOUT') {
        return {
          statusCode: 504,
          message: 'Groq took too long to respond. Please try again.',
          providerStatus: groqStatus('temporarily_unavailable'),
        }
      }
      if (error.code === 'GROQ_MODEL_UNAVAILABLE') {
        return {
          statusCode: 503,
          message:
            'The configured Groq model is unavailable. Check GROQ_MODEL against Groq’s current supported models.',
          providerStatus: groqStatus('temporarily_unavailable'),
        }
      }
      if (error.code === 'GROQ_UNAUTHORIZED') {
        return {
          statusCode: 503,
          message:
            'Groq did not authorize this request. Check the server-side Groq configuration.',
          providerStatus: groqStatus('temporarily_unavailable'),
        }
      }
      if (error.code === 'GROQ_TEMPORARILY_UNAVAILABLE') {
        return {
          statusCode: 503,
          message: 'Groq is temporarily unavailable. Please try again later.',
          providerStatus: groqStatus('temporarily_unavailable'),
        }
      }
      if (error.code === 'GROQ_CONFIGURATION_INVALID') {
        return {
          statusCode: 503,
          message: 'Groq configuration is invalid. Check the backend settings.',
          providerStatus: groqStatus('temporarily_unavailable'),
        }
      }
      if (error.code === 'GROQ_MODEL_NOT_CONFIGURED') {
        return {
          statusCode: 503,
          message: 'Groq has no model configured on the backend.',
          providerStatus: groqStatus('temporarily_unavailable'),
        }
      }
      if (
        ['GROQ_REQUEST_FAILED', 'GROQ_INVALID_RESPONSE'].includes(error.code)
      ) {
        console.error(
          'Chat provider request failed.',
          getProviderFailureMetadata(error, provider),
        )
        return {
          statusCode: 502,
          message: 'Groq could not generate a response. Please try again.',
          providerStatus: groqStatus('temporarily_unavailable'),
        }
      }
    }

    if (error.code === 'OPENAI_API_KEY_MISSING') {
      return {
        statusCode: 503,
        message:
          'OpenAI is not configured on the backend. Ask the service operator to configure it; OrthoAI will not switch providers automatically.',
      }
    }

    if (error.code === 'OPENAI_MODEL_NOT_CONFIGURED') {
      return {
        statusCode: 503,
        message:
          'OpenAI has no model configured on the backend. Ask the service operator to check its configuration.',
      }
    }

    if (
      provider.name === 'ollama' &&
      error.code === 'OLLAMA_VISION_UNAVAILABLE'
    ) {
      return {
        statusCode: 422,
        message:
          'The configured local model cannot review images. Contact the service operator to choose a vision-capable local model or remove the image.',
      }
    }

    if (
      [
        'GEMINI_API_KEY_MISSING',
        'GEMINI_TIMEOUT_INVALID',
        'GEMINI_THINKING_LEVEL_INVALID',
        'OPENAI_CONFIGURATION_INVALID',
        'LLM_PROVIDER_UNSUPPORTED',
        'OLLAMA_CONNECTION_FAILED',
        'OLLAMA_CONFIGURATION_INVALID',
        'OLLAMA_MODEL_NOT_CONFIGURED',
        'OLLAMA_MODEL_NOT_FOUND',
      ].includes(error.code)
    ) {
      if (provider.name === 'ollama') {
        console.error(
          'Chat provider is unavailable or not configured.',
          getOllamaFailureMetadata(error, provider),
        )
      } else {
        console.error('Chat provider is unavailable or not configured.')
      }
      return {
        statusCode: 503,
        message:
          provider.name === 'ollama'
            ? 'The configured Ollama endpoint is unavailable. Check its secure connection and confirm the configured model is installed.'
            : [
                  'GEMINI_TIMEOUT_INVALID',
                  'GEMINI_THINKING_LEVEL_INVALID',
                  'OPENAI_CONFIGURATION_INVALID',
                ].includes(error.code)
              ? `The selected ${provider.name} configuration is invalid. Check the backend settings.`
              : 'OrthoAI is unavailable right now. Please try again later.',
      }
    }

    if (error.code === 'OLLAMA_TIMEOUT') {
      console.error(
        'Chat provider request timed out.',
        getOllamaFailureMetadata(error, provider),
      )
      return {
        statusCode: 504,
        message:
          provider.name === 'ollama'
            ? 'The configured Ollama endpoint did not respond in time. Please check its connection and try again.'
            : 'OrthoAI took too long to respond. Please try again.',
      }
    }

    if (
      [
        'GEMINI_REQUEST_FAILED',
        'OPENAI_REQUEST_FAILED',
        'OLLAMA_REQUEST_FAILED',
      ].includes(error.code)
    ) {
      logProviderFailure(error, provider)
      return getProviderRequestFailure(error)
    }

    if (provider.name === 'ollama' && error.diagnostics) {
      logProviderFailure(error, provider)
    } else {
      console.error('Chat provider request failed.')
    }
    return {
      statusCode: 502,
      message: 'OrthoAI could not generate a response. Please try again.',
    }
  }

  console.error('Unexpected chat request failure.')
  return {
    statusCode: 500,
    message: 'OrthoAI could not process your message. Please try again.',
  }
}

function getEmbeddingProfileFailureMessage(embeddingProviderName) {
  const providerLabels = {
    gemini: 'Gemini',
    openai: 'OpenAI',
    ollama: 'Ollama',
  }
  const providerLabel = providerLabels[embeddingProviderName]
  if (providerLabel) {
    return `No compatible ${providerLabel} embedding profile is indexed for the configured RAG model.`
  }
  return embeddingProviderName
    ? 'No compatible embedding profile is indexed for the configured RAG provider.'
    : 'RAG_EMBEDDING_PROVIDER is not configured, so no embedding profile can be selected.'
}

function getRagFailureMessage(error, embeddingProviderName) {
  const providerLabels = {
    gemini: 'Gemini',
    openai: 'OpenAI',
    ollama: 'Ollama',
  }
  const providerLabel = providerLabels[embeddingProviderName]
  const causeCodes = [
    error.code,
    error.cause?.code,
    error.cause?.cause?.code,
  ]
  const hasCauseCode = (...codes) =>
    codes.some((code) => causeCodes.includes(code))

  if (hasCauseCode('EMBEDDING_API_KEY_MISSING')) {
    return `${providerLabel ?? 'Configured'} embedding credentials are not configured.`
  }
  if (hasCauseCode('OLLAMA_EMBEDDING_MODEL_NOT_CONFIGURED')) {
    return `No ${providerLabel ?? 'configured'} embedding model is configured.`
  }
  if (hasCauseCode('OLLAMA_EMBEDDING_MODEL_NOT_FOUND')) {
    return `The configured ${providerLabel ?? 'embedding'} model is not installed.`
  }
  if (
    hasCauseCode(
      'OLLAMA_EMBEDDING_CONFIGURATION_INVALID',
      'INVALID_EMBEDDING_CONFIGURATION',
    )
  ) {
    return `${providerLabel ?? 'Configured'} embedding configuration is invalid.`
  }
  if (
    hasCauseCode('EMBEDDING_DIMENSION_MISMATCH') ||
    error.code === 'RAG_EMBEDDING_PROFILE_INVALID'
  ) {
    return `${providerLabel ?? 'Configured'} embedding dimensions or profile metadata are invalid.`
  }
  if (hasCauseCode('OLLAMA_EMBEDDING_TIMEOUT')) {
    return `${providerLabel ?? 'Configured'} embedding request timed out.`
  }
  if (hasCauseCode('OLLAMA_EMBEDDING_UNAVAILABLE')) {
    return `${providerLabel ?? 'Configured'} embedding service is unavailable.`
  }
  if (
    hasCauseCode(
      'EMBEDDING_REQUEST_FAILED',
      'OLLAMA_EMBEDDING_REQUEST_FAILED',
    )
  ) {
    return `${providerLabel ?? 'Configured'} embeddings could not process the retrieval query.`
  }
  if (hasCauseCode('EMBEDDING_PROVIDER_UNAVAILABLE')) {
    return `${providerLabel ?? 'Configured'} embedding provider is not configured.`
  }
  return providerLabel
    ? `Knowledge retrieval with ${providerLabel} embeddings is temporarily unavailable.`
    : embeddingProviderName
      ? 'The configured RAG embedding provider is unsupported.'
      : 'RAG_EMBEDDING_PROVIDER is not configured, so knowledge retrieval is unavailable.'
}

function resolveAISelection(
  body,
  defaultProvider,
  providerFactory,
  selectedModel,
  supportedProviderNames,
) {
  const { aiMode, aiProvider } = body
  if (selectedModel) {
    if (!supportedProviderNames.includes(selectedModel.provider)) {
      return { error: 'The selected AI model is unavailable or not supported.' }
    }
    const mode = typeof aiMode === 'string' ? aiMode.trim().toLowerCase() : ''
    const requestedProvider =
      typeof aiProvider === 'string' ? aiProvider.trim().toLowerCase() : ''
    const selectedMode =
      selectedModel.hosting === 'local' ? 'local' : 'cloud'
    if (
      (mode && mode !== selectedMode) ||
      (requestedProvider && requestedProvider !== selectedModel.provider)
    ) {
      return { error: 'The selected model does not match the requested AI mode.' }
    }
    return {
      provider: providerFactory(
        selectedModel.provider,
        selectedModel.modelId,
        selectedModel.capabilities,
      ),
      model: selectedModel,
    }
  }
  if (body.aiModelId !== undefined) {
    return { error: 'The selected AI model is unavailable or not supported.' }
  }
  if (aiMode === undefined && aiProvider === undefined) {
    return { provider: defaultProvider }
  }

  const mode = typeof aiMode === 'string' ? aiMode.trim().toLowerCase() : ''
  const requestedProvider =
    typeof aiProvider === 'string' ? aiProvider.trim().toLowerCase() : ''

  if (mode === 'local') {
    if (requestedProvider && requestedProvider !== 'ollama') {
      return { error: 'Local AI must use Ollama.' }
    }
    return { provider: providerFactory('ollama') }
  }

  if (
    mode === 'cloud' &&
    requestedProvider !== 'ollama' &&
    supportedProviderNames.includes(requestedProvider)
  ) {
    return { provider: providerFactory(requestedProvider) }
  }

  return {
    error: 'Choose a configured cloud provider or Local AI with Ollama.',
  }
}

export function createPostChatMessage(options = {}) {
  const repository = options.repository ?? conversationRepository
  const defaultProvider = options.provider ?? llmProvider
  const resolveModelSelection =
    options.resolveModelSelection ?? resolveSelectableModel
  const getOpenRouterModel =
    options.getOpenRouterModel ?? getConfiguredOpenRouterModel
  const providerFactory =
    options.createProvider ??
    ((providerName, modelName, modelCapabilities) =>
      createLLMProvider({ providerName, modelName, modelCapabilities }))
  const supportedProviderNames =
    options.supportedProviderNames ?? SUPPORTED_PROVIDER_NAMES
  const retrievalServiceCache = new Map()
  const getRagEmbeddingProviderName =
    options.getRagEmbeddingProviderName ??
    getConfiguredRagEmbeddingProviderName
  const recordTiming =
    options.onTiming ??
    ((stage, durationMs, providerName = defaultProvider.name) => {
      console.info('OrthoAI chat timing', {
        stage,
        provider: providerName,
        durationMs: Math.round(durationMs * 10) / 10,
      })
    })
  function getRetrieverForProvider(providerName) {
    if (options.getRetrieverForProvider) {
      return options.getRetrieverForProvider(providerName)
    }
    if (options.retrieveRelevantChunks) {
      return options.retrieveRelevantChunks
    }
    let service = retrievalServiceCache.get(providerName)
    if (!service) {
      service = createRetrievalService({
        embeddings: createEmbeddingService({ providerName }),
        onTiming: (stage, durationMs) =>
          recordTiming(stage, durationMs, providerName),
      })
      retrievalServiceCache.set(providerName, service)
    }
    return service.retrieveRelevantChunks
  }
  const processUploadedAttachments =
    options.processAttachments ?? processAttachments

  return async function postChatMessage(request, response) {
    const uploadedFiles = Array.isArray(request.files) ? request.files : []
    const requestStartedAt = performance.now()
    const abortController = new AbortController()
    const abortRequest = () => abortController.abort()
    const abortOnResponseClose = () => {
      if (!response.writableEnded) {
        abortRequest()
      }
    }
    request.on?.('aborted', abortRequest)
    response.on?.('close', abortOnResponseClose)
    if (request.aborted || response.destroyed) {
      abortRequest()
    }
    let provider = defaultProvider
    let streamStarted = false

    try {
      const { message, guestSessionId, conversationId } = request.body ?? {}
      const authenticatedUser = request.authenticatedUser
      const userId = authenticatedUser?.user_id
      const messageText = typeof message === 'string' ? message.trim() : ''

      if (!messageText && uploadedFiles.length === 0) {
        return response.status(400).json({
          error: 'Enter a message or attach a supported file.',
        })
      }

      if (messageText.length > MAX_CHAT_MESSAGE_CHARACTERS) {
        return response.status(413).json({
          error: `Messages must be ${MAX_CHAT_MESSAGE_CHARACTERS} characters or fewer.`,
        })
      }

      if (
        authenticatedUser &&
        (typeof userId !== 'string' || !UUID_PATTERN.test(userId))
      ) {
        return response.status(401).json({
          error: 'Authentication required.',
        })
      }

      if (
        !authenticatedUser &&
        (typeof guestSessionId !== 'string' ||
          !UUID_PATTERN.test(guestSessionId))
      ) {
        return response.status(400).json({
          error: 'Guest session ID must be a valid UUID.',
        })
      }

      if (
        conversationId !== undefined &&
        (typeof conversationId !== 'string' ||
          !UUID_PATTERN.test(conversationId))
      ) {
        return response.status(400).json({
          error: 'Conversation ID must be a valid UUID.',
        })
      }

      const requestBody = request.body ?? {}
      const requestedMode =
        typeof requestBody.aiMode === 'string'
          ? requestBody.aiMode.trim().toLowerCase()
          : ''
      const requestedProvider =
        typeof requestBody.aiProvider === 'string'
          ? requestBody.aiProvider.trim().toLowerCase()
          : ''
      const implicitOpenRouterSelection =
        requestBody.aiModelId === undefined &&
        ((requestedMode === 'cloud' &&
          requestedProvider === 'openrouter') ||
          (requestBody.aiMode === undefined &&
            requestBody.aiProvider === undefined &&
            defaultProvider.name === 'openrouter'))
      const modelSelectionId =
        typeof requestBody.aiModelId === 'string'
          ? requestBody.aiModelId.trim()
          : implicitOpenRouterSelection
            ? `openrouter:${getOpenRouterModel()}`
            : null
      const selectionBody =
        implicitOpenRouterSelection && modelSelectionId
          ? { ...requestBody, aiModelId: modelSelectionId }
          : requestBody
      const aiSelection = resolveAISelection(
        selectionBody,
        defaultProvider,
        providerFactory,
        modelSelectionId
          ? await resolveModelSelection(modelSelectionId)
          : null,
        supportedProviderNames,
      )
      if (aiSelection.error) {
        return response.status(400).json({ error: aiSelection.error })
      }
      provider = aiSelection.provider
      const ragEmbeddingProviderName =
        getRagEmbeddingProviderName(provider.name)
      const retrieverProviderName =
        provider.name === 'groq' && !ragEmbeddingProviderName
          ? provider.name
          : ragEmbeddingProviderName
      const retrieveRelevantChunks = getRetrieverForProvider(
        retrieverProviderName,
      )

      const attachments = await processUploadedAttachments(uploadedFiles)
      if (abortController.signal.aborted) {
        return
      }
      const promptMessage = messageText || ATTACHMENT_ONLY_MESSAGE

      if (typeof provider.validateAttachments === 'function') {
        await provider.validateAttachments(attachments)
        if (abortController.signal.aborted) {
          return
        }
      }

      const persistedMessage = storedUserMessage(messageText, attachments)
      const userPersistenceStartedAt = performance.now()
      let currentConversationId
      try {
        currentConversationId = userId
          ? await repository.prepareUserMessage({
              conversationId,
              userId,
              message: persistedMessage,
            })
          : await repository.prepareGuestMessage({
              conversationId,
              guestSessionId,
              message: persistedMessage,
            })
      } finally {
        recordTiming(
          'user_message_persistence',
          performance.now() - userPersistenceStartedAt,
          provider.name,
        )
      }
      if (abortController.signal.aborted) {
        return
      }

      if (!currentConversationId) {
        return response.status(404).json({
          error: 'Conversation not found.',
        })
      }

      let conversationHistory = []
      if (conversationId) {
        const historyStartedAt = performance.now()
        const historyLimit =
          MAX_INTERVIEW_HISTORY_MESSAGES + (attachments.length > 0 ? 1 : 0)
        try {
          conversationHistory = userId
            ? await repository.getUserConversationMessages({
                conversationId: currentConversationId,
                userId,
                limit: historyLimit,
              })
            : await repository.getGuestConversationMessages({
                conversationId: currentConversationId,
                guestSessionId,
                limit: historyLimit,
              })
          if (conversationHistory?.length >= historyLimit) {
            conversationHistory = userId
              ? await repository.getUserConversationMessages({
                  conversationId: currentConversationId,
                  userId,
                })
              : await repository.getGuestConversationMessages({
                  conversationId: currentConversationId,
                  guestSessionId,
                })
          }
        } finally {
          recordTiming(
            'conversation_history_lookup',
            performance.now() - historyStartedAt,
            provider.name,
          )
        }
        if (abortController.signal.aborted) {
          return
        }

        if (conversationHistory === null) {
          return response.status(404).json({
            error: 'Conversation not found.',
          })
        }
      }

      const recentGenerationHistory =
        attachments.length > 0
          ? conversationHistory.slice(0, -1)
          : conversationHistory
      const generationHistory = limitHistoryCharacters(
        recentGenerationHistory.slice(-MAX_CONTEXT_MESSAGES),
        MAX_CONTEXT_HISTORY_CHARACTERS,
      )
      const generateResponse =
        options.generateResponse
          ? options.generateResponse
          : provider.generateResponse
      const getModelName =
        options.getModelName
          ? options.getModelName
          : provider.getModelName
      const getProviderName =
        options.getProviderName
          ? options.getProviderName
          : () => provider.name
      const acceptHeader =
        typeof request.headers?.accept === 'string'
          ? request.headers.accept.toLowerCase()
          : ''
      const wantsStream = acceptHeader.includes('text/event-stream')
      const streamResponse =
        options.streamResponse ?? provider.streamResponse
      streamStarted = wantsStream && typeof streamResponse === 'function'

      if (streamStarted) {
        response.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
        response.setHeader('Cache-Control', 'no-cache, no-transform')
        response.setHeader('Connection', 'keep-alive')
        response.setHeader('X-Accel-Buffering', 'no')
        response.flushHeaders?.()
        writeSse(response, 'start', {
          conversationId: currentConversationId,
        })
      }

      const stateHistory = [...conversationHistory]
      const latestHistoryMessage = stateHistory.at(-1)
      const currentMessageInHistory =
        latestHistoryMessage?.role === 'user' &&
        latestHistoryMessage.message_content?.trim() === promptMessage
      if (!currentMessageInHistory) {
        stateHistory.push({
          role: 'user',
          message_content: promptMessage,
        })
      }

      const intentStartedAt = performance.now()
      const intent = classifyMessageIntent({
        message: promptMessage,
        history: conversationHistory,
        hasAttachments: attachments.length > 0,
      })
      recordTiming(
        'intent_classification',
        performance.now() - intentStartedAt,
        provider.name,
      )
      const immediateReply = getImmediateReply(intent)
      const interviewState = buildClinicalInterviewState(stateHistory)
      const urgentAssessment = getUrgentClinicalAssessment(
        promptMessage,
        stateHistory,
      )
      const episodeTransitionClarification =
        getEpisodeTransitionClarification(promptMessage, stateHistory)
      const directForcedAssessment =
        intent === 'assessment' && !episodeTransitionClarification
          ? getForcedClinicalAssessment(promptMessage, interviewState)
          : null
      const forcedAssessment = urgentAssessment ?? directForcedAssessment
      const forceClinicalAssessment =
        intent === 'assessment' &&
        !forcedAssessment &&
        !episodeTransitionClarification &&
        shouldForceClinicalAssessment(promptMessage, interviewState)
      const providerGenerationOptions =
        provider.name === 'ollama' && forceClinicalAssessment
          ? { maxOutputTokens: MAX_OUTPUT_TOKENS }
          : undefined
      const needsContinuitySummary =
        interviewState.clinicalComplaint &&
        ((intent === 'assessment' &&
          interviewState.active &&
          !interviewState.reportedSymptoms.includes(promptMessage) &&
          !interviewState.resolvedSymptoms.includes(promptMessage)) ||
          (recentGenerationHistory.length > generationHistory.length &&
            (interviewState.reportedSymptoms.length > 1 ||
              interviewState.questionsAsked.length > 0 ||
              interviewState.confirmedAnswers.length > 0 ||
              interviewState.confirmedNegativeSymptoms.length > 0 ||
              interviewState.unknownInformation.length > 0 ||
              interviewState.resolvedSymptoms.length > 0 ||
              interviewState.corrections.length > 0)))
      const currentMessageInGenerationHistory =
        generationHistory.at(-1)?.role === 'user' &&
        generationHistory.at(-1)?.message_content?.trim() === promptMessage
      const historyWithoutCurrentMessage = currentMessageInGenerationHistory
          ? generationHistory.slice(0, -1)
          : generationHistory
      const interviewContext =
        needsContinuitySummary
          ? provider.name === 'ollama'
            ? formatOllamaClinicalInterviewContext(
                interviewState,
                promptMessage,
                historyWithoutCurrentMessage,
              )
            : formatClinicalInterviewContext(interviewState)
          : ''
      const forceInstruction = forceClinicalAssessment
        ? provider.name === 'ollama'
          ? '[Assessment due: stop routine questions and provide a cautious, evidence-based assessment now. Use reported facts only, preserve uncertainty, confirmed negatives, and unknowns, include urgent guidance, and do not invent examination findings.]'
          : '[Application assessment guard: Stop routine questions now. Use the original complaint, confirmed answers, and latest corrections. If the reported facts support one leading orthopedic or musculoskeletal possibility, name it tentatively and explain exactly which reported facts make it plausible. Do not rank a condition by prevalence alone, including osteoarthritis. Mention no more than two alternatives, only when supported and useful. If the information is insufficient to identify a leading cause, do not force a diagnosis; say so plainly. Separate reported facts, confirmed negatives, and unknowns; do not treat unknowns as negative findings or introduce examination findings. Give relevant next steps and urgent-care guidance.]'
        : ''
      const providerMessage = [promptMessage, interviewContext, forceInstruction]
        .filter(Boolean)
        .join('\n\n')
      const providerHistory =
        interviewContext && currentMessageInGenerationHistory
          ? historyWithoutCurrentMessage
          : generationHistory
      let retrievedReferences = []
      let reply =
        forcedAssessment ??
        immediateReply ??
        episodeTransitionClarification ??
        ''

      if (!reply) {
        if (
          provider.supportsRag &&
          (intent !== 'assessment' || hasAnatomicalRegion(promptMessage))
        ) {
          let results
          const ragStartedAt = performance.now()
          try {
            const retrievalQuery = buildClinicalRetrievalQuery(
              promptMessage,
              interviewState,
            )
            results = await retrieveRelevantChunks(retrievalQuery)
          } catch (error) {
            if (error instanceof RAGServiceError) {
              if (
                provider.name === 'openrouter' &&
                error.code === 'RAG_EMBEDDING_PROFILE_UNAVAILABLE'
              ) {
                results = []
              } else {
              throw error
              }
            } else {
              throw new RAGServiceError(
                'Knowledge retrieval could not be completed.',
                'RAG_RETRIEVAL_FAILED',
                { cause: error },
              )
            }
          } finally {
            recordTiming(
              'rag_context_preparation',
              performance.now() - ragStartedAt,
              provider.name,
            )
          }
          if (abortController.signal.aborted) {
            return
          }
          if (!Array.isArray(results)) {
            throw new RAGServiceError(
              'Knowledge retrieval returned an invalid result.',
              'RAG_RETRIEVAL_FAILED',
            )
          }
          retrievedReferences = results
        }

        if (streamStarted) {
          const llmStartedAt = performance.now()
          const validateClinicalResponse =
            intent === 'assessment' && Boolean(interviewState.originalComplaint)
          try {
            let firstTokenRecorded = false
            const stream = streamResponse(
              providerMessage,
              providerHistory,
              retrievedReferences,
              attachments,
              {
                signal: abortController.signal,
                ...(providerGenerationOptions ?? {}),
              },
            )
            for await (const chunk of stream) {
              if (abortController.signal.aborted) {
                return
              }
              if (typeof chunk !== 'string') {
                throw new AIProviderError(
                  'The chat provider returned an invalid stream.',
                  'LLM_STREAM_INVALID',
                )
              }
              if (!firstTokenRecorded && chunk) {
                firstTokenRecorded = true
                recordTiming(
                  'llm_time_to_first_token',
                  performance.now() - llmStartedAt,
                  provider.name,
                )
              }
              reply += chunk
              if (chunk) {
                if (!validateClinicalResponse) {
                  writeSse(response, 'token', { text: chunk })
                }
              }
            }
          } finally {
            recordTiming(
              'llm_generation',
              performance.now() - llmStartedAt,
              provider.name,
            )
          }

          if (abortController.signal.aborted) {
            return
          }
          if (!reply.trim()) {
            throw new AIProviderError(
              'The chat provider returned an empty stream.',
              'LLM_STREAM_INVALID',
            )
          }
          if (validateClinicalResponse) {
            const validated = enforceClinicalFollowUpPolicy(
              reply.trim(),
              interviewState,
              { assessmentDue: forceClinicalAssessment },
            )
            reply = validated.reply
            writeSse(response, 'token', { text: reply })
          } else {
            reply = reply.trim()
          }
        } else {
          const llmStartedAt = performance.now()
          try {
            reply = providerGenerationOptions
              ? await generateResponse(
                  providerMessage,
                  providerHistory,
                  retrievedReferences,
                  attachments,
                  providerGenerationOptions,
                )
              : await generateResponse(
                  providerMessage,
                  providerHistory,
                  retrievedReferences,
                  attachments,
                )
          } finally {
            recordTiming(
              'llm_generation',
              performance.now() - llmStartedAt,
              provider.name,
            )
          }
          if (intent === 'assessment' && interviewState.originalComplaint) {
            const validated = enforceClinicalFollowUpPolicy(
              reply,
              interviewState,
              { assessmentDue: forceClinicalAssessment },
            )
            reply = validated.reply
          }
        }
      } else if (streamStarted) {
        writeSse(response, 'token', { text: reply })
      }

      if (abortController.signal.aborted) {
        return
      }
      const assistantPersistenceStartedAt = performance.now()
      try {
        await repository.saveAssistantMessage({
          conversationId: currentConversationId,
          message: reply,
          provider: getProviderName(),
          modelName: getModelName(),
          sources: retrievedReferences,
        })
      } finally {
        recordTiming(
          'assistant_message_persistence',
          performance.now() - assistantPersistenceStartedAt,
          provider.name,
        )
      }
      if (abortController.signal.aborted) {
        return
      }

      const sources = mapSourceReferences(
        retrievedReferences.filter(
          (reference) =>
            typeof reference?.chunk_id === 'string' && reference.chunk_id,
        ),
      )
      if (streamStarted) {
        writeSse(response, 'done', {
          conversationId: currentConversationId,
          reply,
          sources,
        })
        return response.end()
      }

      return response.status(200).json({
        reply,
        conversationId: currentConversationId,
        sources,
      })
    } catch (error) {
      if (abortController.signal.aborted) {
        return
      }
      const failure = getPublicChatFailure(
        error,
        provider,
        getRagEmbeddingProviderName,
      )
      if (response.headersSent) {
        if (!response.destroyed && !response.writableEnded) {
          writeSse(response, 'error', {
            error: failure.message,
            ...(failure.providerStatus
              ? { providerStatus: failure.providerStatus }
              : {}),
          })
          return response.end()
        }
        return
      }
      return response.status(failure.statusCode).json({
        error: failure.message,
        ...(failure.providerStatus
          ? { providerStatus: failure.providerStatus }
          : {}),
      })
    } finally {
      request.off?.('aborted', abortRequest)
      response.off?.('close', abortOnResponseClose)
      recordTiming(
        'backend_request_total',
        performance.now() - requestStartedAt,
        provider.name,
      )
      clearUploadedFiles(uploadedFiles)
      request.files = []
    }
  }
}

export const postChatMessage = createPostChatMessage()
