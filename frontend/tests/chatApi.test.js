import assert from 'node:assert/strict'
import test from 'node:test'
import { createChatApi } from '../src/services/chatApi.js'

const guestSessionId = 'c0a80123-4567-489a-9abc-1234567890ab'
const conversationId = 'd0a80123-4567-489a-9abc-1234567890ab'

function createFetch(responseBody) {
  const calls = []
  return {
    calls,
    fetchRequest: async (url, options) => {
      calls.push({ url, options })
      return {
        ok: true,
        async json() {
          return responseBody
        },
      }
    },
  }
}

test('sends a guest message without a conversation ID and returns the new ID', async () => {
  const fakeFetch = createFetch({
    reply: 'Try resting the joint.',
    conversationId,
  })
  const { sendChatMessage } = createChatApi({
    baseUrl: 'http://localhost:5000/',
    fetchRequest: fakeFetch.fetchRequest,
  })

  const result = await sendChatMessage('My knee hurts', guestSessionId)
  const request = fakeFetch.calls[0]

  assert.equal(request.url, 'http://localhost:5000/api/chat')
  assert.deepEqual(JSON.parse(request.options.body), {
    message: 'My knee hurts',
    guestSessionId,
  })
  assert.equal(request.options.credentials, 'include')
  assert.equal(request.options.headers['X-CSRF-Token'], undefined)
  assert.deepEqual(result, {
    reply: 'Try resting the joint.',
    conversationId,
    sources: [],
  })
})

test('returns source references included with a chat response', async () => {
  const sources = [
    {
      title: 'Knee pain',
      url: 'https://www.nhs.uk/conditions/knee-pain/',
      publisher: 'NHS',
    },
  ]
  const fakeFetch = createFetch({
    reply: 'General guidance.',
    conversationId,
    sources,
  })
  const { sendChatMessage } = createChatApi({
    baseUrl: 'http://localhost:5000',
    fetchRequest: fakeFetch.fetchRequest,
  })

  const result = await sendChatMessage('My knee hurts', guestSessionId)

  assert.deepEqual(result.sources, sources)
})

test('sends the explicitly selected AI mode and provider with the chat request', async () => {
  const fakeFetch = createFetch({
    reply: 'A brief response.',
    conversationId,
  })
  const { sendChatMessage } = createChatApi({
    baseUrl: 'http://localhost:5000',
    fetchRequest: fakeFetch.fetchRequest,
  })

  await sendChatMessage(
    'My knee hurts',
    guestSessionId,
    undefined,
    false,
    [],
    {},
    { mode: 'local', provider: 'ollama' },
  )

  assert.deepEqual(JSON.parse(fakeFetch.calls[0].options.body), {
    message: 'My knee hurts',
    guestSessionId,
    aiMode: 'local',
    aiProvider: 'ollama',
  })
})

test('includes the selected catalogue model ID in chat requests', async () => {
  const fakeFetch = createFetch({
    reply: 'A brief response.',
    conversationId,
  })
  const { sendChatMessage } = createChatApi({
    baseUrl: 'http://localhost:5000',
    fetchRequest: fakeFetch.fetchRequest,
  })

  await sendChatMessage(
    'My knee hurts',
    guestSessionId,
    undefined,
    false,
    [],
    {},
    {
      mode: 'cloud',
      provider: 'openrouter',
      modelId: 'openrouter:vendor/model:free',
    },
  )

  assert.deepEqual(JSON.parse(fakeFetch.calls[0].options.body), {
    message: 'My knee hurts',
    guestSessionId,
    aiMode: 'cloud',
    aiProvider: 'openrouter',
    aiModelId: 'openrouter:vendor/model:free',
  })
})

test('reads streaming tokens and final sources from the chat response', async () => {
  const sources = [
    { title: 'Knee pain', url: 'https://www.nhs.uk/conditions/knee-pain/' },
  ]
  const encoder = new TextEncoder()
  const responseBody = new ReadableStream({
    start(controller) {
      controller.enqueue(
        encoder.encode(
          'event: start\ndata: {"conversationId":"' + conversationId + '"}\n\n' +
            'event: token\ndata: {"text":"Knee pain can "}\n\n',
        ),
      )
      controller.enqueue(
        encoder.encode(
          'event: token\ndata: {"text":"have several causes."}\n\n' +
            `event: done\ndata: ${JSON.stringify({ conversationId, reply: 'Knee pain can have several causes.', sources })}\n\n`,
        ),
      )
      controller.close()
    },
  })
  const calls = []
  const callbacks = { conversationIds: [], tokens: [] }
  const { sendChatMessage } = createChatApi({
    baseUrl: 'http://localhost:5000',
    async fetchRequest(url, options) {
      calls.push({ url, options })
      return {
        ok: true,
        headers: new Headers({ 'content-type': 'text/event-stream' }),
        body: responseBody,
      }
    },
  })

  const result = await sendChatMessage(
    'What causes knee pain?',
    guestSessionId,
    undefined,
    false,
    [],
    {
      onConversationId(id) {
        callbacks.conversationIds.push(id)
      },
      onToken(text) {
        callbacks.tokens.push(text)
      },
    },
  )

  assert.equal(calls[0].options.headers.Accept, 'text/event-stream')
  assert.deepEqual(callbacks.conversationIds, [conversationId])
  assert.deepEqual(callbacks.tokens, ['Knee pain can ', 'have several causes.'])
  assert.deepEqual(result, {
    reply: 'Knee pain can have several causes.',
    conversationId,
    sources,
  })
})

test('surfaces a safe streaming failure without accepting incomplete output', async () => {
  const encoder = new TextEncoder()
  const responseBody = new ReadableStream({
    start(controller) {
      controller.enqueue(
        encoder.encode(
          `event: start\ndata: ${JSON.stringify({ conversationId })}\n\n` +
            'event: token\ndata: {"text":"Partial text"}\n\n',
        ),
      )
      controller.enqueue(
        encoder.encode(
          'event: error\ndata: {"error":"Groq is rate-limited.","providerStatus":{"provider":"groq","status":"rate_limited","apiKey":"private"}}\n\n',
        ),
      )
      controller.close()
    },
  })
  const { sendChatMessage } = createChatApi({
    baseUrl: 'http://localhost:5000',
    async fetchRequest() {
      return {
        ok: true,
        headers: new Headers({ 'content-type': 'text/event-stream' }),
        body: responseBody,
      }
    },
  })
  const streamedTokens = []

  await assert.rejects(
    sendChatMessage('What causes knee pain?', guestSessionId, undefined, false, [], {
      onToken(text) {
        streamedTokens.push(text)
      },
    }),
    (error) => {
      assert.equal(error.message, 'Groq is rate-limited.')
      assert.deepEqual(error.providerStatus, {
        provider: 'groq',
        status: 'rate_limited',
      })
      assert.equal(JSON.stringify(error.providerStatus).includes('private'), false)
      return true
    },
  )
  assert.deepEqual(streamedTokens, ['Partial text'])
})

test('sends the returned conversation ID with subsequent messages', async () => {
  const fakeFetch = createFetch({ reply: 'Thanks for the extra detail.', conversationId })
  const { sendChatMessage } = createChatApi({
    baseUrl: 'http://localhost:5000',
    fetchRequest: fakeFetch.fetchRequest,
  })

  await sendChatMessage('It started yesterday', guestSessionId, conversationId)

  assert.deepEqual(JSON.parse(fakeFetch.calls[0].options.body), {
    message: 'It started yesterday',
    guestSessionId,
    conversationId,
  })
})

test('fetches guest conversation history', async () => {
  const conversations = [
    { conversation_id: conversationId, title: 'Knee soreness' },
  ]
  const fakeFetch = createFetch({ conversations })
  const { fetchConversations } = createChatApi({
    baseUrl: 'http://localhost:5000',
    fetchRequest: fakeFetch.fetchRequest,
  })

  const result = await fetchConversations(guestSessionId)

  assert.equal(
    fakeFetch.calls[0].url,
    `http://localhost:5000/api/conversations?guestSessionId=${guestSessionId}`,
  )
  assert.equal(fakeFetch.calls[0].options.method, 'GET')
  assert.equal(fakeFetch.calls[0].options.credentials, 'include')
  assert.deepEqual(result, conversations)
})

test('fetches authenticated conversation history without a guest ID', async () => {
  const fakeFetch = createFetch({
    conversations: [{ conversation_id: conversationId, title: 'My chat' }],
  })
  const { fetchConversations } = createChatApi({
    baseUrl: 'http://localhost:5000',
    fetchRequest: fakeFetch.fetchRequest,
  })

  await fetchConversations(guestSessionId, true)

  assert.equal(
    fakeFetch.calls[0].url,
    'http://localhost:5000/api/conversations',
  )
  assert.equal(fakeFetch.calls[0].options.credentials, 'include')
})

test('fetches authenticated conversation messages without a guest ID', async () => {
  const fakeFetch = createFetch({ messages: [] })
  const { fetchConversationMessages } = createChatApi({
    baseUrl: 'http://localhost:5000',
    fetchRequest: fakeFetch.fetchRequest,
  })

  await fetchConversationMessages(conversationId, guestSessionId, true)

  assert.equal(
    fakeFetch.calls[0].url,
    `http://localhost:5000/api/conversations/${conversationId}/messages`,
  )
})

test('sends authenticated chat messages with credentials and no guest ID', async () => {
  const fakeFetch = createFetch({ reply: 'Try resting.', conversationId })
  let tokenRequests = 0
  const { sendChatMessage } = createChatApi({
    baseUrl: 'http://localhost:5000',
    fetchRequest: fakeFetch.fetchRequest,
    async fetchCsrfToken() {
      tokenRequests += 1
      return 'test-session-csrf-token'
    },
  })

  await sendChatMessage('My knee hurts', guestSessionId, undefined, true)

  assert.deepEqual(JSON.parse(fakeFetch.calls[0].options.body), {
    message: 'My knee hurts',
  })
  assert.equal(fakeFetch.calls[0].options.credentials, 'include')
  assert.equal(
    fakeFetch.calls[0].options.headers['X-CSRF-Token'],
    'test-session-csrf-token',
  )
  assert.equal(tokenRequests, 1)
})

test('sends the CSRF token with authenticated multipart attachment requests', async () => {
  const fakeFetch = createFetch({ reply: 'The report describes knee pain.', conversationId })
  const file = new Blob(['A knee report.'], { type: 'text/plain' })
  Object.defineProperty(file, 'name', { value: 'visit.txt' })
  const { sendChatMessage } = createChatApi({
    baseUrl: 'http://localhost:5000',
    fetchRequest: fakeFetch.fetchRequest,
    async fetchCsrfToken() {
      return 'test-session-csrf-token'
    },
  })

  await sendChatMessage(
    'Could you review this report?',
    guestSessionId,
    undefined,
    true,
    [file],
  )

  const request = fakeFetch.calls[0]
  assert.equal(request.options.credentials, 'include')
  assert.equal(
    request.options.headers['X-CSRF-Token'],
    'test-session-csrf-token',
  )
  assert.equal(request.options.headers['Content-Type'], undefined)
  assert.ok(request.options.body instanceof FormData)
  assert.equal(request.options.body.get('message'), 'Could you review this report?')
  assert.equal(request.options.body.has('guestSessionId'), false)
  assert.equal(request.options.body.getAll('attachments')[0].name, 'visit.txt')
})

test('propagates cancellation and preserves AbortError for the caller', async () => {
  const controller = new AbortController()
  let requestSignal
  const { sendChatMessage } = createChatApi({
    baseUrl: 'http://localhost:5000',
    fetchRequest(_url, options) {
      requestSignal = options.signal
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true },
        )
      })
    },
  })

  const pending = sendChatMessage(
    'What causes knee pain?',
    guestSessionId,
    undefined,
    false,
    [],
    {},
    undefined,
    controller.signal,
  )
  controller.abort()

  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(requestSignal, controller.signal)
})

test('sends files as multipart data without overriding the browser boundary', async () => {
  const fakeFetch = createFetch({ reply: 'The note says the knee was examined.', conversationId })
  const { sendChatMessage } = createChatApi({
    baseUrl: 'http://localhost:5000',
    fetchRequest: fakeFetch.fetchRequest,
  })
  const file = new Blob(['A knee report.'], { type: 'text/plain' })
  Object.defineProperty(file, 'name', { value: 'visit.txt' })

  await sendChatMessage(
    'What does this mean?',
    guestSessionId,
    undefined,
    false,
    [file],
  )

  const request = fakeFetch.calls[0]
  assert.equal(request.options.credentials, 'include')
  assert.deepEqual(request.options.headers, { Accept: 'text/event-stream' })
  assert.ok(request.options.body instanceof FormData)
  assert.equal(request.options.body.get('message'), 'What does this mean?')
  assert.equal(request.options.body.has('provider'), false)
  assert.equal(request.options.body.get('guestSessionId'), guestSessionId)
  assert.equal(request.options.body.getAll('attachments').length, 1)
  assert.equal(request.options.body.getAll('attachments')[0].name, 'visit.txt')
})

test('fetches messages for the requested guest conversation', async () => {
  const messages = [
    {
      message_id: 'a0a80123-4567-489a-9abc-1234567890ab',
      role: 'user',
      message_content: 'My knee hurts',
      created_at: '2026-11-28T10:00:00.000Z',
      provider: null,
      model_name: null,
    },
  ]
  const fakeFetch = createFetch({ messages })
  const { fetchConversationMessages } = createChatApi({
    baseUrl: 'http://localhost:5000',
    fetchRequest: fakeFetch.fetchRequest,
  })

  const result = await fetchConversationMessages(conversationId, guestSessionId)

  assert.equal(
    fakeFetch.calls[0].url,
    `http://localhost:5000/api/conversations/${conversationId}/messages?guestSessionId=${guestSessionId}`,
  )
  assert.equal(fakeFetch.calls[0].options.method, 'GET')
  assert.deepEqual(result, messages)
})

test('reports API errors from conversation history requests', async () => {
  const fakeFetch = createFetch({ error: 'Conversation not found.' })
  fakeFetch.fetchRequest = async (url, options) => {
    fakeFetch.calls.push({ url, options })
    return {
      ok: false,
      async json() {
        return { error: 'Conversation not found.' }
      },
    }
  }
  const { fetchConversations } = createChatApi({
    baseUrl: 'http://localhost:5000',
    fetchRequest: fakeFetch.fetchRequest,
  })

  await assert.rejects(
    fetchConversations(guestSessionId),
    /Conversation not found\./,
  )
})
