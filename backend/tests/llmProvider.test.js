import assert from 'node:assert/strict'
import test from 'node:test'
import { AIProviderError } from '../src/services/ai/aiProviderError.js'
import {
  createLLMProvider,
  SUPPORTED_PROVIDER_NAMES,
} from '../src/services/ai/llmProvider.js'

test('selects Gemini and preserves its RAG capability', async () => {
  const provider = createLLMProvider({
    providerName: 'GEMINI',
    providers: {
      gemini: {
        async generateResponse() {
          return 'Gemini reply.'
        },
        getModelName: () => 'gemini-test',
        supportsRag: true,
      },
    },
  })

  assert.equal(provider.name, 'gemini')
  assert.equal(provider.supportsRag, true)
  assert.equal(provider.getModelName(), 'gemini-test')
  assert.equal(await provider.generateResponse('question'), 'Gemini reply.')
})

test('selects Ollama as a local-only provider with RAG support', async () => {
  let ollamaCalled = false
  const provider = createLLMProvider({
    providerName: 'ollama',
    providers: {
      ollama: {
        async generateResponse() {
          ollamaCalled = true
          return 'Local reply.'
        },
        getModelName: () => 'local-model',
        supportsRag: true,
      },
    },
  })

  assert.equal(provider.name, 'ollama')
  assert.equal(provider.supportsRag, true)
  assert.equal(provider.getModelName(), 'local-model')
  assert.equal(await provider.generateResponse('private question'), 'Local reply.')
  assert.equal(ollamaCalled, true)
})

test('exposes a provider stream when available and keeps it optional for injected providers', () => {
  const streamResponse = async function* () {
    yield 'A streamed reply.'
  }
  const providers = {
    gemini: {
      async generateResponse() {
        return 'Complete reply.'
      },
      streamResponse,
      getModelName: () => 'gemini-test',
      supportsRag: true,
    },
  }

  const provider = createLLMProvider({ providerName: 'gemini', providers })
  assert.equal(provider.streamResponse, streamResponse)

  const withoutStream = createLLMProvider({
    providerName: 'gemini',
    providers: {
      gemini: {
        async generateResponse() {
          return 'Complete reply.'
        },
        getModelName: () => 'gemini-test',
      },
    },
  })
  assert.equal(withoutStream.streamResponse, undefined)
})

test('selects Gemini and Ollama from LLM_PROVIDER', () => {
  const originalProvider = process.env.LLM_PROVIDER
  const providers = {
    gemini: {
      generateResponse: async () => 'Gemini reply.',
      getModelName: () => 'gemini-test',
      supportsRag: true,
    },
    ollama: {
      generateResponse: async () => 'Local reply.',
      getModelName: () => 'local-model',
      supportsRag: true,
    },
  }

  try {
    for (const [providerName, supportsRag] of [
      ['gemini', true],
      ['ollama', true],
    ]) {
      process.env.LLM_PROVIDER = providerName
      const provider = createLLMProvider({ providers })

      assert.equal(provider.name, providerName)
      assert.equal(provider.supportsRag, supportsRag)
    }
  } finally {
    if (originalProvider === undefined) {
      delete process.env.LLM_PROVIDER
    } else {
      process.env.LLM_PROVIDER = originalProvider
    }
  }
})

test('selects OpenAI from LLM_PROVIDER using the registered adapter', () => {
  const originalProvider = process.env.LLM_PROVIDER

  try {
    process.env.LLM_PROVIDER = 'openai'
    const provider = createLLMProvider()

    assert.equal(provider.name, 'openai')
    assert.equal(provider.supportsRag, true)
    assert.equal(provider.getModelName(), process.env.OPENAI_MODEL?.trim() || 'gpt-6.1-terra')
    assert.deepEqual(SUPPORTED_PROVIDER_NAMES, [
      'gemini',
      'ollama',
      'openai',
      'groq',
      'openrouter',
    ])
  } finally {
    if (originalProvider === undefined) {
      delete process.env.LLM_PROVIDER
    } else {
      process.env.LLM_PROVIDER = originalProvider
    }
  }
})

test('does not inject Ollama thread settings into other provider adapters', async () => {
  for (const providerName of ['gemini', 'openai', 'groq', 'openrouter']) {
    let receivedOptions
    const provider = createLLMProvider({
      providerName,
      modelName: 'test-model',
      providers: {
        [providerName]: {
          async generateResponse(
            _message,
            _history,
            _references,
            _attachments,
            options,
          ) {
            receivedOptions = options
            return 'Synthetic response.'
          },
          getModelName: () => 'default-model',
          supportsRag: true,
        },
      },
    })

    await provider.generateResponse('Synthetic prompt.', [], [], [], {})
    assert.equal('num_thread' in receivedOptions, false, providerName)
    assert.equal('numThread' in receivedOptions, false, providerName)
    assert.equal('think' in receivedOptions, false, providerName)
  }
})

test('selects Groq from LLM_PROVIDER using the registered RAG-capable adapter', () => {
  const originalProvider = process.env.LLM_PROVIDER

  try {
    process.env.LLM_PROVIDER = 'groq'
    const provider = createLLMProvider()

    assert.equal(provider.name, 'groq')
    assert.equal(provider.supportsRag, true)
    assert.equal(provider.getModelName(), 'openai/gpt-oss-20b')
    assert.equal(typeof provider.streamResponse, 'function')
    assert.equal(typeof provider.validateAttachments, 'function')
  } finally {
    if (originalProvider === undefined) {
      delete process.env.LLM_PROVIDER
    } else {
      process.env.LLM_PROVIDER = originalProvider
    }
  }
})

test('pins OpenRouter requests to the selected model with zero-price routing', async () => {
  let requestOptions
  const provider = createLLMProvider({
    providerName: 'openrouter',
    modelName: 'vendor/model:free',
    providers: {
      openrouter: {
        async generateResponse(_message, _history, _references, _attachments, options) {
          requestOptions = options
          return 'OpenRouter reply.'
        },
        getModelName: () => 'default:model:free',
        supportsRag: true,
      },
    },
  })

  assert.equal(await provider.generateResponse('question', [], [], [], {}), 'OpenRouter reply.')
  assert.equal(requestOptions.modelName, 'vendor/model:free')
  assert.deepEqual(requestOptions.providerRouting, {
    allow_fallbacks: false,
    max_price: { prompt: 0, completion: 0 },
  })
})

test('rejects image attachments for selected OpenRouter models without image capability', () => {
  const provider = createLLMProvider({
    providerName: 'openrouter',
    modelName: 'vendor/text-only:free',
    modelCapabilities: ['text'],
    providers: {
      openrouter: {
        async generateResponse() {
          return 'OpenRouter reply.'
        },
        getModelName: () => 'default:model:free',
      },
    },
  })

  assert.throws(
    () => provider.validateAttachments([{ kind: 'image' }]),
    (error) => error.code === 'OPENROUTER_VISION_UNAVAILABLE',
  )
})

test('rejects an unsupported provider configuration', () => {
  assert.throws(
    () =>
      createLLMProvider({
        providerName: 'unsupported-provider',
        providers: {},
      }),
    (error) =>
      error instanceof AIProviderError &&
      error.code === 'LLM_PROVIDER_UNSUPPORTED',
  )
})
