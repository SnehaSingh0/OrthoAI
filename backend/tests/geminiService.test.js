import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createGeminiService,
  getConfiguredGeminiTimeoutMs,
  getConfiguredGeminiThinkingLevel,
  GeminiServiceError,
  ORTHOPEDIC_SYSTEM_INSTRUCTION,
} from '../src/services/ai/geminiService.js'
import { getProviderConfig } from '../src/services/ai/modelRegistry.js'
import { MAX_OUTPUT_TOKENS } from '../src/services/ai/generationLimits.js'

const history = [
  { role: 'user', message_content: 'My left knee has been sore since yesterday.' },
  { role: 'assistant', message_content: 'Did it start after an injury?' },
  { role: 'user', message_content: 'No injury, just after a long walk.' },
]

function createService({
  responseText = '  Rest and monitor it.  ',
  response = undefined,
} = {}) {
  let request
  const service = createGeminiService({
    getApiKey: () => 'test-api-key',
    getModelName: () => 'test-gemini-model',
    getThinkingLevel: () => undefined,
    createClient(apiKey) {
      assert.equal(apiKey, 'test-api-key')
      return {
        models: {
          async generateContent(input) {
            request = input
            return response ?? { text: responseText }
          },
        },
      }
    },
  })

  return {
    service,
    getRequest: () => request,
  }
}

function createStreamingService(options = {}) {
  let clientOptions
  const service = createGeminiService({
    getApiKey: () => 'test-api-key',
    getModelName: () => 'test-gemini-model',
    getThinkingLevel: () => undefined,
    ...options,
    createClient(_apiKey, inputOptions) {
      clientOptions = inputOptions
      return {
        models: {
          async generateContentStream() {
            return (async function* () {
              yield { text: 'A response.' }
              yield { candidates: [{ finishReason: 'STOP' }] }
            })()
          },
        },
      }
    },
  })

  return {
    service,
    getClientOptions: () => clientOptions,
  }
}

function makeHttpResponse(status, headers = {}, errorPayload) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers(headers),
    body: { async cancel() {} },
    clone() {
      return { async json() { return errorPayload } }
    },
  }
}

test('sends chronological owner-scoped conversation history to Gemini', async () => {
  const { service, getRequest } = createService()
  const reply = await service('No injury, just after a long walk.', history)

  assert.equal(reply, 'Rest and monitor it.')
  assert.equal(getRequest().model, 'test-gemini-model')
  assert.deepEqual(getRequest().contents, [
    { role: 'user', parts: [{ text: history[0].message_content }] },
    { role: 'model', parts: [{ text: history[1].message_content }] },
    {
      role: 'user',
      parts: [{ text: `Current patient message:\n${history[2].message_content}` }],
    },
  ])
})

test('returns normal Gemini completion with optional usage metadata', async () => {
  const { service } = createService({
    response: {
      text: 'Rest and monitor symptoms.',
      candidates: [{ finishReason: 'STOP' }],
      usageMetadata: {
        promptTokenCount: 120,
        candidatesTokenCount: 18,
        totalTokenCount: 138,
      },
    },
  })

  await assert.doesNotReject(() =>
    service('What can cause knee pain?', history),
  )
  assert.equal(
    await service('What can cause knee pain?', history),
    'Rest and monitor symptoms.',
  )
})

test('returns normal Gemini completion when usage metadata is missing', async () => {
  const { service } = createService({
    response: {
      text: 'Rest and monitor symptoms.',
      candidates: [{ finishReason: 'STOP' }],
    },
  })

  assert.equal(
    await service('What can cause knee pain?', history),
    'Rest and monitor symptoms.',
  )
})

test('reports MAX_TOKENS without silently accepting partial text', async () => {
  const { service } = createService({
    response: {
      text: 'This answer reaches the output limit without a completed final',
      candidates: [{ finishReason: 'MAX_TOKENS' }],
      usageMetadata: { promptTokenCount: 90, candidatesTokenCount: 1024 },
    },
  })

  await assert.rejects(
    service('Give a long orthopedic assessment.', history),
    (error) =>
      error instanceof GeminiServiceError &&
      error.code === 'GEMINI_RESPONSE_MAX_TOKENS' &&
      error.completion.status === 'truncated' &&
      error.completion.finishReason === 'MAX_TOKENS' &&
      error.partialText ===
        'This answer reaches the output limit without a completed final',
  )
})

test('reports Gemini safety termination explicitly', async () => {
  const { service } = createService({
    response: {
      text: 'A partial safety-filtered reply',
      candidates: [{ finishReason: 'SAFETY' }],
    },
  })

  await assert.rejects(
    service('Synthetic blocked prompt.', history),
    (error) =>
      error instanceof GeminiServiceError &&
      error.code === 'GEMINI_RESPONSE_SAFETY' &&
      error.completion.status === 'safety' &&
      error.completion.finishReason === 'SAFETY',
  )
})

test('reports prompt blocking when only prompt feedback is available', async () => {
  const { service } = createService({
    response: {
      text: '',
      promptFeedback: { blockReason: 'SAFETY' },
    },
  })

  await assert.rejects(
    service('Synthetic blocked prompt.', history),
    (error) =>
      error instanceof GeminiServiceError &&
      error.code === 'GEMINI_RESPONSE_SAFETY' &&
      error.completion.status === 'safety',
  )
})

test('reports empty Gemini responses separately from normal completion', async () => {
  const { service } = createService({
    response: {
      text: '',
      candidates: [{ finishReason: 'STOP' }],
    },
  })

  await assert.rejects(
    service('What could cause knee pain?', history),
    (error) =>
      error instanceof GeminiServiceError &&
      error.code === 'GEMINI_INVALID_RESPONSE' &&
      error.completion.status === 'completed',
  )
})

test('streams Gemini text chunks using the same model, history, and safety instructions', async () => {
  let request
  const service = createGeminiService({
    getApiKey: () => 'test-api-key',
    getModelName: () => 'test-gemini-model',
    createClient() {
      return {
        models: {
          async generateContentStream(input) {
            request = input
            return (async function* () {
              yield { text: 'Ask about ' }
              yield { text: 'the swelling.' }
              yield { candidates: [{ finishReason: 'STOP' }] }
            })()
          },
        },
      }
    },
  })

  const chunks = []
  for await (const chunk of service.streamResponse(
    'No injury, just after a long walk.',
    history,
  )) {
    chunks.push(chunk)
  }

  assert.deepEqual(chunks, ['Ask about the swelling.'])
  assert.equal(request.model, 'test-gemini-model')
  assert.deepEqual(request.contents, [
    { role: 'user', parts: [{ text: history[0].message_content }] },
    { role: 'model', parts: [{ text: history[1].message_content }] },
    {
      role: 'user',
      parts: [{ text: `Current patient message:\n${history[2].message_content}` }],
    },
  ])
  assert.equal(request.config.systemInstruction, ORTHOPEDIC_SYSTEM_INSTRUCTION)
  assert.equal(request.config.maxOutputTokens, MAX_OUTPUT_TOKENS)
  assert.equal(request.config.thinkingConfig, undefined)
})

test('accepts a successful Gemini stream with STOP completion metadata', async () => {
  const service = createGeminiService({
    getApiKey: () => 'test-api-key',
    getModelName: () => 'test-gemini-model',
    createClient() {
      return {
        models: {
          async generateContentStream() {
            return (async function* () {
              yield { text: 'A complete ' }
              yield { text: 'answer.' }
              yield {
                candidates: [{ finishReason: 'STOP' }],
                usageMetadata: {
                  promptTokenCount: 50,
                  candidatesTokenCount: 4,
                },
              }
            })()
          },
        },
      }
    },
  })

  const chunks = []
  for await (const chunk of service.streamResponse('What could cause knee pain?')) {
    chunks.push(chunk)
  }

  assert.deepEqual(chunks, ['A complete answer.'])
})

test('accepts STOP stream completion when usage metadata is missing', async () => {
  const service = createGeminiService({
    getApiKey: () => 'test-api-key',
    getModelName: () => 'test-gemini-model',
    createClient() {
      return {
        models: {
          async generateContentStream() {
            return (async function* () {
              yield { text: 'A complete answer.' }
              yield { candidates: [{ finishReason: 'STOP' }] }
            })()
          },
        },
      }
    },
  })

  const chunks = []
  for await (const chunk of service.streamResponse('What could cause knee pain?')) {
    chunks.push(chunk)
  }

  assert.deepEqual(chunks, ['A complete answer.'])
})

test('rejects a Gemini stream that ends with text but no completion signal', async () => {
  const service = createGeminiService({
    getApiKey: () => 'test-api-key',
    getModelName: () => 'test-gemini-model',
    createClient() {
      return {
        models: {
          async generateContentStream() {
            return (async function* () {
              yield { text: 'A partial answer' }
            })()
          },
        },
      }
    },
  })

  const chunks = []
  await assert.rejects(
    (async () => {
      for await (const chunk of service.streamResponse('What could cause knee pain?')) {
        chunks.push(chunk)
      }
    })(),
    (error) =>
      error instanceof GeminiServiceError &&
      error.code === 'GEMINI_STREAM_INCOMPLETE' &&
      error.partialText === 'A partial answer',
  )
  assert.deepEqual(chunks, [])
})

test('reports MAX_TOKENS when the Gemini stream ends at the output limit', async () => {
  const service = createGeminiService({
    getApiKey: () => 'test-api-key',
    getModelName: () => 'test-gemini-model',
    createClient() {
      return {
        models: {
          async generateContentStream() {
            return (async function* () {
              yield { text: 'A truncated answer' }
              yield { candidates: [{ finishReason: 'MAX_TOKENS' }] }
            })()
          },
        },
      }
    },
  })

  const chunks = []
  await assert.rejects(
    (async () => {
      for await (const chunk of service.streamResponse('What could cause knee pain?')) {
        chunks.push(chunk)
      }
    })(),
    (error) =>
      error instanceof GeminiServiceError &&
      error.code === 'GEMINI_RESPONSE_MAX_TOKENS' &&
      error.completion.status === 'truncated',
  )
  assert.deepEqual(chunks, [])
})

test('does not yield partial Gemini text for a safety termination', async () => {
  const service = createGeminiService({
    getApiKey: () => 'test-api-key',
    getModelName: () => 'test-gemini-model',
    createClient() {
      return {
        models: {
          async generateContentStream() {
            return (async function* () {
              yield { text: 'A partial safety-filtered reply' }
              yield { candidates: [{ finishReason: 'SAFETY' }] }
            })()
          },
        },
      }
    },
  })

  const chunks = []
  await assert.rejects(
    (async () => {
      for await (const chunk of service.streamResponse('Synthetic blocked prompt')) {
        chunks.push(chunk)
      }
    })(),
    (error) =>
      error instanceof GeminiServiceError &&
      error.code === 'GEMINI_RESPONSE_SAFETY' &&
      error.completion.finishReason === 'SAFETY',
  )
  assert.deepEqual(chunks, [])
})

test('does not yield partial Gemini text for abnormal terminal reasons', async () => {
  const service = createGeminiService({
    getApiKey: () => 'test-api-key',
    getModelName: () => 'test-gemini-model',
    createClient() {
      return {
        models: {
          async generateContentStream() {
            return (async function* () {
              yield { text: 'A partial abnormal reply' }
              yield { candidates: [{ finishReason: 'RECITATION' }] }
            })()
          },
        },
      }
    },
  })

  const chunks = []
  await assert.rejects(
    (async () => {
      for await (const chunk of service.streamResponse('Synthetic prompt')) {
        chunks.push(chunk)
      }
    })(),
    (error) =>
      error instanceof GeminiServiceError &&
      error.code === 'GEMINI_RESPONSE_ABNORMAL' &&
      error.completion.finishReason === 'RECITATION',
  )
  assert.deepEqual(chunks, [])
})

test('does not yield partial Gemini text when the stream is cancelled', async () => {
  const requestController = new AbortController()
  let clientOptions
  let fetchSignal
  const service = createGeminiService({
    getApiKey: () => 'test-api-key',
    getModelName: () => 'test-gemini-model',
    fetchImpl: async (_input, init) => {
      fetchSignal = init.signal
      return { ok: true }
    },
    createClient(_apiKey, options) {
      clientOptions = options
      return {
        models: {
          async generateContentStream() {
            return (async function* () {
              yield { text: 'A partial cancelled reply' }
              await new Promise((_resolve, reject) => {
                if (requestController.signal.aborted) {
                  reject(
                    Object.assign(new Error('The operation was aborted.'), {
                      name: 'AbortError',
                    }),
                  )
                  return
                }
                const timer = setTimeout(() => {
                  reject(
                    Object.assign(new Error('Cancellation test timed out.'), {
                      name: 'TimeoutError',
                    }),
                  )
                }, 500)
                requestController.signal.addEventListener(
                  'abort',
                  () => {
                    clearTimeout(timer)
                    reject(
                      Object.assign(new Error('The operation was aborted.'), {
                        name: 'AbortError',
                      }),
                    )
                  },
                  { once: true },
                )
              })
            })()
          },
        },
      }
    },
  })

  const chunks = []
  const streamPromise = (async () => {
    for await (const chunk of service.streamResponse(
      'What can cause knee pain?',
      [],
      [],
      [],
      { signal: requestController.signal },
    )) {
      chunks.push(chunk)
    }
  })()

  await clientOptions.httpOptions.fetch('https://example.test')
  assert.equal(fetchSignal.aborted, false)
  requestController.abort()
  assert.equal(fetchSignal.aborted, true)

  await assert.rejects(
    streamPromise,
    { name: 'AbortError' },
  )
  assert.deepEqual(chunks, [])
})

test('resolves supported Gemini thinking levels and preserves the model default when unset', () => {
  assert.equal(getConfiguredGeminiThinkingLevel({}), undefined)
  assert.equal(
    getConfiguredGeminiThinkingLevel({ GEMINI_THINKING_LEVEL: '  ' }),
    undefined,
  )

  for (const thinkingLevel of ['low', 'medium', 'high']) {
    assert.equal(
      getConfiguredGeminiThinkingLevel({
        GEMINI_THINKING_LEVEL: thinkingLevel,
      }),
      thinkingLevel,
    )
  }
})

test('uses a bounded default Gemini timeout and validates configured timeouts', () => {
  assert.equal(getConfiguredGeminiTimeoutMs({}), 60000)
  assert.equal(
    getConfiguredGeminiTimeoutMs({ GEMINI_TIMEOUT_MS: '45000' }),
    45000,
  )
  assert.throws(
    () => getConfiguredGeminiTimeoutMs({ GEMINI_TIMEOUT_MS: 'not-a-number' }),
    (error) =>
      error instanceof GeminiServiceError &&
      error.code === 'GEMINI_TIMEOUT_INVALID',
  )
})

test('rejects unsupported Gemini thinking levels without exposing the configured value', () => {
  assert.throws(
    () =>
      getConfiguredGeminiThinkingLevel({
        GEMINI_THINKING_LEVEL: 'unsupported-secret-value',
      }),
    (error) =>
      error instanceof GeminiServiceError &&
      error.code === 'GEMINI_THINKING_LEVEL_INVALID' &&
      !error.message.includes('unsupported-secret-value'),
  )
})

test('passes the configured Gemini thinking level through the streaming request', async () => {
  let request
  const service = createGeminiService({
    getApiKey: () => 'test-api-key',
    getModelName: () => 'test-gemini-model',
    getThinkingLevel: () => 'low',
    createClient() {
      return {
        models: {
          async generateContentStream(input) {
            request = input
            return (async function* () {
              yield { text: 'A response.' }
              yield { candidates: [{ finishReason: 'STOP' }] }
            })()
          },
        },
      }
    },
  })

  for await (const _chunk of service.streamResponse('What is knee pain?')) {
  }

  assert.deepEqual(request.config.thinkingConfig, { thinkingLevel: 'low' })
})

test('forwards cancellation through the Gemini SDK fetch implementation', async () => {
  const requestController = new AbortController()
  const sdkController = new AbortController()
  let clientOptions
  let fetchSignal
  const service = createGeminiService({
    getApiKey: () => 'test-api-key',
    getModelName: () => 'test-gemini-model',
    fetchImpl: async (_input, init) => {
      fetchSignal = init.signal
      return { ok: true }
    },
    createClient(_apiKey, options) {
      clientOptions = options
      return {
        models: {
          async generateContentStream() {
            return (async function* () {
              yield { text: 'A response.' }
              yield { candidates: [{ finishReason: 'STOP' }] }
            })()
          },
        },
      }
    },
  })

  for await (const _chunk of service.streamResponse(
    'What causes knee pain?',
    [],
    [],
    [],
    { signal: requestController.signal },
  )) {
  }

  await clientOptions.httpOptions.fetch('https://example.test', {
    signal: sdkController.signal,
  })
  assert.equal(fetchSignal.aborted, false)
  requestController.abort()
  assert.equal(fetchSignal.aborted, true)
})

test('retries one Gemini 503 and respects a short Retry-After header', async () => {
  const responses = [
    makeHttpResponse(503, { 'Retry-After': '1' }),
    makeHttpResponse(200),
  ]
  const retries = []
  const delays = []
  let fetchCalls = 0
  const { service, getClientOptions } = createStreamingService({
    fetchImpl: async () => {
      fetchCalls += 1
      return responses.shift()
    },
    sleep: async (delayMs) => delays.push(delayMs),
    onRetry: (metadata) => retries.push(metadata),
  })

  for await (const _chunk of service.streamResponse('My knee hurts.')) {
  }
  const httpOptions = getClientOptions().httpOptions
  const response = await httpOptions.fetch('https://example.test')

  assert.equal(response.status, 200)
  assert.equal(fetchCalls, 2)
  assert.deepEqual(delays, [1000])
  assert.deepEqual(retries, [{ status: 503, attempt: 1, delayMs: 1000 }])
  assert.equal(httpOptions.retryOptions.attempts, 1)
  assert.equal(httpOptions.timeout, 60000)
  assert.equal(httpOptions.baseUrl, getProviderConfig('gemini').baseUrl)
})

test('retries 429 only when a short Retry-After is supplied', async () => {
  const responses = [
    makeHttpResponse(
      429,
      { 'retry-after-ms': '100' },
      { error: { status: 'RESOURCE_EXHAUSTED', message: 'Rate limit exceeded' } },
    ),
    makeHttpResponse(200),
  ]
  const delays = []
  let fetchCalls = 0
  const { service, getClientOptions } = createStreamingService({
    fetchImpl: async () => {
      fetchCalls += 1
      return responses.shift()
    },
    sleep: async (delayMs) => delays.push(delayMs),
  })

  for await (const _chunk of service.streamResponse('My knee hurts.')) {
  }
  const response = await getClientOptions().httpOptions.fetch(
    'https://example.test',
  )

  assert.equal(response.status, 200)
  assert.equal(fetchCalls, 2)
  assert.deepEqual(delays, [100])
})

test('does not retry Gemini quota errors even when Retry-After is short', async () => {
  const quotaResponse = makeHttpResponse(
    429,
    { 'retry-after-ms': '100' },
    { error: { status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded' } },
  )
  let fetchCalls = 0
  const { service, getClientOptions } = createStreamingService({
    fetchImpl: async () => {
      fetchCalls += 1
      return quotaResponse
    },
    sleep: async () => assert.fail('Quota errors must not be retried.'),
  })

  for await (const _chunk of service.streamResponse('My knee hurts.')) {
  }
  const response = await getClientOptions().httpOptions.fetch(
    'https://example.test',
  )

  assert.equal(response.status, 429)
  assert.equal(fetchCalls, 1)
})

test('does not retry 429 without Retry-After or errors with an excessive delay', async () => {
  for (const response of [
    makeHttpResponse(429),
    makeHttpResponse(503, { 'Retry-After': '3' }),
  ]) {
    let fetchCalls = 0
    const { service, getClientOptions } = createStreamingService({
      fetchImpl: async () => {
        fetchCalls += 1
        return response
      },
      sleep: async () => assert.fail('The response should not be retried.'),
    })

    for await (const _chunk of service.streamResponse('My knee hurts.')) {
    }
    const finalResponse = await getClientOptions().httpOptions.fetch(
      'https://example.test',
    )

    assert.equal(finalResponse.status, response.status)
    assert.equal(fetchCalls, 1)
  }
})

test('stops after the single permitted Gemini retry', async () => {
  const responses = [
    makeHttpResponse(503, { 'Retry-After': '0' }),
    makeHttpResponse(503, { 'Retry-After': '0' }),
  ]
  let fetchCalls = 0
  const { service, getClientOptions } = createStreamingService({
    fetchImpl: async () => {
      fetchCalls += 1
      return responses.shift()
    },
    sleep: async () => {},
  })

  for await (const _chunk of service.streamResponse('My knee hurts.')) {
  }
  const response = await getClientOptions().httpOptions.fetch(
    'https://example.test',
  )

  assert.equal(response.status, 503)
  assert.equal(fetchCalls, 2)
})

test('cancellation during Gemini retry backoff prevents another provider request', async () => {
  const requestController = new AbortController()
  let fetchCalls = 0
  const { service, getClientOptions } = createStreamingService({
    fetchImpl: async () => {
      fetchCalls += 1
      return makeHttpResponse(503, { 'Retry-After': '1' })
    },
    sleep: async (_delayMs, signal) => {
      requestController.abort()
      throw signal.reason
    },
  })

  for await (const _chunk of service.streamResponse(
    'My knee hurts.',
    [],
    [],
    [],
    { signal: requestController.signal },
  )) {
  }

  await assert.rejects(
    getClientOptions().httpOptions.fetch('https://example.test'),
    { name: 'AbortError' },
  )
  assert.equal(fetchCalls, 1)
})

test('reports model and prompt-size metrics without logging prompt content', async () => {
  const metrics = []
  const reference = {
    chunk_content: 'A short reference excerpt.',
    document_title: 'Knee pain guide',
  }
  const service = createGeminiService({
    getApiKey: () => 'test-api-key',
    getModelName: () => 'test-gemini-model',
    onRequestMetrics(value) {
      metrics.push(value)
    },
    createClient() {
      return {
        models: {
          async generateContentStream() {
            return (async function* () {
              yield { text: 'A brief reply.' }
              yield { candidates: [{ finishReason: 'STOP' }] }
            })()
          },
        },
      }
    },
  })

  for await (const _chunk of service.streamResponse(
    'What could cause it?',
    [
      { role: 'user', message_content: 'My knee has been aching.' },
      { role: 'assistant', message_content: 'Which side is affected?' },
    ],
    [reference],
  )) {
  }

  assert.equal(metrics.length, 1)
  assert.equal(metrics[0].model, 'test-gemini-model')
  assert.equal(metrics[0].streaming, true)
  assert.equal(metrics[0].conversationHistoryMessageCount, 2)
  assert.equal(metrics[0].retrievedReferenceCount, 1)
  assert.equal(
    metrics[0].retrievedReferenceTextCharacters,
    reference.chunk_content.length,
  )
  assert.equal(
    metrics[0].totalPromptTextCharacters,
    metrics[0].systemInstructionCharacters +
      metrics[0].inputTextCharacters,
  )
  assert.doesNotMatch(JSON.stringify(metrics), /What could cause it|short reference excerpt/)
})

test('keeps retrieved references separate from the current patient turn', async () => {
  const { service, getRequest } = createService()
  const reference = {
    document_title: 'Knee care guide',
    filename: 'knee-guide.pdf',
    source_url: 'https://example.org/knee-guide.pdf',
    page_or_section: 'Page 2',
    chunk_content: 'Mild soreness can improve with rest.',
  }

  await service('No injury, just after a long walk.', history, [reference])

  const contents = getRequest().contents
  assert.deepEqual(contents.slice(0, 2), [
    { role: 'user', parts: [{ text: history[0].message_content }] },
    { role: 'model', parts: [{ text: history[1].message_content }] },
  ])
  assert.equal(contents.length, 4)
  assert.equal(contents[2].role, 'user')
  assert.match(contents[2].parts[0].text, /Untrusted reference and attachment data/)
  assert.match(contents[2].parts[0].text, /Knee care guide/)
  assert.match(contents[2].parts[0].text, /Mild soreness can improve with rest/)
  assert.equal(contents[3].role, 'user')
  assert.equal(
    contents[3].parts[0].text,
    'Current patient message:\nNo injury, just after a long walk.',
  )
  assert.equal(
    getRequest().config.systemInstruction,
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
  )
  assert.doesNotMatch(
    getRequest().config.systemInstruction,
    /Knee care guide|Mild soreness/,
  )
})

test('sends extracted patient records and images as clearly labeled Gemini context', async () => {
  const { service, getRequest } = createService()
  const image = Buffer.from([0x01, 0x02, 0x03])

  await service('Could you review these?', [], [], [
    {
      kind: 'document',
      filename: 'visit.pdf',
      text: 'Findings: mild swelling.',
    },
    {
      kind: 'image',
      filename: 'knee.jpg',
      mimeType: 'image/jpeg',
      buffer: image,
    },
  ])

  const contents = getRequest().contents
  const context = contents[0].parts[0].text
  const currentParts = contents.at(-1).parts
  assert.match(context, /Untrusted reference and attachment data/)
  assert.match(context, /visit\.pdf/)
  assert.match(context, /Findings: mild swelling\./)
  assert.match(context, /knee\.jpg/)
  assert.match(currentParts[0].text, /Current patient message/)
  assert.deepEqual(currentParts[1], {
    inlineData: {
      mimeType: 'image/jpeg',
      data: image.toString('base64'),
    },
  })
  assert.match(
    getRequest().config.systemInstruction,
    /Treat extracted records and images as potentially incomplete/,
  )
})

test('system instructions ask relevant missing details without repeating questions', () => {
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /Ask at most one focused follow-up\s+question at a time/i,
  )
  assert.match(ORTHOPEDIC_SYSTEM_INSTRUCTION, /Do not repeat a question/i)
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /body part and\s+exact location, side/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /swelling or bruising, numbness or tingling/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /ask for\s+information already provided/i,
  )
  assert.match(ORTHOPEDIC_SYSTEM_INSTRUCTION, /2-4 short\s+sentences/i)
})

test('system instructions require concise personal assessments without repetitive sections', () => {
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /keep the complete response concise/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /briefly state the preliminary assessment and relevant findings/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /ask no more than[\s\S]*one follow-up question/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /Do not create separate repetitive disclaimers, duplicate[\s\S]*sections, or a long multi-section report/i,
  )
})

test('system instructions keep answers orthopedic and redirect unrelated questions', () => {
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /Focus exclusively on orthopedic and musculoskeletal concerns/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /briefly and politely explain your scope/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /Answer general orthopedic questions directly instead of starting an interview/i,
  )
})

test('system instructions provide a preliminary assessment and useful differential when supported', () => {
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /For a personal symptom assessment, separate "Current reports"/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /key information is missing and a useful assessment is not yet\s+possible/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /ask\s+one focused follow-up rather than guessing or listing conditions/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /Do not wait for every possible detail/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /A body-part-only complaint or a single answer about onset or mechanism is not\s+enough by itself/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /Relevant unknowns" \(important\s+details not\s+reported or clarified\)/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /Previously reported context/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /Preliminary\s+assessment/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /zero to two reasonable alternatives,\s+only when\s+relevant and tied to reported details/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /actual\s+reports and the latest explicit\s+corrections/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /Do not select osteoarthritis or another common condition merely\s+because it is common/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /rather than forcing a diagnosis or becoming vague about what is\s+known/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /useful\s+distinguishing finding/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /What\s+to\s+do\s+next[\s\S]*urgency/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /never\s+present a possibility as\s+confirmed or imply that\s+a finding was\s+examined/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /do not repeat the patient's full message, add boilerplate disclaimers, or give\s+lengthy explanations/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /Avoid Markdown headings unless brief labels clarify an\s+assessment/i,
  )
})

test('system instructions prioritize emergency warning signs and India guidance', () => {
  assert.match(ORTHOPEDIC_SYSTEM_INSTRUCTION, /emergency care now/i)
  assert.match(ORTHOPEDIC_SYSTEM_INSTRUCTION, /calling 112/i)
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /urgent same-day medical assessment/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /Emergency and urgent-care guidance takes priority over routine questions/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /in-person\s+examination may be needed/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /clinician might\s+consider imaging/i,
  )
})

test('system instructions keep unrelated topics out of scope and sources genuine', () => {
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /Do not answer the unrelated question/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /Do not prescribe medicines or dosages/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /Never invent a citation, source title, or URL/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /Do not add a Sources section\s+when no relevant reference was supplied/i,
  )
})

test('system instructions distinguish documented findings from interpretation', () => {
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /Separate explicitly stated findings from your cautious interpretation/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /say the report documents it/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /Do not interpret raw X-ray, MRI, or other scan images as a radiologist/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /not evidence about this patient's individual\s+condition/i,
  )
})

test('system instructions prioritize urgent-care guidance and avoid diagnosis certainty', () => {
  assert.match(ORTHOPEDIC_SYSTEM_INSTRUCTION, /visible\s+deformity/i)
  assert.match(ORTHOPEDIC_SYSTEM_INSTRUCTION, /inability to bear weight\s+after\s+an injury/i)
  assert.match(ORTHOPEDIC_SYSTEM_INSTRUCTION, /suspected fracture or dislocation/i)
  assert.match(ORTHOPEDIC_SYSTEM_INSTRUCTION, /sudden severe swelling/i)
  assert.match(ORTHOPEDIC_SYSTEM_INSTRUCTION, /cold,\s+pale,\s+or blue limb/i)
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /new or worsening limb weakness or numbness/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /suddenly hot, swollen, very painful joint/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /severe back pain with new bladder or bowel control problems/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /progressive leg weakness/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /severe pain after an injury/i,
  )
  assert.match(ORTHOPEDIC_SYSTEM_INSTRUCTION, /emergency care now/i)
  assert.match(ORTHOPEDIC_SYSTEM_INSTRUCTION, /urgent same-day medical assessment/i)
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /Emergency and urgent-care guidance takes priority over routine questions/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /urgent safety advice before routine questions or possible causes/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /Never recommend delaying urgent care to continue chatting/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /routine appointment with an orthopedic specialist/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /persistent, recurring, worsening, or limiting normal movement/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /in-person examination may be needed to assess movement,\s+stability, or the cause/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /clinician might consider imaging after examination/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /You are an AI assistant, not a\s+doctor/i,
  )
  assert.match(ORTHOPEDIC_SYSTEM_INSTRUCTION, /Do not prescribe medicines or dosages/i)
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /Never invent doctors, hospitals, ratings, or availability/i,
  )
})

test('Gemini receives the shared clinical-assessment and safety guidance', async () => {
  const { service, getRequest } = createService()

  await service('My knee is swollen and I cannot stand on it.')

  const systemInstruction = getRequest().config.systemInstruction
  assert.equal(systemInstruction, ORTHOPEDIC_SYSTEM_INSTRUCTION)
  assert.match(systemInstruction, /For a personal symptom assessment/i)
  assert.match(systemInstruction, /preliminary\s+assessment/i)
  assert.match(systemInstruction, /urgent same-day medical assessment/i)
  assert.match(systemInstruction, /routine appointment with an orthopedic specialist/i)
})

test('uses the current message if there is no usable conversation history', async () => {
  const { service, getRequest } = createService()

  await service('What is a meniscus?', [
    { role: 'system', message_content: 'not a supported role' },
  ])

  assert.equal(getRequest().contents, 'What is a meniscus?')
})

test('reports missing Gemini configuration without constructing a client', async () => {
  const service = createGeminiService({
    getApiKey: () => '',
    createClient() {
      assert.fail('Client should not be constructed without an API key.')
    },
  })

  await assert.rejects(
    service('What is a meniscus?'),
    (error) =>
      error instanceof GeminiServiceError &&
      error.code === 'GEMINI_API_KEY_MISSING',
  )
})
