import assert from 'node:assert/strict'
import test from 'node:test'
import { createConversationController } from '../src/controllers/conversationController.js'

const guestSessionId = 'c0a80123-4567-489a-9abc-1234567890ab'
const conversationId = 'd0a80123-4567-489a-9abc-1234567890ab'
const userId = 'e0a80123-4567-489a-9abc-1234567890ab'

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

test('returns the supplied guest session conversations', async () => {
  const conversations = [
    {
      conversation_id: conversationId,
      title: 'Knee soreness',
      created_at: '2026-11-28T10:00:00.000Z',
    },
  ]
  let receivedGuestSessionId
  const controller = createConversationController({
    repository: {
      async listGuestConversations(id) {
        receivedGuestSessionId = id
        return conversations
      },
    },
  })
  const response = createResponse()

  await controller.getGuestConversations(
    { query: { guestSessionId } },
    response,
  )

  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.body, { conversations })
  assert.equal(receivedGuestSessionId, guestSessionId)
})

test('lists only the authenticated user conversations', async () => {
  const conversations = [{ conversation_id: conversationId }]
  let receivedUserId
  const controller = createConversationController({
    repository: {
      async listUserConversations(id) {
        receivedUserId = id
        return conversations
      },
    },
  })
  const response = createResponse()

  await controller.getGuestConversations(
    {
      authenticatedUser: { user_id: userId },
      query: { guestSessionId: 'another-guest-session' },
    },
    response,
  )

  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.body, { conversations })
  assert.equal(receivedUserId, userId)
})

test('returns chronologically ordered messages for a guest-owned conversation', async () => {
  const messages = [
    {
      message_id: 'a0a80123-4567-489a-9abc-1234567890ab',
      role: 'user',
      message_content: 'My knee hurts',
      created_at: '2026-11-28T10:00:00.000Z',
      provider: null,
      model_name: null,
    },
    {
      message_id: 'b0a80123-4567-489a-9abc-1234567890ab',
      role: 'assistant',
      message_content: 'General guidance.',
      created_at: '2026-11-28T10:00:01.000Z',
      provider: 'gemini',
      model_name: 'gemini-3.6-flash',
      sources: [
        {
          title: 'Knee pain',
          url: 'https://www.nhs.uk/conditions/knee-pain/',
          publisher: 'NHS',
        },
      ],
    },
  ]
  let receivedParameters
  const controller = createConversationController({
    repository: {
      async getGuestConversationMessages(parameters) {
        receivedParameters = parameters
        return messages
      },
    },
  })
  const response = createResponse()

  await controller.getConversationMessages(
    {
      params: { conversationId },
      query: { guestSessionId },
    },
    response,
  )

  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.body, { messages })
  assert.deepEqual(receivedParameters, { conversationId, guestSessionId })
})

test('returns messages only for an authenticated user-owned conversation', async () => {
  const messages = [{ message_id: 'a0a80123-4567-489a-9abc-1234567890ab' }]
  let receivedParameters
  const controller = createConversationController({
    repository: {
      async getUserConversationMessages(parameters) {
        receivedParameters = parameters
        return messages
      },
    },
  })
  const response = createResponse()

  await controller.getConversationMessages(
    {
      authenticatedUser: { user_id: userId },
      params: { conversationId },
      query: { guestSessionId: 'not-used-for-authenticated-history' },
    },
    response,
  )

  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.body, { messages })
  assert.deepEqual(receivedParameters, { conversationId, userId })
})

test('returns 404 when an authenticated user does not own the conversation', async () => {
  const controller = createConversationController({
    repository: {
      async getUserConversationMessages() {
        return null
      },
    },
  })
  const response = createResponse()

  await controller.getConversationMessages(
    {
      authenticatedUser: { user_id: userId },
      params: { conversationId },
    },
    response,
  )

  assert.equal(response.statusCode, 404)
  assert.deepEqual(response.body, { error: 'Conversation not found.' })
})

test('transfers guest conversations to the authenticated user', async () => {
  let receivedTransfer
  const controller = createConversationController({
    repository: {
      async claimGuestConversations(input) {
        receivedTransfer = input
        return 3
      },
    },
  })
  const response = createResponse()

  await controller.claimGuestConversations(
    {
      authenticatedUser: { user_id: userId },
      body: { guestSessionId },
    },
    response,
  )

  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.body, { transferredCount: 3 })
  assert.deepEqual(receivedTransfer, { guestSessionId, userId })
})

test('rejects invalid guest IDs and unauthenticated conversation claims', async (t) => {
  await t.test('invalid guest ID', async () => {
    let repositoryCalled = false
    const controller = createConversationController({
      repository: {
        async claimGuestConversations() {
          repositoryCalled = true
        },
      },
    })
    const response = createResponse()

    await controller.claimGuestConversations(
      { authenticatedUser: { user_id: userId }, body: { guestSessionId: 'bad' } },
      response,
    )

    assert.equal(response.statusCode, 400)
    assert.equal(repositoryCalled, false)
  })

  await t.test('unauthenticated', async () => {
    let repositoryCalled = false
    const controller = createConversationController({
      repository: {
        async claimGuestConversations() {
          repositoryCalled = true
        },
      },
    })
    const response = createResponse()

    await controller.claimGuestConversations(
      { body: { guestSessionId } },
      response,
    )

    assert.equal(response.statusCode, 401)
    assert.equal(repositoryCalled, false)
  })
})

test('rejects invalid UUIDs before repository access', async (t) => {
  const invalidRequests = [
    {
      name: 'missing guest session for conversation list',
      handler: 'getGuestConversations',
      request: { query: {} },
    },
    {
      name: 'malformed guest session for conversation list',
      handler: 'getGuestConversations',
      request: { query: { guestSessionId: 'invalid' } },
    },
    {
      name: 'malformed conversation ID',
      handler: 'getConversationMessages',
      request: {
        params: { conversationId: 'invalid' },
        query: { guestSessionId },
      },
    },
    {
      name: 'missing guest session for messages',
      handler: 'getConversationMessages',
      request: { params: { conversationId }, query: {} },
    },
  ]

  for (const invalidRequest of invalidRequests) {
    await t.test(invalidRequest.name, async () => {
      let repositoryCalled = false
      const controller = createConversationController({
        repository: {
          async listGuestConversations() {
            repositoryCalled = true
          },
          async getGuestConversationMessages() {
            repositoryCalled = true
          },
        },
      })
      const response = createResponse()

      await controller[invalidRequest.handler](invalidRequest.request, response)

      assert.equal(response.statusCode, 400)
      assert.equal(repositoryCalled, false)
    })
  }
})

test('returns 404 for a conversation not owned by the supplied guest', async () => {
  let receivedParameters
  const controller = createConversationController({
    repository: {
      async getGuestConversationMessages(parameters) {
        receivedParameters = parameters
        return null
      },
    },
  })
  const response = createResponse()

  await controller.getConversationMessages(
    {
      params: { conversationId },
      query: { guestSessionId },
    },
    response,
  )

  assert.deepEqual(receivedParameters, { conversationId, guestSessionId })
  assert.equal(response.statusCode, 404)
  assert.deepEqual(response.body, { error: 'Conversation not found.' })
})
