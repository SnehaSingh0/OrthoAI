function ConversationHistory({
  isOpen,
  conversations,
  activeConversationId,
  isLoading,
  loadingConversationId,
  error,
  onSelectConversation,
  onNewConversation,
  onClose,
}) {
  return (
    <aside
      aria-hidden={!isOpen}
      aria-label="Conversation history"
      className={`conversation-history${
        isOpen ? ' conversation-history--open' : ''
      }`}
    >
      <div className="conversation-history__header">
        <h2>History</h2>
        <div className="conversation-history__actions">
          <button
            className="conversation-history__new"
            disabled={isLoading || Boolean(loadingConversationId)}
            onClick={onNewConversation}
            type="button"
          >
            + <span>New chat</span>
          </button>
          <button
            aria-label="Close conversation history"
            className="conversation-history__close"
            onClick={onClose}
            type="button"
          >
            ×
          </button>
        </div>
      </div>

      {error && (
        <p className="conversation-history__error" role="alert">
          {error}
        </p>
      )}

      {isLoading ? (
        <p className="conversation-history__empty">Loading conversations...</p>
      ) : conversations.length === 0 ? (
        <p className="conversation-history__empty">Your chats will appear here.</p>
      ) : (
        <nav aria-label="Saved conversations">
          <ul className="conversation-history__list">
            {conversations.map((conversation) => {
              const isSelected =
                conversation.conversation_id === activeConversationId
              const title = conversation.title?.trim() || 'Untitled conversation'

              return (
                <li key={conversation.conversation_id}>
                  <button
                    aria-current={isSelected ? 'page' : undefined}
                    className={`conversation-history__item${
                      isSelected ? ' conversation-history__item--selected' : ''
                    }`}
                    disabled={Boolean(loadingConversationId)}
                    onClick={() =>
                      onSelectConversation(conversation.conversation_id)
                    }
                    type="button"
                  >
                    {title}
                  </button>
                </li>
              )
            })}
          </ul>
        </nav>
      )}
    </aside>
  )
}

export default ConversationHistory
