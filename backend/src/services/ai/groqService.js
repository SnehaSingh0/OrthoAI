import OpenAI from 'openai'
import { AIProviderError } from './aiProviderError.js'
import {
  getConfiguredModelId,
  getRegistryCredential,
  getProviderConfig,
  modelRegistry,
} from './modelRegistry.js'
import {
  buildConversationMessages,
  buildSystemInstruction,
} from './conversationFormatter.js'
import { MAX_OUTPUT_TOKENS } from './generationLimits.js'

export const GROQ_API_BASE_URL = getProviderConfig('groq').baseUrl
export const DEFAULT_GROQ_MODEL = modelRegistry.providers.groq.defaultModelId

const GROQ_MAX_RETRIES = 0
const DEFAULT_GROQ_TIMEOUT_MS = 120000

export class GroqServiceError extends AIProviderError {
  constructor(message, code, options) {
    super(message, code, options)
    this.name = 'GroqServiceError'
  }
}

export function getConfiguredGroqModel() {
  return getConfiguredModelId('groq') ?? ''
}

export function isGroqConfigured() {
  return Boolean(getRegistryCredential('groq'))
}

export function validateGroqAttachments(attachments = []) {
  if (
    attachments.some(
      (attachment) =>
        attachment.kind === 'image' && Buffer.isBuffer(attachment.buffer),
    )
  ) {
    throw new GroqServiceError(
        'The Groq chat adapter currently supports text input only. Remove the image or select a vision-capable provider.',
      'GROQ_VISION_UNAVAILABLE',
    )
  }
}

function toGroqMessages(
  message,
  conversationHistory,
  retrievedReferences,
  attachments,
) {
  return [
    { role: 'system', content: buildSystemInstruction() },
    ...buildConversationMessages(
      message,
      conversationHistory,
      attachments,
      retrievedReferences,
    ),
  ]
}

function classifyGroqError(error) {
  const status = Number(error?.status ?? error?.statusCode)
  const errorCode = String(error?.code ?? error?.error?.code ?? '')
  const message = String(error?.message ?? '').toLowerCase()

  if (status === 429) {
    return /quota|billing|credits|spend|resource_exhausted|usage limit/.test(
      `${errorCode} ${message}`,
    )
      ? 'GROQ_QUOTA_EXCEEDED'
      : 'GROQ_RATE_LIMITED'
  }
  if (
    status === 408 ||
    status === 504 ||
    /timeout/i.test(String(error?.name ?? ''))
  ) {
    return 'GROQ_TIMEOUT'
  }
  if (
    status === 404 ||
    /model.{0,30}(not found|does not exist|unavailable)/i.test(message)
  ) {
    return 'GROQ_MODEL_UNAVAILABLE'
  }
  if (status === 401 || status === 403) {
    return 'GROQ_UNAUTHORIZED'
  }
  if (status >= 500) {
    return 'GROQ_TEMPORARILY_UNAVAILABLE'
  }
  return 'GROQ_REQUEST_FAILED'
}

function getGroqErrorMessage(code) {
  switch (code) {
    case 'GROQ_RATE_LIMITED':
      return 'Groq is rate-limited. Wait briefly before trying again.'
    case 'GROQ_QUOTA_EXCEEDED':
      return 'The Groq account quota or usage limit has been reached. Check the account limits before retrying.'
    case 'GROQ_TIMEOUT':
      return 'Groq took too long to respond. Please try again.'
    case 'GROQ_MODEL_UNAVAILABLE':
      return "The configured Groq model is unavailable. Check GROQ_MODEL against Groq's current supported models."
    case 'GROQ_UNAUTHORIZED':
      return 'Groq did not authorize this request. Check the server-side Groq configuration.'
    case 'GROQ_TEMPORARILY_UNAVAILABLE':
      return 'Groq is temporarily unavailable. Please try again later.'
    default:
      return 'Groq could not generate a response. Please try again.'
  }
}

export function createGroqService({
  createClient = (apiKey, timeout, maxRetries, baseURL) =>
    new OpenAI({
      apiKey,
      baseURL,
      timeout,
      maxRetries,
    }),
  getApiKey = () => getRegistryCredential('groq'),
  getModelName = getConfiguredGroqModel,
  timeoutMs = DEFAULT_GROQ_TIMEOUT_MS,
} = {}) {
  function getRequestConfiguration() {
    const apiKey = getApiKey()
    if (typeof apiKey !== 'string' || !apiKey.trim()) {
      throw new GroqServiceError(
        'Groq is not configured on the backend.',
        'GROQ_API_KEY_MISSING',
      )
    }

    const model = getModelName()
    if (typeof model !== 'string' || !model.trim()) {
      throw new GroqServiceError(
        'Groq model configuration is missing.',
        'GROQ_MODEL_NOT_CONFIGURED',
      )
    }

    if (!Number.isInteger(timeoutMs) || timeoutMs < 1) {
      throw new GroqServiceError(
        'Groq timeout configuration is invalid.',
        'GROQ_CONFIGURATION_INVALID',
      )
    }

    return { apiKey: apiKey.trim(), model: model.trim() }
  }

  async function generateGroqResponse(
    message,
    conversationHistory = [],
    retrievedReferences = [],
    attachments = [],
    { modelName } = {},
  ) {
    if (typeof message !== 'string' || !message.trim()) {
      throw new TypeError('Groq message must be a non-empty string.')
    }
    validateGroqAttachments(attachments)
    const { apiKey } = getRequestConfiguration()
    const model = modelName ?? getModelName()

    try {
      const client = createClient(
        apiKey,
        timeoutMs,
        GROQ_MAX_RETRIES,
        GROQ_API_BASE_URL,
      )
      const response = await client.chat.completions.create({
        model,
        max_tokens: MAX_OUTPUT_TOKENS,
        messages: toGroqMessages(
          message,
          conversationHistory,
          retrievedReferences,
          attachments,
        ),
      })
      const reply = response?.choices?.[0]?.message?.content
      if (typeof reply !== 'string' || !reply.trim()) {
        throw new GroqServiceError(
          'Groq returned an invalid response.',
          'GROQ_INVALID_RESPONSE',
        )
      }
      return reply.trim()
    } catch (error) {
      if (error instanceof GroqServiceError) {
        throw error
      }
      const code = classifyGroqError(error)
      throw new GroqServiceError(getGroqErrorMessage(code), code, {
        cause: error,
      })
    }
  }

  async function* streamGroqResponse(
    message,
    conversationHistory = [],
    retrievedReferences = [],
    attachments = [],
    { signal, modelName } = {},
  ) {
    if (typeof message !== 'string' || !message.trim()) {
      throw new TypeError('Groq message must be a non-empty string.')
    }
    validateGroqAttachments(attachments)
    const { apiKey } = getRequestConfiguration()
    const model = modelName ?? getModelName()

    try {
      const client = createClient(
        apiKey,
        timeoutMs,
        GROQ_MAX_RETRIES,
        GROQ_API_BASE_URL,
      )
      const stream = await client.chat.completions.create(
        {
          model,
          max_tokens: MAX_OUTPUT_TOKENS,
          messages: toGroqMessages(
            message,
            conversationHistory,
            retrievedReferences,
            attachments,
          ),
          stream: true,
        },
        { signal },
      )
      let receivedText = false
      for await (const chunk of stream) {
        const text = chunk?.choices?.[0]?.delta?.content
        if (typeof text === 'string' && text.length > 0) {
          receivedText = true
          yield text
        }
      }
      if (!receivedText) {
        throw new GroqServiceError(
          'Groq returned an invalid response.',
          'GROQ_INVALID_RESPONSE',
        )
      }
    } catch (error) {
      if (error instanceof GroqServiceError) {
        throw error
      }
      const code = classifyGroqError(error)
      throw new GroqServiceError(getGroqErrorMessage(code), code, {
        cause: error,
      })
    }
  }

  generateGroqResponse.streamResponse = streamGroqResponse
  return generateGroqResponse
}

export const generateGroqResponse = createGroqService()
