export const initialMessages = []

export function createInitialConversationState() {
  return {
    messages: initialMessages,
    conversations: [],
    conversationId: undefined,
  }
}

export function mapConversationMessages(messages) {
  return messages.map((message) => ({
    id: message.message_id,
    role: message.role,
    content: message.message_content,
    createdAt: message.created_at,
    sources: Array.isArray(message.sources) ? message.sources : [],
  }))
}

export function conversationReducer(state, action) {
  switch (action.type) {
    case 'conversations-loaded':
      return {
        ...state,
        conversations: action.conversations,
      }
    case 'conversation-opened':
      return {
        ...state,
        conversationId: action.conversationId,
        messages: action.messages,
      }
    case 'conversation-created':
      return {
        ...state,
        conversationId: action.conversationId,
      }
    case 'user-message-added':
    case 'assistant-message-added':
      return {
        ...state,
        messages: [...state.messages, action.message],
      }
    case 'assistant-message-streamed': {
      const messageIndex = state.messages.findIndex(
        (message) => message.id === action.message.id,
      )
      if (messageIndex === -1) {
        return {
          ...state,
          messages: [...state.messages, action.message],
        }
      }
      return {
        ...state,
        messages: state.messages.map((message, index) =>
          index === messageIndex ? action.message : message,
        ),
      }
    }
    case 'assistant-message-removed':
    case 'user-message-removed':
      return {
        ...state,
        messages: state.messages.filter(
          (message) => message.id !== action.messageId,
        ),
      }
    case 'new-conversation':
      return {
        ...state,
        conversationId: undefined,
        messages: initialMessages,
      }
    case 'conversation-context-reset':
      return createInitialConversationState()
    default:
      return state
  }
}
