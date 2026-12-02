import assert from 'node:assert/strict'
import test from 'node:test'
import { getPrivacyDisclosure } from '../src/services/privacyDisclosure.js'

test('describes local Ollama scope and retrieval without promising all data is local', () => {
  const disclosure = getPrivacyDisclosure('local', 'ollama')

  assert.match(disclosure, /Ollama on the OrthoAI backend host/)
  assert.match(disclosure, /RAG_EMBEDDING_PROVIDER/)
  assert.match(disclosure, /there is no automatic fallback/)
  assert.match(disclosure, /selected embedding provider may be a cloud service/)
  assert.match(disclosure, /Privacy and database location depend on deployment/)
  assert.doesNotMatch(disclosure, /all data remains local/i)
})

test('explains provider-dependent handling in cloud mode', () => {
  const disclosure = getPrivacyDisclosure('cloud', 'openai')

  assert.match(disclosure, /OpenAI/)
  assert.match(disclosure, /query embeddings/)
  assert.match(disclosure, /RAG_EMBEDDING_PROVIDER/)
  assert.match(disclosure, /Privacy depends on both providers/)
})

test('discloses that Groq chat and RAG embeddings use separate providers', () => {
  const disclosure = getPrivacyDisclosure('cloud', 'groq')

  assert.match(disclosure, /Groq processes messages/)
  assert.match(disclosure, /RAG_EMBEDDING_PROVIDER/)
  assert.match(disclosure, /separate from Groq/)
  assert.match(disclosure, /no automatic fallback/)
})
