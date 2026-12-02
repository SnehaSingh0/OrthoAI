import authService from '../services/authService.js'

export function createAuthenticationMiddleware({ service = authService } = {}) {
  async function identifySessionUser(request, response, next) {
    const userId = request.session?.userId
    request.authenticatedUser = null

    if (!userId) {
      return next()
    }

    try {
      const user = await service.getUserById(userId)
      if (!user) {
        return response.status(401).json({
          error: 'Authentication required.',
        })
      }

      request.authenticatedUser = user
      return next()
    } catch {
      console.error('Failed to validate the authenticated session.')
      return response.status(500).json({
        error: 'OrthoAI could not verify your session. Please try again.',
      })
    }
  }

  async function requireAuthenticatedUser(request, response, next) {
    const userId = request.session?.userId
    if (!userId) {
      return response.status(401).json({
        error: 'Authentication required.',
      })
    }

    return identifySessionUser(request, response, next)
  }

  return { identifySessionUser, requireAuthenticatedUser }
}

export const authenticationMiddleware = createAuthenticationMiddleware()
export const {
  identifySessionUser,
  requireAuthenticatedUser,
} = authenticationMiddleware
