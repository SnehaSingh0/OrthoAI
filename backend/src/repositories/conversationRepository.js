import pool from '../db/pool.js'
import { mapSourceReferences } from '../services/rag/sourceReferences.js'

function mapMessagesWithSources(rows) {
  const messages = new Map()

  for (const row of rows) {
    if (!row.message_id) {
      continue
    }

    let message = messages.get(row.message_id)
    if (!message) {
      message = {
        message_id: row.message_id,
        role: row.role,
        message_content: row.message_content,
        created_at: row.created_at,
        provider: row.provider,
        model_name: row.model_name,
        ...(row.role === 'assistant' ? { sources: [] } : {}),
      }
      messages.set(row.message_id, message)
    }

    if (row.role === 'assistant' && row.source_url) {
      message.sources = mapSourceReferences([
        ...message.sources,
        {
          source_document_title: row.source_document_title,
          source_url: row.source_url,
          source_publisher: row.source_publisher,
        },
      ])
    }
  }

  return [...messages.values()]
}

async function getOwnedConversationMessages(
  database,
  { conversationId, ownerColumn, ownerId, limit },
) {
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
    throw new TypeError('Conversation history limit must be a positive integer.')
  }

  const limited = limit !== undefined
  const result = await database.query(
    limited
      ? `
          WITH owned_conversation AS (
            SELECT conversation_id
            FROM conversations
            WHERE conversation_id = $1 AND ${ownerColumn} = $2
          ),
          recent_messages AS (
            SELECT
              m.message_id,
              m.conversation_id,
              m.role,
              m.message_content,
              m.created_at,
              m.provider,
              m.model_name
            FROM messages m
            JOIN owned_conversation c
              ON c.conversation_id = m.conversation_id
            ORDER BY m.created_at DESC, m.message_id DESC
            LIMIT $3
          )
          SELECT
            m.message_id,
            m.role,
            m.message_content,
            m.created_at,
            m.provider,
            m.model_name,
            ms.source_rank,
            kd.title AS source_document_title,
            kd.source_url,
            kd.publisher AS source_publisher
          FROM owned_conversation c
          LEFT JOIN recent_messages m
            ON m.conversation_id = c.conversation_id
          LEFT JOIN message_sources ms ON ms.message_id = m.message_id
          LEFT JOIN document_chunks dc ON dc.chunk_id = ms.chunk_id
          LEFT JOIN knowledge_documents kd ON kd.document_id = dc.document_id
          ORDER BY m.created_at ASC, m.message_id ASC, ms.source_rank ASC
        `
      : `
          SELECT
            m.message_id,
            m.role,
            m.message_content,
            m.created_at,
            m.provider,
            m.model_name,
            ms.source_rank,
            kd.title AS source_document_title,
            kd.source_url,
            kd.publisher AS source_publisher
          FROM conversations c
          LEFT JOIN messages m ON m.conversation_id = c.conversation_id
          LEFT JOIN message_sources ms ON ms.message_id = m.message_id
          LEFT JOIN document_chunks dc ON dc.chunk_id = ms.chunk_id
          LEFT JOIN knowledge_documents kd ON kd.document_id = dc.document_id
          WHERE c.conversation_id = $1 AND c.${ownerColumn} = $2
          ORDER BY m.created_at ASC, m.message_id ASC, ms.source_rank ASC
        `,
    limited
      ? [conversationId, ownerId, limit]
      : [conversationId, ownerId],
  )

  if (result.rows.length === 0) {
    return null
  }

  return mapMessagesWithSources(result.rows)
}

async function withTransaction(database, operation) {
  const client = await database.connect()
  let transactionStarted = false

  try {
    await client.query('BEGIN')
    transactionStarted = true
    const result = await operation(client)
    await client.query('COMMIT')
    transactionStarted = false
    return result
  } catch (error) {
    if (transactionStarted) {
      try {
        await client.query('ROLLBACK')
      } catch {
        console.error('Failed to roll back the conversation transaction.')
      }
    }
    throw error
  } finally {
    client.release()
  }
}

function createConversationTitle(message) {
  const title = message.replace(/\s+/g, ' ').trim()
  const characters = Array.from(title)
  return characters.length > 60
    ? `${characters.slice(0, 57).join('')}...`
    : title
}

async function prepareOwnedMessage(
  database,
  { conversationId, ownerColumn, ownerId, message },
) {
  return withTransaction(database, async (client) => {
    let currentConversationId = conversationId

    if (currentConversationId) {
      const conversation = await client.query(
        `
          SELECT conversation_id
          FROM conversations
          WHERE conversation_id = $1 AND ${ownerColumn} = $2
          FOR UPDATE
        `,
        [currentConversationId, ownerId],
      )

      if (conversation.rows.length === 0) {
        return null
      }

      currentConversationId = conversation.rows[0].conversation_id
    } else {
      const conversation = await client.query(
        `
          INSERT INTO conversations (${ownerColumn}, title)
          VALUES ($1, $2)
          RETURNING conversation_id
        `,
        [ownerId, createConversationTitle(message)],
      )
      currentConversationId = conversation.rows[0].conversation_id
    }

    await client.query(
      `
        INSERT INTO messages (conversation_id, role, message_content)
        VALUES ($1, 'user', $2)
      `,
      [currentConversationId, message],
    )

    return currentConversationId
  })
}

export function createConversationRepository(database = pool) {
  return {
    async listGuestConversations(guestSessionId) {
      const result = await database.query(
        `
          SELECT conversation_id, title, created_at
          FROM conversations
          WHERE guest_session_id = $1
          ORDER BY created_at DESC
        `,
        [guestSessionId],
      )

      return result.rows
    },

    async listUserConversations(userId) {
      const result = await database.query(
        `
          SELECT conversation_id, title, created_at
          FROM conversations
          WHERE user_id = $1
          ORDER BY created_at DESC
        `,
        [userId],
      )

      return result.rows
    },

    async getGuestConversationMessages({
      conversationId,
      guestSessionId,
      limit,
    }) {
      return getOwnedConversationMessages(database, {
        conversationId,
        ownerColumn: 'guest_session_id',
        ownerId: guestSessionId,
        limit,
      })
    },

    async getUserConversationMessages({ conversationId, userId, limit }) {
      return getOwnedConversationMessages(database, {
        conversationId,
        ownerColumn: 'user_id',
        ownerId: userId,
        limit,
      })
    },

    async prepareGuestMessage({ conversationId, guestSessionId, message }) {
      return prepareOwnedMessage(database, {
        conversationId,
        ownerColumn: 'guest_session_id',
        ownerId: guestSessionId,
        message,
      })
    },

    async prepareUserMessage({ conversationId, userId, message }) {
      return prepareOwnedMessage(database, {
        conversationId,
        ownerColumn: 'user_id',
        ownerId: userId,
        message,
      })
    },

    async claimGuestConversations({ guestSessionId, userId }) {
      return withTransaction(database, async (client) => {
        const result = await client.query(
          `
            UPDATE conversations
            SET user_id = $1, guest_session_id = NULL
            WHERE guest_session_id = $2 AND user_id IS NULL
            RETURNING conversation_id
          `,
          [userId, guestSessionId],
        )

        return result.rowCount ?? result.rows.length
      })
    },

    async saveAssistantMessage({
      conversationId,
      message,
      provider,
      modelName,
      sources = [],
    }) {
      return withTransaction(database, async (client) => {
        const insertedMessage = await client.query(
          `
            INSERT INTO messages (
              conversation_id,
              role,
              message_content,
              provider,
              model_name
            )
            VALUES ($1, 'assistant', $2, $3, $4)
            RETURNING message_id
          `,
          [conversationId, message, provider, modelName],
        )
        const messageId = insertedMessage.rows[0].message_id
        const uniqueSources = [
          ...new Map(
            (Array.isArray(sources) ? sources : [])
              .filter((source) => source?.chunk_id)
              .map((source) => [source.chunk_id, source]),
          ).values(),
        ]

        for (const [index, source] of uniqueSources.entries()) {
          await client.query(
            `
              INSERT INTO message_sources (message_id, chunk_id, source_rank)
              VALUES ($1, $2, $3)
            `,
            [messageId, source.chunk_id, index + 1],
          )
        }

        return messageId
      })
    },
  }
}

export default createConversationRepository()
