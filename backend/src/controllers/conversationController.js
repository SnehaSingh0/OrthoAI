import conversationRepository from '../repositories/conversationRepository.js'

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function createConversationController({
  repository = conversationRepository,
} = {}) {
  async function getGuestConversations(request, response) {
    const userId = request.authenticatedUser?.user_id
    if (userId) {
      try {
        const conversations = await repository.listUserConversations(userId)
        return response.status(200).json({ conversations })
      } catch {
        console.error('Failed to load user conversations.')
        return response.status(500).json({
          error: 'OrthoAI could not load conversations. Please try again.',
        })
      }
    }

    const { guestSessionId } = request.query ?? {}

    if (typeof guestSessionId !== 'string' || !UUID_PATTERN.test(guestSessionId)) {
      return response.status(400).json({
        error: 'Guest session ID must be a valid UUID.',
      })
    }

    try {
      const conversations =
        await repository.listGuestConversations(guestSessionId)
      return response.status(200).json({ conversations })
    } catch {
      console.error('Failed to load guest conversations.')
      return response.status(500).json({
        error: 'OrthoAI could not load conversations. Please try again.',
      })
    }
  }

  async function getConversationMessages(request, response) {
    const { conversationId } = request.params ?? {}

    if (
      typeof conversationId !== 'string' ||
      !UUID_PATTERN.test(conversationId)
    ) {
      return response.status(400).json({
        error: 'Conversation ID must be a valid UUID.',
      })
    }

    const userId = request.authenticatedUser?.user_id
    if (userId) {
      try {
        const messages = await repository.getUserConversationMessages({
          conversationId,
          userId,
        })

        if (messages === null) {
          return response.status(404).json({
            error: 'Conversation not found.',
          })
        }

        return response.status(200).json({ messages })
      } catch {
        console.error('Failed to load user conversation messages.')
        return response.status(500).json({
          error: 'OrthoAI could not load messages. Please try again.',
        })
      }
    }

    const { guestSessionId } = request.query ?? {}

    if (typeof guestSessionId !== 'string' || !UUID_PATTERN.test(guestSessionId)) {
      return response.status(400).json({
        error: 'Guest session ID must be a valid UUID.',
      })
    }

    try {
      const messages = await repository.getGuestConversationMessages({
        conversationId,
        guestSessionId,
      })

      if (messages === null) {
        return response.status(404).json({
          error: 'Conversation not found.',
        })
      }

      return response.status(200).json({ messages })
    } catch {
      console.error('Failed to load conversation messages.')
      return response.status(500).json({
        error: 'OrthoAI could not load messages. Please try again.',
      })
    }
  }

  async function claimGuestConversations(request, response) {
    const userId = request.authenticatedUser?.user_id
    if (!userId) {
      return response.status(401).json({
        error: 'Authentication required.',
      })
    }

    const { guestSessionId } = request.body ?? {}
    if (
      typeof guestSessionId !== 'string' ||
      !UUID_PATTERN.test(guestSessionId)
    ) {
      return response.status(400).json({
        error: 'Guest session ID must be a valid UUID.',
      })
    }

    try {
      const transferredCount = await repository.claimGuestConversations({
        guestSessionId,
        userId,
      })
      return response.status(200).json({ transferredCount })
    } catch {
      console.error('Failed to claim guest conversations.')
      return response.status(500).json({
        error: 'OrthoAI could not transfer conversations. Please try again.',
      })
    }
  }

  return {
    getGuestConversations,
    getConversationMessages,
    claimGuestConversations,
  }
}

export const conversationController = createConversationController()
export const {
  getGuestConversations,
  getConversationMessages,
  claimGuestConversations,
} = conversationController
