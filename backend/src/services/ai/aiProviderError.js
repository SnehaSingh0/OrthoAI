export class AIProviderError extends Error {
  constructor(message, code, options) {
    super(message, options)
    this.name = 'AIProviderError'
    this.code = code
  }
}
