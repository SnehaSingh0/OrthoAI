import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createOpenAIService,
  getConfiguredOpenAIModel,
  isOpenAIConfigured,
  OpenAIServiceError,
} from '../src/services/ai/openaiService.js'
import { ORTHOPEDIC_SYSTEM_INSTRUCTION } from '../src/services/ai/systemInstruction.js'

const history = [
  { role: 'user', message_content: 'My left knee has been sore since yesterday.' },
  { role: 'assistant', message_content: 'Did it start after an injury?' },
  { role: 'user', message_content: 'No injury, just after a long walk.' },
]

function createService({ responseText = '  Please describe the pain.  ' } = {}) {
  let request
  const service = createOpenAIService({
    getApiKey: () => 'test-openai-key',
    getModelName: () => 'test-openai-model',
    createClient(apiKey, timeout) {
      assert.equal(apiKey, 'test-openai-key')
      assert.equal(timeout, 120000)
      return {
        chat: {
          completions: {
            async create(input) {
              request = input
              return {
                choices: [{ message: { content: responseText } }],
              }
            },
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

test('sends shared clinical instructions and chronological conversation history', async () => {
  const { service, getRequest } = createService()
  const reply = await service('No injury, just after a long walk.', history)
  const messages = getRequest().messages

  assert.equal(reply, 'Please describe the pain.')
  assert.equal(getRequest().model, 'test-openai-model')
  assert.deepEqual(messages, [
    { role: 'system', content: ORTHOPEDIC_SYSTEM_INSTRUCTION },
    { role: 'user', content: history[0].message_content },
    { role: 'assistant', content: history[1].message_content },
    { role: 'user', content: history[2].message_content },
  ])
  assert.match(messages[0].content, /emergency care now/i)
  assert.match(messages[0].content, /2-4 short sentences/)
  assert.match(messages[0].content, /Never prescribe medication or a dosage/i)
})

test('streams OpenAI deltas with the configured model and abort signal', async () => {
  let request
  let requestOptions
  const controller = new AbortController()
  const service = createOpenAIService({
    getApiKey: () => 'test-openai-key',
    getModelName: () => 'test-openai-model',
    createClient() {
      return {
        chat: {
          completions: {
            async create(input, options) {
              request = input
              requestOptions = options
              return (async function* () {
                yield { choices: [{ delta: { content: 'Ask about ' } }] }
                yield { choices: [{ delta: { content: 'the swelling.' } }] }
              })()
            },
          },
        },
      }
    },
  })

  const chunks = []
  for await (const chunk of service.streamResponse(
    'My knee is swollen.',
    history,
    [],
    [],
    { signal: controller.signal },
  )) {
    chunks.push(chunk)
  }

  assert.deepEqual(chunks, ['Ask about ', 'the swelling.'])
  assert.equal(request.model, 'test-openai-model')
  assert.equal(request.stream, true)
  assert.equal(request.messages[0].content, ORTHOPEDIC_SYSTEM_INSTRUCTION)
  assert.equal(requestOptions.signal, controller.signal)
})

test('disables SDK retries for both OpenAI request paths', async () => {
  const retryLimits = []
  const service = createOpenAIService({
    getApiKey: () => 'test-openai-key',
    getModelName: () => 'test-openai-model',
    createClient(_apiKey, _timeout, maxRetries) {
      retryLimits.push(maxRetries)
      return {
        chat: {
          completions: {
            async create(request) {
              if (request.stream) {
                return (async function* () {
                  yield { choices: [{ delta: { content: 'Streamed.' } }] }
                })()
              }
              return { choices: [{ message: { content: 'Complete.' } }] }
            },
          },
        },
      }
    },
  })

  assert.equal(await service('What is a tendon?'), 'Complete.')
  const chunks = []
  for await (const chunk of service.streamResponse('What is a tendon?')) {
    chunks.push(chunk)
  }

  assert.deepEqual(chunks, ['Streamed.'])
  assert.deepEqual(retryLimits, [0, 0])
})

test('passes retrieved knowledge context to OpenAI chat', async () => {
  const { service, getRequest } = createService()
  await service('Could this explain my knee pain?', [], [
    {
      chunk_id: 'existing-chunk-id',
      document_title: 'Knee guide',
      chunk_content: 'A reference describes common causes of knee pain.',
    },
  ])

  const latest = getRequest().messages.at(-1)
  assert.equal(latest.role, 'user')
  assert.match(latest.content, /Knee guide/)
  assert.match(latest.content, /A reference describes common causes of knee pain\./)
  assert.match(latest.content, /Could this explain my knee pain\?/)
})

test('includes extracted patient document text and image data in the current request', async () => {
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

  const latest = getRequest().messages.at(-1)
  assert.equal(latest.role, 'user')
  assert.match(latest.content[0].text, /visit\.pdf/)
  assert.match(latest.content[0].text, /Findings: mild swelling\./)
  assert.match(latest.content[0].text, /knee\.jpg/)
  assert.deepEqual(latest.content[1], {
    type: 'image_url',
    image_url: {
      url: `data:image/jpeg;base64,${image.toString('base64')}`,
    },
  })
})

test('reports a missing API key without constructing an OpenAI client', async () => {
  const service = createOpenAIService({
    getApiKey: () => '  ',
    createClient() {
      assert.fail('Client should not be constructed without an API key.')
    },
  })

  await assert.rejects(
    service('What is a meniscus?'),
    (error) =>
      error instanceof OpenAIServiceError &&
      error.code === 'OPENAI_API_KEY_MISSING',
  )
})

test('wraps API errors without exposing provider response details', async () => {
  const service = createOpenAIService({
    getApiKey: () => 'test-openai-key',
    getModelName: () => 'test-openai-model',
    createClient() {
      return {
        chat: {
          completions: {
            async create() {
              throw new Error('private account response from provider')
            },
          },
        },
      }
    },
  })

  await assert.rejects(
    service('My knee hurts'),
    (error) =>
      error instanceof OpenAIServiceError &&
      error.code === 'OPENAI_REQUEST_FAILED' &&
      !error.message.includes('private account'),
  )
})

test('rejects empty or malformed OpenAI responses', async () => {
  const { service } = createService({ responseText: '  ' })

  await assert.rejects(
    service('My knee hurts'),
    (error) =>
      error instanceof OpenAIServiceError &&
      error.code === 'OPENAI_INVALID_RESPONSE',
  )
})

test('reports whether an OpenAI API key is configured without returning it', () => {
  const originalKey = process.env.OPENAI_API_KEY

  try {
    process.env.OPENAI_API_KEY = 'test-secret'
    assert.equal(isOpenAIConfigured(), true)
    process.env.OPENAI_API_KEY = '  '
    assert.equal(isOpenAIConfigured(), false)
  } finally {
    if (originalKey === undefined) {
      delete process.env.OPENAI_API_KEY
    } else {
      process.env.OPENAI_API_KEY = originalKey
    }
  }
})

test('uses the configured OpenAI model or the gpt-6.1-terra fallback', () => {
  const originalModel = process.env.OPENAI_MODEL

  try {
    delete process.env.OPENAI_MODEL
    assert.equal(getConfiguredOpenAIModel(), 'gpt-6.1-terra')
    process.env.OPENAI_MODEL = '  explicitly-configured-model  '
    assert.equal(getConfiguredOpenAIModel(), 'explicitly-configured-model')
  } finally {
    if (originalModel === undefined) {
      delete process.env.OPENAI_MODEL
    } else {
      process.env.OPENAI_MODEL = originalModel
    }
  }
})
