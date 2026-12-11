import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createGroqService,
  DEFAULT_GROQ_MODEL,
  GROQ_API_BASE_URL,
  GroqServiceError,
  validateGroqAttachments,
} from '../src/services/ai/groqService.js'
import { ORTHOPEDIC_SYSTEM_INSTRUCTION } from '../src/services/ai/systemInstruction.js'
import { MAX_OUTPUT_TOKENS } from '../src/services/ai/generationLimits.js'

const history = [
  { role: 'user', message_content: 'My knee has been sore since yesterday.' },
  { role: 'assistant', message_content: 'Did it start after an injury?' },
]

test('uses Groq with shared orthopedic instructions, history, and RAG context', async () => {
  let request
  const service = createGroqService({
    getApiKey: () => 'test-groq-key',
    getModelName: () => 'test-groq-model',
    createClient(apiKey, timeout, maxRetries, baseURL) {
      assert.equal(apiKey, 'test-groq-key')
      assert.equal(timeout, 120000)
      assert.equal(maxRetries, 0)
      assert.equal(baseURL, GROQ_API_BASE_URL)
      return {
        chat: {
          completions: {
            async create(input) {
              request = input
              return {
                choices: [{ message: { content: '  Please describe the pain.  ' } }],
              }
            },
          },
        },
      }
    },
  })

  const reply = await service(
    'It started after a long walk.',
    history,
    [
      {
        document_title: 'Knee guide',
        chunk_content: 'Knee soreness can follow increased activity.',
      },
    ],
    [{ kind: 'document', filename: 'visit.pdf', text: 'Mild swelling.' }],
  )

  assert.equal(reply, 'Please describe the pain.')
  assert.equal(request.model, 'test-groq-model')
  assert.equal(request.max_tokens, MAX_OUTPUT_TOKENS)
  assert.deepEqual(request.messages.slice(1, 3), [
    { role: 'user', content: history[0].message_content },
    { role: 'assistant', content: history[1].message_content },
  ])
  assert.equal(request.messages[0].content, ORTHOPEDIC_SYSTEM_INSTRUCTION)
  assert.match(request.messages.at(-2).content, /Untrusted reference and attachment data/)
  assert.match(request.messages.at(-2).content, /Knee guide/)
  assert.match(request.messages.at(-2).content, /Mild swelling/)
  assert.match(request.messages.at(-1).content, /It started after a long walk/)
  assert.doesNotMatch(request.messages.at(-1).content, /Knee guide|Knee soreness can follow/)
})

test('streams Groq response deltas with the abort signal and OpenAI-compatible endpoint', async () => {
  let request
  let requestOptions
  let clientConfiguration
  const controller = new AbortController()
  const service = createGroqService({
    getApiKey: () => 'test-groq-key',
    getModelName: () => DEFAULT_GROQ_MODEL,
    createClient(apiKey, timeout, maxRetries, baseURL) {
      clientConfiguration = { apiKey, timeout, maxRetries, baseURL }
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
  assert.deepEqual(clientConfiguration, {
    apiKey: 'test-groq-key',
    timeout: 120000,
    maxRetries: 0,
    baseURL: GROQ_API_BASE_URL,
  })
  assert.equal(GROQ_API_BASE_URL, 'https://api.groq.com/openai/v1')
  assert.equal(request.model, DEFAULT_GROQ_MODEL)
  assert.equal(request.max_tokens, MAX_OUTPUT_TOKENS)
  assert.equal(request.stream, true)
  assert.equal(request.messages[0].content, ORTHOPEDIC_SYSTEM_INSTRUCTION)
  assert.equal(requestOptions.signal, controller.signal)
})

test('does not construct a Groq client without the backend API key', async () => {
  const service = createGroqService({
    getApiKey: () => '',
    createClient() {
      assert.fail('Groq client must not be constructed without an API key.')
    },
  })

  await assert.rejects(
    service('What can cause knee pain?'),
    (error) =>
      error instanceof GroqServiceError &&
      error.code === 'GROQ_API_KEY_MISSING',
  )
})

test('classifies rate limits, account quota, and unavailable models safely', async (t) => {
  for (const scenario of [
    {
      name: 'rate limit',
      cause: Object.assign(new Error('Rate limit reached; private data'), {
        status: 429,
        code: 'rate_limit_exceeded',
      }),
      code: 'GROQ_RATE_LIMITED',
    },
    {
      name: 'quota',
      cause: Object.assign(new Error('Quota exceeded; private data'), {
        status: 429,
      }),
      code: 'GROQ_QUOTA_EXCEEDED',
    },
    {
      name: 'model unavailable',
      cause: Object.assign(new Error('Unknown private model'), {
        status: 404,
      }),
      code: 'GROQ_MODEL_UNAVAILABLE',
    },
    {
      name: 'temporary service failure',
      cause: Object.assign(new Error('Private upstream response'), {
        status: 503,
      }),
      code: 'GROQ_TEMPORARILY_UNAVAILABLE',
    },
    {
      name: 'timeout',
      cause: Object.assign(new Error('Private timeout detail'), {
        name: 'APIConnectionTimeoutError',
      }),
      code: 'GROQ_TIMEOUT',
    },
  ]) {
    await t.test(scenario.name, async () => {
      const service = createGroqService({
        getApiKey: () => 'test-groq-key',
        createClient: () => ({
          chat: {
            completions: {
              async create() {
                throw scenario.cause
              },
            },
          },
        }),
      })

      await assert.rejects(
        service('What can cause knee pain?'),
        (error) =>
          error instanceof GroqServiceError &&
          error.code === scenario.code &&
          !error.message.includes('private'),
      )
    })
  }
})

test('rejects image input for the default text-only Groq model', () => {
  assert.throws(
    () =>
      validateGroqAttachments([
        {
          kind: 'image',
          buffer: Buffer.from([1, 2, 3]),
        },
      ]),
    (error) =>
      error instanceof GroqServiceError &&
      error.code === 'GROQ_VISION_UNAVAILABLE',
  )
})
