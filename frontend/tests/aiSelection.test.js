import assert from 'node:assert/strict'
import test from 'node:test'
import {
  getDefaultAISelection,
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
