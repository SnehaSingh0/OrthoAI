import assert from 'node:assert/strict'
import test from 'node:test'
import { createConversationRepository } from '../src/repositories/conversationRepository.js'

const guestSessionId = 'c0a80123-4567-489a-9abc-1234567890ab'
const conversationId = 'd0a80123-4567-489a-9abc-1234567890ab'
const userId = 'e0a80123-4567-489a-9abc-1234567890ab'

function createDatabase(clientQuery, poolQuery = async () => ({ rows: [] })) {
  const clientCalls = []
  const poolCalls = []
  let released = false

  const client = {
    async query(sql, values) {
      clientCalls.push({ sql, values })
      return clientQuery(sql, values)
    },
    release() {
      released = true
    },
  }

  return {
    clientCalls,
    poolCalls,
    wasReleased: () => released,
    database: {
      async connect() {
        return client
      },
      async query(sql, values) {
        poolCalls.push({ sql, values })
        return poolQuery(sql, values)
      },
    },
  }
}

test('creates a guest conversation and user message in one short transaction', async () => {
  const fake = createDatabase((sql) => {
    if (sql.includes('INSERT INTO conversations')) {
      return { rows: [{ conversation_id: conversationId }] }
    }

    return { rows: [] }
  })
  const repository = createConversationRepository(fake.database)

  const createdConversationId = await repository.prepareGuestMessage({
    guestSessionId,
    message: 'My knee hurts',
  })

  assert.equal(createdConversationId, conversationId)
  assert.deepEqual(
    fake.clientCalls.map(({ sql }) => sql.trim().split(/\s+/)[0].toUpperCase()),
    ['BEGIN', 'INSERT', 'INSERT', 'COMMIT'],
  )
  assert.deepEqual(fake.clientCalls[1].values, [guestSessionId, 'My knee hurts'])
  assert.deepEqual(fake.clientCalls[2].values, [conversationId, 'My knee hurts'])
  assert.match(
    fake.clientCalls[1].sql,
    /INSERT INTO conversations \(guest_session_id, title\)/,
  )
  assert.match(fake.clientCalls[2].sql, /VALUES \(\$1, 'user', \$2\)/)
  assert.equal(fake.wasReleased(), true)
})

test('creates an authenticated conversation and user message transactionally', async () => {
  const fake = createDatabase((sql) => {
    if (sql.includes('INSERT INTO conversations')) {
      return { rows: [{ conversation_id: conversationId }] }
    }

    return { rows: [] }
  })
  const repository = createConversationRepository(fake.database)

  const createdConversationId = await repository.prepareUserMessage({
    userId,
    message: 'My knee hurts',
  })

  assert.equal(createdConversationId, conversationId)
  assert.deepEqual(
    fake.clientCalls.map(({ sql }) => sql.trim().split(/\s+/)[0].toUpperCase()),
    ['BEGIN', 'INSERT', 'INSERT', 'COMMIT'],
  )
  assert.match(
    fake.clientCalls[1].sql,
    /INSERT INTO conversations \(user_id, title\)/,
  )
  assert.deepEqual(fake.clientCalls[1].values, [userId, 'My knee hurts'])
  assert.deepEqual(fake.clientCalls[2].values, [conversationId, 'My knee hurts'])
  assert.equal(fake.wasReleased(), true)
})

test('limits new conversation titles while keeping the full message intact', async () => {
  const message = 'My knee hurts after a long walk and I would like some guidance.'
  const fake = createDatabase((sql) => {
    if (sql.includes('INSERT INTO conversations')) {
      return { rows: [{ conversation_id: conversationId }] }
    }
    return { rows: [] }
  })
  const repository = createConversationRepository(fake.database)

  await repository.prepareGuestMessage({ guestSessionId, message })

  assert.equal(
    fake.clientCalls[1].values[1],
    `${message.slice(0, 57)}...`,
  )
  assert.deepEqual(fake.clientCalls[2].values, [conversationId, message])
})

test('requires both IDs when finding an existing guest conversation', async () => {
  const fake = createDatabase(() => ({ rows: [] }))
  const repository = createConversationRepository(fake.database)

  const result = await repository.prepareGuestMessage({
    conversationId,
    guestSessionId,
    message: 'My knee hurts',
  })

  assert.equal(result, null)
  assert.match(
    fake.clientCalls[1].sql,
    /WHERE conversation_id = \$1 AND guest_session_id = \$2/,
  )
  assert.match(fake.clientCalls[1].sql, /FOR UPDATE/)
  assert.deepEqual(fake.clientCalls[1].values, [conversationId, guestSessionId])
  assert.equal(
    fake.clientCalls.some(({ sql }) => sql.includes('INSERT INTO messages')),
    false,
  )
  assert.equal(fake.clientCalls.at(-1).sql.trim(), 'COMMIT')
  assert.equal(fake.wasReleased(), true)
})

test('an authenticated user can continue only their own conversation', async () => {
  const fake = createDatabase(() => ({ rows: [] }))
  const repository = createConversationRepository(fake.database)

  const result = await repository.prepareUserMessage({
    conversationId,
    userId,
    message: 'My knee hurts',
  })

  assert.equal(result, null)
  assert.match(
    fake.clientCalls[1].sql,
    /WHERE conversation_id = \$1 AND user_id = \$2/,
  )
  assert.deepEqual(fake.clientCalls[1].values, [conversationId, userId])
  assert.equal(
    fake.clientCalls.some(({ sql }) => sql.includes('INSERT INTO messages')),
    false,
  )
  assert.equal(fake.clientCalls.at(-1).sql.trim(), 'COMMIT')
  assert.equal(fake.wasReleased(), true)
})

test('stores assistant metadata through parameterized SQL', async () => {
  const assistantMessageId = 'a0a80123-4567-489a-9abc-1234567890ab'
  const fake = createDatabase((sql) =>
    sql.includes('INSERT INTO messages')
      ? { rows: [{ message_id: assistantMessageId }] }
      : { rows: [] },
  )
  const repository = createConversationRepository(fake.database)

  await repository.saveAssistantMessage({
    conversationId,
    message: 'Try resting the joint.',
    provider: 'gemini',
    modelName: 'configured-gemini-model',
  })

  assert.deepEqual(
    fake.clientCalls.map(({ sql }) => sql.trim().split(/\s+/)[0].toUpperCase()),
    ['BEGIN', 'INSERT', 'COMMIT'],
  )
  assert.match(
    fake.clientCalls[1].sql,
    /VALUES \(\$1, 'assistant', \$2, \$3, \$4\)\s+RETURNING message_id/,
  )
  assert.deepEqual(fake.clientCalls[1].values, [
    conversationId,
    'Try resting the joint.',
    'gemini',
    'configured-gemini-model',
  ])
  assert.equal(fake.wasReleased(), true)
})

test('associates retrieved chunks with their assistant message transactionally', async () => {
  const assistantMessageId = 'a0a80123-4567-489a-9abc-1234567890ab'
  const firstChunkId = 'b0a80123-4567-489a-9abc-1234567890ab'
  const secondChunkId = 'f0a80123-4567-489a-9abc-1234567890ab'
  const fake = createDatabase((sql) =>
    sql.includes('INSERT INTO messages')
      ? { rows: [{ message_id: assistantMessageId }] }
      : { rows: [] },
  )
  const repository = createConversationRepository(fake.database)

  await repository.saveAssistantMessage({
    conversationId,
    message: 'General guidance.',
    provider: 'gemini',
    modelName: 'configured-gemini-model',
    sources: [
      { chunk_id: firstChunkId },
      { chunk_id: secondChunkId },
      { chunk_id: firstChunkId },
    ],
  })

  assert.deepEqual(
    fake.clientCalls.map(({ sql }) => sql.trim().split(/\s+/)[0].toUpperCase()),
    ['BEGIN', 'INSERT', 'INSERT', 'INSERT', 'COMMIT'],
  )
  assert.deepEqual(fake.clientCalls[2].values, [
    assistantMessageId,
    firstChunkId,
    1,
  ])
  assert.deepEqual(fake.clientCalls[3].values, [
    assistantMessageId,
    secondChunkId,
    2,
  ])
  assert.equal(fake.wasReleased(), true)
})

test('rolls back assistant message when a source association fails', async () => {
  const assistantMessageId = 'a0a80123-4567-489a-9abc-1234567890ab'
  const fake = createDatabase((sql) => {
    if (sql.includes('INSERT INTO messages')) {
      return { rows: [{ message_id: assistantMessageId }] }
    }
    if (sql.includes('INSERT INTO message_sources')) {
      throw new Error('source association failed')
    }
    return { rows: [] }
  })
  const repository = createConversationRepository(fake.database)

  await assert.rejects(
    repository.saveAssistantMessage({
      conversationId,
      message: 'General guidance.',
      provider: 'gemini',
      modelName: 'configured-gemini-model',
      sources: [{ chunk_id: 'b0a80123-4567-489a-9abc-1234567890ab' }],
    }),
    /source association failed/,
  )

  assert.equal(fake.clientCalls.at(-1).sql.trim(), 'ROLLBACK')
  assert.equal(fake.wasReleased(), true)
})

test('logs a fixed message when rollback fails and preserves the operation error', async () => {
  const operationError = new Error('source association failed')
  const rollbackError = new Error(
    'sensitive SQL and database connection details must not be logged',
  )
  const fake = createDatabase((sql) => {
    if (sql.includes('INSERT INTO messages')) {
      return { rows: [{ message_id: 'a0a80123-4567-489a-9abc-1234567890ab' }] }
    }
    if (sql.includes('INSERT INTO message_sources')) {
      throw operationError
    }
    if (sql.trim() === 'ROLLBACK') {
      throw rollbackError
    }
    return { rows: [] }
  })
  const repository = createConversationRepository(fake.database)
  const loggedArguments = []
  const originalConsoleError = console.error
  console.error = (...args) => loggedArguments.push(args)

  try {
    await assert.rejects(
      repository.saveAssistantMessage({
        conversationId,
        message: 'General guidance.',
        provider: 'gemini',
        modelName: 'configured-gemini-model',
        sources: [{ chunk_id: 'b0a80123-4567-489a-9abc-1234567890ab' }],
      }),
      (error) => error === operationError,
    )
  } finally {
    console.error = originalConsoleError
  }

  assert.equal(fake.clientCalls.at(-1).sql.trim(), 'ROLLBACK')
  assert.equal(fake.wasReleased(), true)
  assert.deepEqual(loggedArguments, [
    ['Failed to roll back the conversation transaction.'],
  ])
})

test('lists only the guest session conversations in newest-first order', async () => {
  const expectedRows = [
    {
      conversation_id: conversationId,
      title: 'Knee soreness',
      created_at: new Date('2026-11-28T10:00:00Z'),
    },
  ]
  const fake = createDatabase(
    async () => ({ rows: [] }),
    async () => ({ rows: expectedRows }),
  )
  const repository = createConversationRepository(fake.database)

  const conversations = await repository.listGuestConversations(guestSessionId)

  assert.deepEqual(conversations, expectedRows)
  assert.match(fake.poolCalls[0].sql, /WHERE guest_session_id = \$1/)
  assert.match(fake.poolCalls[0].sql, /ORDER BY created_at DESC/)
  assert.deepEqual(fake.poolCalls[0].values, [guestSessionId])
})

test('lists only conversations owned by an authenticated user', async () => {
  const expectedRows = [{ conversation_id: conversationId }]
  const fake = createDatabase(
    async () => ({ rows: [] }),
    async () => ({ rows: expectedRows }),
  )
  const repository = createConversationRepository(fake.database)

  const conversations = await repository.listUserConversations(userId)

  assert.deepEqual(conversations, expectedRows)
  assert.match(fake.poolCalls[0].sql, /WHERE user_id = \$1/)
  assert.match(fake.poolCalls[0].sql, /ORDER BY created_at DESC/)
  assert.deepEqual(fake.poolCalls[0].values, [userId])
})

test('loads only messages for a conversation owned by the supplied guest', async () => {
  const expectedRows = [
    {
      message_id: 'a0a80123-4567-489a-9abc-1234567890ab',
      role: 'user',
      message_content: 'My knee hurts',
      created_at: new Date('2026-11-28T10:00:00Z'),
      provider: null,
      model_name: null,
    },
    {
      message_id: 'b0a80123-4567-489a-9abc-1234567890ab',
      role: 'assistant',
      message_content: 'General guidance.',
      created_at: new Date('2026-11-28T10:00:01Z'),
      provider: 'gemini',
      model_name: 'gemini-3.6-flash',
      sources: [],
    },
  ]
  const fake = createDatabase(
    async () => ({ rows: [] }),
    async () => ({ rows: expectedRows }),
  )
  const repository = createConversationRepository(fake.database)

  const messages = await repository.getGuestConversationMessages({
    conversationId,
    guestSessionId,
  })

  assert.deepEqual(messages, expectedRows)
  assert.match(
    fake.poolCalls[0].sql,
    /WHERE c\.conversation_id = \$1 AND c\.guest_session_id = \$2/,
  )
  assert.match(
    fake.poolCalls[0].sql,
    /ORDER BY m\.created_at ASC, m\.message_id ASC/,
  )
  assert.deepEqual(fake.poolCalls[0].values, [conversationId, guestSessionId])
})

test('loads sources for each assistant message without mixing conversation citations', async () => {
  const firstAssistantMessageId = 'b0a80123-4567-489a-9abc-1234567890ab'
  const secondAssistantMessageId = 'f0a80123-4567-489a-9abc-1234567890ab'
  const rows = [
    {
      message_id: 'a0a80123-4567-489a-9abc-1234567890ab',
      role: 'user',
      message_content: 'My knee hurts',
      created_at: new Date('2026-11-28T10:00:00Z'),
      provider: null,
      model_name: null,
      source_rank: null,
      source_document_title: null,
      source_url: null,
      source_publisher: null,
    },
    {
      message_id: firstAssistantMessageId,
      role: 'assistant',
      message_content: 'Knee guidance.',
      created_at: new Date('2026-11-28T10:00:01Z'),
      provider: 'gemini',
      model_name: 'gemini-3.6-flash',
      source_rank: 1,
      source_document_title: 'Knee pain',
      source_url: 'https://www.nhs.uk/conditions/knee-pain/',
      source_publisher: 'NHS',
    },
    {
      message_id: firstAssistantMessageId,
      role: 'assistant',
      message_content: 'Knee guidance.',
      created_at: new Date('2026-11-28T10:00:01Z'),
      provider: 'gemini',
      model_name: 'gemini-3.6-flash',
      source_rank: 2,
      source_document_title: 'Knee pain',
      source_url: 'https://www.nhs.uk/conditions/knee-pain/',
      source_publisher: 'NHS',
    },
    {
      message_id: secondAssistantMessageId,
      role: 'assistant',
      message_content: 'Another response.',
      created_at: new Date('2026-11-28T10:00:02Z'),
      provider: 'gemini',
      model_name: 'gemini-3.6-flash',
      source_rank: 1,
      source_document_title: 'Back pain',
      source_url: 'https://www.nhs.uk/conditions/back-pain/',
      source_publisher: null,
    },
  ]
  const fake = createDatabase(
    async () => ({ rows: [] }),
    async () => ({ rows }),
  )
  const repository = createConversationRepository(fake.database)

  const messages = await repository.getGuestConversationMessages({
    conversationId,
    guestSessionId,
  })

  assert.deepEqual(messages[0].sources, undefined)
  assert.deepEqual(messages[1].sources, [
    {
      title: 'Knee pain',
      url: 'https://www.nhs.uk/conditions/knee-pain/',
      publisher: 'NHS',
    },
  ])
  assert.deepEqual(messages[2].sources, [
    {
      title: 'Back pain',
      url: 'https://www.nhs.uk/conditions/back-pain/',
    },
  ])
  assert.match(fake.poolCalls[0].sql, /ms\.message_id = m\.message_id/)
  assert.match(
    fake.poolCalls[0].sql,
    /WHERE c\.conversation_id = \$1 AND c\.guest_session_id = \$2/,
  )
  assert.match(
    fake.poolCalls[0].sql,
    /ORDER BY m\.created_at ASC, m\.message_id ASC, ms\.source_rank ASC/,
  )
})

test('returns no conversation when the guest-scoped lookup has no rows', async () => {
  const fake = createDatabase(async () => ({ rows: [] }))
  const repository = createConversationRepository(fake.database)

  const messages = await repository.getGuestConversationMessages({
    conversationId,
    guestSessionId,
  })

  assert.equal(messages, null)
})

test('limits backend chat history before joining source rows', async () => {
  const fake = createDatabase(
    async () => ({ rows: [] }),
    async () => ({ rows: [] }),
  )
  const repository = createConversationRepository(fake.database)

  await repository.getGuestConversationMessages({
    conversationId,
    guestSessionId,
    limit: 21,
  })

  assert.match(fake.poolCalls[0].sql, /WITH owned_conversation AS/)
  assert.match(
    fake.poolCalls[0].sql,
    /WHERE conversation_id = \$1 AND guest_session_id = \$2/,
  )
  assert.match(
    fake.poolCalls[0].sql,
    /ORDER BY m\.created_at DESC, m\.message_id DESC\s+LIMIT \$3/,
  )
  assert.match(fake.poolCalls[0].sql, /LEFT JOIN message_sources/)
  assert.deepEqual(fake.poolCalls[0].values, [
    conversationId,
    guestSessionId,
    21,
  ])
})

test('limits authenticated chat history within the owning user scope', async () => {
  const fake = createDatabase(
    async () => ({ rows: [] }),
    async () => ({ rows: [] }),
  )
  const repository = createConversationRepository(fake.database)

  await repository.getUserConversationMessages({
    conversationId,
    userId,
    limit: 20,
  })

  assert.match(
    fake.poolCalls[0].sql,
    /WHERE conversation_id = \$1 AND user_id = \$2/,
  )
  assert.deepEqual(fake.poolCalls[0].values, [conversationId, userId, 20])
})

test('loads messages only for an authenticated user-owned conversation', async () => {
  const rows = [
    {
      message_id: 'a0a80123-4567-489a-9abc-1234567890ab',
      role: 'assistant',
      message_content: 'General guidance.',
      created_at: new Date('2026-11-28T10:00:00Z'),
      provider: 'gemini',
      model_name: 'gemini-3.6-flash',
      source_rank: 1,
      source_document_title: 'Knee pain',
      source_url: 'https://www.nhs.uk/conditions/knee-pain/',
      source_publisher: 'NHS',
    },
  ]
  const fake = createDatabase(
    async () => ({ rows: [] }),
    async () => ({ rows }),
  )
  const repository = createConversationRepository(fake.database)

  const messages = await repository.getUserConversationMessages({
    conversationId,
    userId,
  })

  assert.deepEqual(messages, [
    {
      message_id: rows[0].message_id,
      role: 'assistant',
      message_content: 'General guidance.',
      created_at: rows[0].created_at,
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
  ])
  assert.match(fake.poolCalls[0].sql, /ms\.message_id = m\.message_id/)
  assert.match(
    fake.poolCalls[0].sql,
    /WHERE c\.conversation_id = \$1 AND c\.user_id = \$2/,
  )
  assert.deepEqual(fake.poolCalls[0].values, [conversationId, userId])
})

test('claims multiple guest conversations in a transaction', async () => {
  const fake = createDatabase((sql) => {
    if (sql.includes('UPDATE conversations')) {
      return {
        rowCount: 2,
        rows: [
          { conversation_id: conversationId },
          { conversation_id: 'f0a80123-4567-489a-9abc-1234567890ab' },
        ],
      }
    }

    return { rows: [] }
  })
  const repository = createConversationRepository(fake.database)

  const transferredCount = await repository.claimGuestConversations({
    guestSessionId,
    userId,
  })

  assert.equal(transferredCount, 2)
  assert.deepEqual(
    fake.clientCalls.map(({ sql }) => sql.trim().split(/\s+/)[0].toUpperCase()),
    ['BEGIN', 'UPDATE', 'COMMIT'],
  )
  assert.match(
    fake.clientCalls[1].sql,
    /SET user_id = \$1, guest_session_id = NULL/,
  )
  assert.match(
    fake.clientCalls[1].sql,
    /WHERE guest_session_id = \$2 AND user_id IS NULL/,
  )
  assert.deepEqual(fake.clientCalls[1].values, [userId, guestSessionId])
  assert.equal(fake.wasReleased(), true)
})

test('rolls back and releases the client when a guest claim fails', async () => {
  const fake = createDatabase((sql) => {
    if (sql.includes('UPDATE conversations')) {
      throw new Error('transfer failed')
    }

    return { rows: [] }
  })
  const repository = createConversationRepository(fake.database)

  await assert.rejects(
    repository.claimGuestConversations({ guestSessionId, userId }),
    /transfer failed/,
  )

  assert.deepEqual(
    fake.clientCalls.map(({ sql }) => sql.trim().split(/\s+/)[0].toUpperCase()),
    ['BEGIN', 'UPDATE', 'ROLLBACK'],
  )
  assert.equal(fake.wasReleased(), true)
})
