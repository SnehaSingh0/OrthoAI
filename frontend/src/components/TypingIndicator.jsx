function TypingIndicator() {
  return (
    <div
      className="typing-indicator"
      role="status"
      aria-label="OrthoAI is preparing a response"
    >
      <span className="typing-indicator__dot" />
      <span className="typing-indicator__dot" />
      <span className="typing-indicator__dot" />
      <span className="typing-indicator__label">Preparing a response</span>
    </div>
  )
}

export default TypingIndicator
