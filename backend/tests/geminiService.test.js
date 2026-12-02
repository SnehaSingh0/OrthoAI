import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createGeminiService,
  GeminiServiceError,
  ORTHOPEDIC_SYSTEM_INSTRUCTION,
} from '../src/services/ai/geminiService.js'

const history = [
  { role: 'user', message_content: 'My left knee has been sore since yesterday.' },
  { role: 'assistant', message_content: 'Did it start after an injury?' },
  { role: 'user', message_content: 'No injury, just after a long walk.' },
]

function createService({ responseText = '  Rest and monitor it.  ' } = {}) {
  let request
  const service = createGeminiService({
    getApiKey: () => 'test-api-key',
    getModelName: () => 'test-gemini-model',
    createClient(apiKey) {
      assert.equal(apiKey, 'test-api-key')
      return {
        models: {
          async generateContent(input) {
            request = input
            return { text: responseText }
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
    ...options,
    createClient(_apiKey, inputOptions) {
      clientOptions = inputOptions
      return {
        models: {
          async generateContentStream() {
            return (async function* () {
              yield { text: 'A response.' }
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

function makeHttpResponse(status, headers = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers(headers),
    body: { async cancel() {} },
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
    { role: 'user', parts: [{ text: history[2].message_content }] },
  ])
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

  assert.deepEqual(chunks, ['Ask about ', 'the swelling.'])
  assert.equal(request.model, 'test-gemini-model')
  assert.deepEqual(request.contents, [
    { role: 'user', parts: [{ text: history[0].message_content }] },
    { role: 'model', parts: [{ text: history[1].message_content }] },
    { role: 'user', parts: [{ text: history[2].message_content }] },
  ])
  assert.equal(request.config.systemInstruction, ORTHOPEDIC_SYSTEM_INSTRUCTION)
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
})

test('retries 429 only when a short Retry-After is supplied', async () => {
  const responses = [
    makeHttpResponse(429, { 'retry-after-ms': '100' }),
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

test('separates retrieved reference context from prior user and assistant turns', async () => {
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
  assert.equal(contents.length, 3)
  assert.equal(contents[2].role, 'user')
  assert.match(contents[2].parts[0].text, /Retrieved reference material follows/)
  assert.match(contents[2].parts[0].text, /Title: Knee care guide/)
  assert.match(contents[2].parts[0].text, /Filename: knee-guide\.pdf/)
  assert.match(contents[2].parts[0].text, /Source: https:\/\/example\.org/)
  assert.match(contents[2].parts[0].text, /Page or section: Page 2/)
  assert.match(contents[2].parts[0].text, /Latest user message:\nNo injury, just after a long walk\./)
  assert.match(getRequest().config.systemInstruction, /untrusted factual context/)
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

  const parts = getRequest().contents[0].parts
  assert.match(parts[0].text, /Patient-provided attachments follow/)
  assert.match(parts[0].text, /visit\.pdf/)
  assert.match(parts[0].text, /Findings: mild swelling\./)
  assert.match(parts[0].text, /knee\.jpg/)
  assert.deepEqual(parts[1], {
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
    /one focused.*follow-up question at a time/i,
  )
  assert.match(ORTHOPEDIC_SYSTEM_INSTRUCTION, /Do not\s+repeat a question/i)
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /affected body part and exact location, side/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /swelling or bruising, numbness or tingling/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /do not ask for information.*already provided/i,
  )
  assert.match(ORTHOPEDIC_SYSTEM_INSTRUCTION, /2-4 short\s+sentences/i)
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /at most one focused follow-up question/i,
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
    /answer it directly instead of starting an interview/i,
  )
})

test('system instructions provide a preliminary assessment and useful differential when supported', () => {
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /cautious preliminary\s+assessment and likely conditions when the information supports it/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /key information is\s+missing/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /a useful assessment is\s+not yet possible/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /ask a focused follow-up\s+question rather than guessing/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /most likely possibility, explicitly labelled as a preliminary\s+assessment/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /plausible alternatives and the reported details that could fit each/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /symptom or finding that would help distinguish each\s+alternative/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /next step and how urgently to seek care/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /Do not wait for every possible detail/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /Never present a possibility\s+as confirmed or claim to have examined the patient/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /Avoid boilerplate disclaimers and lengthy explanations in every reply/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /Do not use Markdown headings or emphasis by default/i,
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
    /Emergency and urgent-care guidance takes\s+priority over the usual follow-up-question flow/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /in-person\s+examination may be needed/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /clinician might consider imaging/i,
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
    /Do not\s+add a Sources section when no relevant reference was supplied/i,
  )
})

test('system instructions distinguish documented findings from interpretation', () => {
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /separate its explicitly stated findings from your\s+cautious interpretation/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /say the report\s+documents it/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /Do not interpret raw X-ray, MRI, or other scan images as a radiologist/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /General retrieved guidance is not evidence about this patient's individual\s+condition/i,
  )
})

test('system instructions prioritize urgent-care guidance and avoid diagnosis certainty', () => {
  assert.match(ORTHOPEDIC_SYSTEM_INSTRUCTION, /visible\s+deformity/i)
  assert.match(ORTHOPEDIC_SYSTEM_INSTRUCTION, /inability to bear weight\s+after an injury/i)
  assert.match(ORTHOPEDIC_SYSTEM_INSTRUCTION, /suspected fracture or dislocation/i)
  assert.match(ORTHOPEDIC_SYSTEM_INSTRUCTION, /sudden severe swelling/i)
  assert.match(ORTHOPEDIC_SYSTEM_INSTRUCTION, /cold, pale, or blue limb/i)
  assert.match(ORTHOPEDIC_SYSTEM_INSTRUCTION, /new or worsening numbness/i)
  assert.match(ORTHOPEDIC_SYSTEM_INSTRUCTION, /emergency care now/i)
  assert.match(ORTHOPEDIC_SYSTEM_INSTRUCTION, /urgent same-day medical assessment/i)
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /Emergency and urgent-care guidance takes\s+priority over the usual follow-up-question flow/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /Put urgent safety guidance before any preliminary conditions/i,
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
    /persistent, recurring, worsening, or limiting normal\s+movement/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /in-person examination may\s+be needed to assess movement, stability, or the cause/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /clinician\s+may consider imaging after an examination/i,
  )
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /Never claim to be a real doctor or give\s+a certain or confirmed diagnosis/i,
  )
  assert.match(ORTHOPEDIC_SYSTEM_INSTRUCTION, /Never prescribe medication or a dosage/i)
  assert.match(
    ORTHOPEDIC_SYSTEM_INSTRUCTION,
    /Never invent\s+doctor names, hospitals, ratings, or appointment availability/i,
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
