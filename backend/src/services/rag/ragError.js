export class RAGServiceError extends Error {
  constructor(message, code, options) {
    super(message, options)
    this.name = 'RAGServiceError'
    this.code = code
  }
}
