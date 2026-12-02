import MessageSources from './MessageSources.js'

function MessageBubble({ message }) {
  const isUserMessage = message.role === 'user'

  return (
    <div
      className={`message-row message-row--${message.role}`}
      aria-label={isUserMessage ? 'Your message' : 'OrthoAI message'}
    >
      <div className="message-bubble">
        <span className="message-label">{isUserMessage ? 'You' : 'OrthoAI'}</span>
        <span className="message-content">{message.content}</span>
        {!isUserMessage && <MessageSources sources={message.sources} />}
        {Array.isArray(message.attachments) && message.attachments.length > 0 && (
          <ul className="message-attachments" aria-label="Attached files">
            {message.attachments.map((filename, index) => (
              <li key={`${filename}-${index}`}>{filename}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

export default MessageBubble
