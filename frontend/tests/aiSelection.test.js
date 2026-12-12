import assert from 'node:assert/strict'
import test from 'node:test'
import {
  getAISelectionFromCombinedValue,
  getCombinedSelectionValue,
  getDefaultAISelection,
  getModelOptionLabel,
  getProviderDefaultSelectionValue,
  getProviderModelGroups,
  getSavedAISelection,
  saveAISelection,
} from '../src/services/aiSelection.js'

function createStorage(initialValue = null) {
  let value = initialValue
  return {
    getItem() {
      return value
    },
    setItem(_key, nextValue) {
      value = nextValue
    },
  }
}

test('persists valid Cloud and Local AI choices without storing credentials', () => {
  const storage = createStorage()

  assert.equal(saveAISelection({ mode: 'cloud', provider: 'openai' }, storage), true)
  assert.deepEqual(getSavedAISelection(storage), {
    mode: 'cloud',
    provider: 'openai',
  })

  saveAISelection({ mode: 'cloud', provider: 'groq' }, storage)
  assert.deepEqual(getSavedAISelection(storage), {
    mode: 'cloud',
    provider: 'groq',
  })

  saveAISelection(
    {
      mode: 'cloud',
      provider: 'openrouter',
      modelId: 'openrouter:vendor/model:free',
    },
    storage,
  )
  assert.deepEqual(getSavedAISelection(storage), {
    mode: 'cloud',
    provider: 'openrouter',
    modelId: 'openrouter:vendor/model:free',
  })

  saveAISelection({ mode: 'local', provider: 'ollama' }, storage)
  assert.deepEqual(getSavedAISelection(storage), {
    mode: 'local',
    provider: 'ollama',
  })
  assert.doesNotMatch(storage.getItem(), /key|token|secret|password/i)
})

test('ignores malformed saved choices and respects the backend default on first use', () => {
  const storage = createStorage('{"mode":"local","provider":"openai"}')

  assert.equal(getSavedAISelection(storage), null)
  assert.deepEqual(getDefaultAISelection('openai'), {
    mode: 'cloud',
    provider: 'openai',
  })
  assert.deepEqual(getDefaultAISelection('groq'), {
    mode: 'cloud',
    provider: 'groq',
  })
  assert.deepEqual(getDefaultAISelection('ollama'), {
    mode: 'local',
    provider: 'ollama',
  })
})

test('preserves registered provider IDs in saved selections', () => {
  const storage = createStorage()
  const futureModel = {
    id: 'anthropic:test-model',
  }

  assert.equal(
    saveAISelection(
      {
        mode: 'cloud',
        provider: 'anthropic',
        modelId: futureModel.id,
      },
      storage,
    ),
    true,
  )
  assert.deepEqual(getSavedAISelection(storage), {
    mode: 'cloud',
    provider: 'anthropic',
    modelId: futureModel.id,
  })
  assert.deepEqual(getDefaultAISelection('anthropic'), {
    mode: 'cloud',
    provider: 'anthropic',
  })
})

test('groups backend models by provider and derives the provider from the selected model', () => {
  const secondModel = {
    id: 'openrouter:vendor/second:free',
    name: 'Second OpenRouter model',
    provider: 'openrouter',
    modelId: 'vendor/second:free',
    hosting: 'hosted',
    enabled: true,
    available: true,
    pricing: { status: 'unverified' },
  }
  const groups = getProviderModelGroups(
    [
      {
        ...secondModel,
        id: 'gemini:first',
        name: 'First Gemini model',
        provider: 'gemini',
        modelId: 'gemini-first',
      },
      secondModel,
      {
        ...secondModel,
        id: 'openai:unavailable',
        provider: 'openai',
        available: false,
      },
    ],
    {
      gemini: {
        displayName: 'Gemini',
        hosting: 'hosted',
        enabled: true,
        available: true,
      },
      openai: {
        displayName: 'OpenAI',
        hosting: 'hosted',
        enabled: true,
        available: false,
        reason: 'not_configured',
      },
      openrouter: {
        displayName: 'OpenRouter',
        hosting: 'hosted',
        enabled: true,
        available: true,
      },
      ollama: {
        displayName: 'AWS Ollama',
        hosting: 'local',
        enabled: true,
        available: true,
      },
    },
    'cloud',
  )

  assert.deepEqual(
    groups.map(({ provider, displayName, available, models }) => ({
      provider,
      displayName,
      available,
      models: models.map((model) => model.id),
    })),
    [
      {
        provider: 'gemini',
        displayName: 'Gemini',
        available: true,
        models: ['gemini:first'],
      },
      {
        provider: 'openai',
        displayName: 'OpenAI',
        available: false,
        models: ['openai:unavailable'],
      },
      {
        provider: 'openrouter',
        displayName: 'OpenRouter',
        available: true,
        models: ['openrouter:vendor/second:free'],
      },
    ],
  )
  assert.deepEqual(
    getAISelectionFromCombinedValue(
      secondModel.id,
      groups,
      'cloud',
    ),
    {
      mode: 'cloud',
      provider: 'openrouter',
      modelId: secondModel.id,
    },
  )
  assert.equal(getModelOptionLabel(secondModel), 'Second OpenRouter model · pricing unverified')
})

test('combined selector can choose a provider default without sending a model ID', () => {
  const groups = getProviderModelGroups(
    [],
    {
      gemini: {
        displayName: 'Gemini',
        hosting: 'hosted',
        enabled: true,
        available: true,
      },
    },
    'cloud',
  )
  const defaultValue = getProviderDefaultSelectionValue('gemini')

  assert.equal(
    getCombinedSelectionValue(
      { mode: 'cloud', provider: 'gemini' },
      groups,
    ),
    defaultValue,
  )
  assert.deepEqual(
    getAISelectionFromCombinedValue(defaultValue, groups, 'cloud'),
    { mode: 'cloud', provider: 'gemini' },
  )
  assert.equal(
    getAISelectionFromCombinedValue(
      defaultValue,
      [{ ...groups[0], available: false }],
      'cloud',
    ),
    null,
  )
})
