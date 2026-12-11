import assert from 'node:assert/strict'
import test from 'node:test'
import { createPostChatMessage } from '../src/controllers/chatController.js'

const guestSessionId = 'c0a80123-4567-489a-9abc-1234567890ab'
const conversationId = 'd0a80123-4567-489a-9abc-1234567890ab'

function createResponse() {
  return {
    statusCode: undefined,
    body: undefined,
    status(statusCode) {
      this.statusCode = statusCode
      return this
    },
    json(body) {
      this.body = body
      return this
    },
  }
}

test('redirects a new headache-only complaint without reusing earlier knee symptoms', async () => {
  let retrievalCalls = 0
  let generationCalls = 0
  const history = [
    { role: 'user', message_content: 'I have knee pain after a long walk.' },
    { role: 'assistant', message_content: 'Does the knee feel swollen?' },
    { role: 'user', message_content: 'I have a headache.' },
  ]
  const handler = createPostChatMessage({
    provider: {
      name: 'gemini',
      supportsRag: true,
      getModelName: () => 'test-gemini-model',
      async generateResponse() {
        generationCalls += 1
        return 'Unexpected generated response.'
      },
    },
    repository: {
      async prepareGuestMessage() {
        return conversationId
      },
      async getGuestConversationMessages() {
        return history
      },
      async saveAssistantMessage() {},
    },
    async retrieveRelevantChunks() {
      retrievalCalls += 1
      return []
    },
  })
  const response = createResponse()

  await handler(
    {
      body: { message: 'I have a headache.', guestSessionId, conversationId },
    },
    response,
  )

  assert.equal(response.statusCode, 200)
  assert.match(response.body.reply, /orthopedic and muscle or joint concerns/i)
  assert.equal(retrievalCalls, 0)
  assert.equal(generationCalls, 0)
})
