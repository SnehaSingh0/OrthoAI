import assert from 'node:assert/strict'
import test from 'node:test'
import {
  conversationReducer,
  createInitialConversationState,
  initialMessages,
  mapConversationMessages,
} from '../src/services/conversationState.js'

const firstConversationId = 'c0a80123-4567-489a-9abc-1234567890ab'
const secondConversationId = 'd0a80123-4567-489a-9abc-1234567890ab'

function storedMessage(messageId, content) {
  return {
    message_id: messageId,
    role: 'user',
    message_content: content,
    created_at: '2026-11-28T10:00:00.000Z',
    provider: null,
    model_name: null,
  }
}

test('maps stored messages to the existing chat message shape and keeps timestamps', () => {
  assert.deepEqual(
    mapConversationMessages([
      storedMessage('a0a80123-4567-489a-9abc-1234567890ab', 'My knee hurts'),
    ]),
    [
      {
        id: 'a0a80123-4567-489a-9abc-1234567890ab',
        role: 'user',
        content: 'My knee hurts',
        createdAt: '2026-11-28T10:00:00.000Z',
        sources: [],
      },
    ],
  )
})

test('keeps assistant source references when mapping conversation history', () => {
  const sources = [
    {
      title: 'Knee pain',
      url: 'https://www.nhs.uk/conditions/knee-pain/',
      publisher: 'NHS',
    },
  ]

  assert.deepEqual(
    mapConversationMessages([
      {
        ...storedMessage('b0a80123-4567-489a-9abc-1234567890ab', 'General guidance'),
        role: 'assistant',
        sources,
      },
    ]),
    [
      {
        id: 'b0a80123-4567-489a-9abc-1234567890ab',
        role: 'assistant',
        content: 'General guidance',
        createdAt: '2026-11-28T10:00:00.000Z',
        sources,
      },
    ],
  )
})

test('opens a conversation and switches to another conversation', () => {
  let state = createInitialConversationState()
  const firstMessages = mapConversationMessages([
    storedMessage('a0a80123-4567-489a-9abc-1234567890ab', 'First conversation'),
  ])
  const secondMessages = mapConversationMessages([
    storedMessage('b0a80123-4567-489a-9abc-1234567890ab', 'Second conversation'),
  ])

  state = conversationReducer(state, {
    type: 'conversation-opened',
    conversationId: firstConversationId,
    messages: firstMessages,
  })
  assert.equal(state.conversationId, firstConversationId)
  assert.deepEqual(state.messages, firstMessages)

  state = conversationReducer(state, {
    type: 'conversation-opened',
    conversationId: secondConversationId,
    messages: secondMessages,
  })
  assert.equal(state.conversationId, secondConversationId)
  assert.deepEqual(state.messages, secondMessages)
})

test('starts an empty new conversation while keeping the history list', () => {
  const conversations = [
    { conversation_id: firstConversationId, title: 'Earlier chat' },
  ]
  let state = createInitialConversationState()
  state = conversationReducer(state, {
    type: 'conversations-loaded',
    conversations,
  })
  state = conversationReducer(state, {
    type: 'conversation-opened',
    conversationId: firstConversationId,
    messages: [],
  })

  state = conversationReducer(state, { type: 'new-conversation' })

  assert.equal(state.conversationId, undefined)
  assert.deepEqual(state.messages, [])
  assert.deepEqual(initialMessages, [])
  assert.deepEqual(state.conversations, conversations)
})

test('activates and lists a newly created conversation', () => {
  const conversations = [
    { conversation_id: firstConversationId, title: null },
  ]
  let state = createInitialConversationState()

  state = conversationReducer(state, {
    type: 'conversation-created',
    conversationId: firstConversationId,
  })
  state = conversationReducer(state, {
    type: 'conversations-loaded',
    conversations,
  })

  assert.equal(state.conversationId, firstConversationId)
  assert.deepEqual(state.conversations, conversations)
})

test('updates one streamed assistant message and removes it if streaming fails', () => {
  let state = createInitialConversationState()
  const streamingMessage = {
    id: 'streamed-assistant-message',
    role: 'assistant',
    content: 'Knee pain can',
    sources: [],
  }

  state = conversationReducer(state, {
    type: 'assistant-message-streamed',
    message: streamingMessage,
  })

  test('removes an optimistic user message when the server rejects it before acceptance', () => {
    const pendingMessage = {
      id: 'pending-user-message',
      role: 'user',
      content: 'My knee hurts.',
    }
    let state = createInitialConversationState()
    state = conversationReducer(state, {
      type: 'user-message-added',
      message: pendingMessage,
    })

    state = conversationReducer(state, {
      type: 'user-message-removed',
      messageId: pendingMessage.id,
    })

    assert.deepEqual(state.messages, [])
  })
  state = conversationReducer(state, {
    type: 'assistant-message-streamed',
    message: {
      ...streamingMessage,
      content: 'Knee pain can have several causes.',
    },
  })

  assert.equal(state.messages.length, 1)
  assert.equal(state.messages[0].content, 'Knee pain can have several causes.')

  state = conversationReducer(state, {
    type: 'assistant-message-removed',
    messageId: streamingMessage.id,
  })
  assert.deepEqual(state.messages, [])
})

test('resets messages and history when switching between guest and user accounts', () => {
  let state = createInitialConversationState()
  state = conversationReducer(state, {
    type: 'conversations-loaded',
    conversations: [{ conversation_id: firstConversationId, title: 'Private chat' }],
  })
  state = conversationReducer(state, {
    type: 'conversation-opened',
    conversationId: firstConversationId,
    messages: mapConversationMessages([
      storedMessage('a0a80123-4567-489a-9abc-1234567890ab', 'Private message'),
    ]),
  })

  state = conversationReducer(state, { type: 'conversation-context-reset' })

  assert.equal(state.conversationId, undefined)
  assert.deepEqual(state.conversations, [])
  assert.deepEqual(state.messages, [])
})
