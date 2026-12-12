import OpenAI from 'openai'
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

const OPENAI_MAX_RETRIES = 0
const DEFAULT_OPENAI_TIMEOUT_MS = 120000

export class OpenAIServiceError extends AIProviderError {
  constructor(message, code, options) {
    super(message, code, options)
    this.name = 'OpenAIServiceError'
  }
}

export function getConfiguredOpenAIModel() {
  return getConfiguredModelId('openai') ?? ''
}

export function isOpenAIConfigured() {
  return Boolean(getRegistryCredential('openai'))
}

function toOpenAIMessages(
  message,
  conversationHistory,
  retrievedReferences,
  attachments,
) {
  const messages = buildConversationMessages(
    message,
    conversationHistory,
    attachments,
    retrievedReferences,
  )
  const imageAttachments = attachments.filter(
    (attachment) =>
      attachment.kind === 'image' && Buffer.isBuffer(attachment.buffer),
  )

  return [
    {
      role: 'system',
      content: buildSystemInstruction(),
    },
    ...messages.map((entry, index) => {
      if (index !== messages.length - 1 || imageAttachments.length === 0) {
        return entry
      }

      return {
        role: entry.role,
        content: [
          { type: 'text', text: entry.content },
          ...imageAttachments.map((attachment) => ({
            type: 'image_url',
            image_url: {
              url: `data:${attachment.mimeType};base64,${attachment.buffer.toString('base64')}`,
            },
          })),
        ],
      }
    }),
  ]
}

export function createOpenAIService({
  createClient = (apiKey, timeout, maxRetries, baseURL) =>
    new OpenAI({
      apiKey,
      baseURL,
      timeout,
      maxRetries,
    }),
  baseURL = getProviderConfig('openai').baseUrl,
  getApiKey = () => getRegistryCredential('openai'),
  getModelName = getConfiguredOpenAIModel,
  timeoutMs = DEFAULT_OPENAI_TIMEOUT_MS,
  maxOutputTokenParameter = 'max_completion_tokens',
} = {}) {
  async function generateOpenAIResponse(
    message,
    conversationHistory = [],
    retrievedReferences = [],
    attachments = [],
    { modelName, providerRouting } = {},
  ) {
    if (typeof message !== 'string' || !message.trim()) {
      throw new TypeError('OpenAI message must be a non-empty string.')
    }

    const apiKey = getApiKey()
    if (typeof apiKey !== 'string' || !apiKey.trim()) {
      throw new OpenAIServiceError(
        'OpenAI is not configured on the backend.',
        'OPENAI_API_KEY_MISSING',
      )
    }

    const model = modelName ?? getModelName()
    if (typeof model !== 'string' || !model.trim()) {
      throw new OpenAIServiceError(
        'OpenAI model configuration is missing.',
        'OPENAI_MODEL_NOT_CONFIGURED',
      )
    }

    if (!Number.isInteger(timeoutMs) || timeoutMs < 1) {
      throw new OpenAIServiceError(
        'OpenAI timeout configuration is invalid.',
        'OPENAI_CONFIGURATION_INVALID',
      )
    }

    try {
      const client = createClient(
        apiKey.trim(),
        timeoutMs,
        OPENAI_MAX_RETRIES,
        baseURL,
      )
      const response = await client.chat.completions.create({
        model: model.trim(),
        [maxOutputTokenParameter]: MAX_OUTPUT_TOKENS,
        ...(providerRouting ? { provider: providerRouting } : {}),
        messages: toOpenAIMessages(
          message,
          conversationHistory,
          retrievedReferences,
          attachments,
        ),
      })
      const reply = response?.choices?.[0]?.message?.content
      if (typeof reply !== 'string' || !reply.trim()) {
        throw new OpenAIServiceError(
          'OpenAI returned an invalid response.',
          'OPENAI_INVALID_RESPONSE',
        )
      }

      return reply.trim()
    } catch (error) {
      if (error instanceof OpenAIServiceError) {
        throw error
      }

      throw new OpenAIServiceError(
        'OpenAI could not generate a response.',
        'OPENAI_REQUEST_FAILED',
        { cause: error },
      )
    }
  }

  async function* streamOpenAIResponse(
    message,
    conversationHistory = [],
    retrievedReferences = [],
    attachments = [],
    { signal, modelName, providerRouting } = {},
  ) {
    if (typeof message !== 'string' || !message.trim()) {
      throw new TypeError('OpenAI message must be a non-empty string.')
    }

    const apiKey = getApiKey()
    if (typeof apiKey !== 'string' || !apiKey.trim()) {
      throw new OpenAIServiceError(
        'OpenAI is not configured on the backend.',
        'OPENAI_API_KEY_MISSING',
      )
    }

    const model = modelName ?? getModelName()
    if (typeof model !== 'string' || !model.trim()) {
      throw new OpenAIServiceError(
        'OpenAI model configuration is missing.',
        'OPENAI_MODEL_NOT_CONFIGURED',
      )
    }

    if (!Number.isInteger(timeoutMs) || timeoutMs < 1) {
      throw new OpenAIServiceError(
        'OpenAI timeout configuration is invalid.',
        'OPENAI_CONFIGURATION_INVALID',
      )
    }

    try {
      const client = createClient(
        apiKey.trim(),
        timeoutMs,
        OPENAI_MAX_RETRIES,
        baseURL,
      )
      const stream = await client.chat.completions.create(
        {
          model: model.trim(),
          [maxOutputTokenParameter]: MAX_OUTPUT_TOKENS,
          ...(providerRouting ? { provider: providerRouting } : {}),
          messages: toOpenAIMessages(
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
        throw new OpenAIServiceError(
          'OpenAI returned an invalid response.',
          'OPENAI_INVALID_RESPONSE',
        )
      }
    } catch (error) {
      if (error instanceof OpenAIServiceError) {
        throw error
      }

      throw new OpenAIServiceError(
        'OpenAI could not generate a response.',
        'OPENAI_REQUEST_FAILED',
        { cause: error },
      )
    }
  }

  generateOpenAIResponse.streamResponse = streamOpenAIResponse
  return generateOpenAIResponse
}

export const generateOpenAIResponse = createOpenAIService()
