import { sanitizeRuntimeProviderStatus } from './providerApi.js'
import { authApi } from './authApi.js'

const apiBaseUrl = import.meta.env?.VITE_API_BASE_URL

async function readStreamingResponse(response, callbacks = {}) {
  if (typeof response.body?.getReader !== 'function') {
    throw new Error(
      'Streaming responses are not supported in this browser. Please try again.',
    )
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let eventName = ''
  let dataLines = []
  let reply = ''
  let conversationId = ''
  let sources = []
  let receivedDoneEvent = false
  let streamCompleted = false

  function dispatchEvent() {
    if (dataLines.length === 0) {
      eventName = ''
      return
    }

    let data
    try {
      data = JSON.parse(dataLines.join('\n'))
    } catch {
      throw new Error('OrthoAI returned an unexpected streaming response.')
    }

    if (eventName === 'start') {
      if (typeof data?.conversationId !== 'string' || !data.conversationId) {
        throw new Error('OrthoAI returned an unexpected streaming response.')
      }
      conversationId = data.conversationId
      callbacks.onConversationId?.(conversationId)
    } else if (eventName === 'token') {
      if (typeof data?.text !== 'string') {
        throw new Error('OrthoAI returned an unexpected streaming response.')
      }
      reply += data.text
      callbacks.onToken?.(data.text)
    } else if (eventName === 'done') {
      if (
        typeof data?.conversationId !== 'string' ||
        data.conversationId !== conversationId ||
        typeof data.reply !== 'string' ||
        !data.reply.trim() ||
        (data.sources !== undefined && !Array.isArray(data.sources))
      ) {
        throw new Error('OrthoAI returned an unexpected streaming response.')
      }
      reply = data.reply
      sources = data.sources ?? []
      receivedDoneEvent = true
    } else if (eventName === 'error') {
      const error = new Error(
        typeof data?.error === 'string'
          ? data.error
          : 'OrthoAI could not generate a response. Please try again.',
      )
      error.providerStatus = sanitizeRuntimeProviderStatus(
        data?.providerStatus,
      )
      throw error
    }

    eventName = ''
    dataLines = []
  }

  function readLine(line) {
    if (line === '') {
      dispatchEvent()
      return
    }
    if (line.startsWith(':')) {
      return
    }

    const separator = line.indexOf(':')
    const field = separator < 0 ? line : line.slice(0, separator)
    let value = separator < 0 ? '' : line.slice(separator + 1)
    if (value.startsWith(' ')) {
      value = value.slice(1)
    }
    if (field === 'event') {
      eventName = value
    } else if (field === 'data') {
      dataLines.push(value)
    }
  }

  try {
    let finished = false
    while (!finished) {
      const { done, value } = await reader.read()
      buffer += decoder.decode(value, { stream: !done })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const rawLine of lines) {
        readLine(rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine)
      }
      if (done) {
        if (buffer) {
          readLine(buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer)
        }
        dispatchEvent()
        streamCompleted = true
        finished = true
      }
    }
  } finally {
    if (!streamCompleted) {
      await reader.cancel().catch(() => {})
    }
    reader.releaseLock()
  }

  if (!conversationId || !receivedDoneEvent || !reply) {
    throw new Error('OrthoAI returned an unexpected streaming response.')
  }

  return { reply, conversationId, sources }
}

export function createChatApi({
  baseUrl = apiBaseUrl,
  fetchRequest = fetch,
  FormDataClass = globalThis.FormData,
  fetchCsrfToken = () => authApi.fetchCsrfToken(),
} = {}) {
  async function request(path, options, callbacks) {
    if (!baseUrl) {
      throw new Error(
        'Backend URL is not configured. Copy .env.example to .env in the frontend folder.',
      )
    }

    let response

    try {
      response = await fetchRequest(
        `${baseUrl.replace(/\/+$/, '')}${path}`,
        {
          ...options,
          credentials: 'include',
        },
      )
    } catch (error) {
      if (options.signal?.aborted || error?.name === 'AbortError') {
        throw error
      }
      throw new Error(
        "Couldn't reach OrthoAI right now. Check that the backend is running and try again.",
      )
    }

    const responseContentType =
      response.headers?.get?.('content-type')?.toLowerCase() ?? ''
    if (response.ok && responseContentType.includes('text/event-stream')) {
      return readStreamingResponse(response, callbacks)
    }

    const data = await response.json().catch(() => null)

    if (!response.ok) {
      const error = new Error(
        data?.error || 'OrthoAI could not process that message.',
      )
      error.status = response.status
      error.providerStatus = sanitizeRuntimeProviderStatus(
        data?.providerStatus,
      )
      throw error
    }

    return data
  }

  return {
    async sendChatMessage(
      message,
      guestSessionId,
      conversationId,
      isAuthenticated = false,
      attachments = [],
      callbacks = {},
      aiSelection,
      signal,
    ) {
      const requestBody = { message }
      if (!isAuthenticated) {
        requestBody.guestSessionId = guestSessionId
      }
      if (conversationId !== undefined) {
        requestBody.conversationId = conversationId
      }
      if (aiSelection) {
        requestBody.aiMode = aiSelection.mode
        requestBody.aiProvider = aiSelection.provider
        if (typeof aiSelection.modelId === 'string') {
          requestBody.aiModelId = aiSelection.modelId
        }
      }

      const csrfToken = isAuthenticated ? await fetchCsrfToken() : null
      if (isAuthenticated && (typeof csrfToken !== 'string' || !csrfToken)) {
        throw new Error('OrthoAI could not prepare a secure request. Please try again.')
      }

      let body
      let headers = { Accept: 'text/event-stream' }
      if (csrfToken) {
        headers['X-CSRF-Token'] = csrfToken
      }
      if (attachments.length > 0) {
        if (typeof FormDataClass !== 'function') {
          throw new Error(
            'File uploads are not supported in this browser. You can still send a text message.',
          )
        }
        body = new FormDataClass()
        for (const [key, value] of Object.entries(requestBody)) {
          body.append(key, value)
        }
        for (const file of attachments) {
          body.append('attachments', file, file.name)
        }
      } else {
        body = JSON.stringify(requestBody)
        headers = {
          Accept: 'text/event-stream',
          'Content-Type': 'application/json',
          ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
        }
      }

      const data = await request('/api/chat', {
        method: 'POST',
        headers,
        body,
        signal,
      }, callbacks)

      if (
        typeof data?.reply !== 'string' ||
        typeof data?.conversationId !== 'string' ||
        !data.conversationId ||
        (data.sources !== undefined && !Array.isArray(data.sources))
      ) {
        throw new Error(
          'OrthoAI returned an unexpected response. Please try again.',
        )
      }

      return {
        reply: data.reply,
        conversationId: data.conversationId,
        sources: data.sources ?? [],
      }
    },

    async fetchConversations(guestSessionId, isAuthenticated = false) {
      const query = new URLSearchParams()
      if (!isAuthenticated) {
        query.set('guestSessionId', guestSessionId)
      }
      const queryString = query.toString()
      const suffix = queryString ? `?${queryString}` : ''
      const data = await request(`/api/conversations${suffix}`, {
        method: 'GET',
      })

      if (!Array.isArray(data?.conversations)) {
        throw new Error(
          'OrthoAI returned an unexpected response. Please try again.',
        )
      }

      return data.conversations
    },

    async fetchConversationMessages(
      conversationId,
      guestSessionId,
      isAuthenticated = false,
    ) {
      const query = new URLSearchParams()
      if (!isAuthenticated) {
        query.set('guestSessionId', guestSessionId)
      }
      const queryString = query.toString()
      const suffix = queryString ? `?${queryString}` : ''
      const data = await request(
        `/api/conversations/${encodeURIComponent(conversationId)}/messages${suffix}`,
        { method: 'GET' },
      )

      if (!Array.isArray(data?.messages)) {
        throw new Error(
          'OrthoAI returned an unexpected response. Please try again.',
        )
      }

      return data.messages
    },
  }
}

export const {
  sendChatMessage,
  fetchConversations,
  fetchConversationMessages,
} = createChatApi()
