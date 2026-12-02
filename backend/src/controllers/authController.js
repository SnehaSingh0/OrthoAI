import authService, {
  DuplicateEmailError,
  InvalidCredentialsError,
  RegistrationValidationError,
} from '../services/authService.js'
import {
  generateCsrfToken,
} from '../middleware/csrfProtection.js'
import {
  getSessionCookieOptions,
  SESSION_COOKIE_NAME,
} from '../config/session.js'

function callSessionMethod(request, method) {
  return new Promise((resolve, reject) => {
    const currentSession = request.session
    if (typeof currentSession?.[method] !== 'function') {
      reject(new Error(`Session ${method} is unavailable.`))
      return
    }

    currentSession[method]((error) => {
      if (error) {
        reject(error)
      } else {
        resolve()
      }
    })
  })
}

export function createAuthController({
  service = authService,
  createCsrfToken = generateCsrfToken,
} = {}) {
  function getCsrfToken(request, response) {
    response.set('Cache-Control', 'no-store')
    return response.status(200).json({
      csrfToken: createCsrfToken(request),
    })
  }

  async function getCurrentUser(request, response) {
    const userId = request.session?.userId
    if (!userId) {
      return response.status(200).json({ user: null })
    }

    try {
      const user = await service.getUserById(userId)
      return response.status(200).json({ user })
    } catch {
      console.error('Authenticated user lookup failed.')
      return response.status(500).json({
        error: 'OrthoAI could not load your account. Please try again.',
      })
    }
  }

  async function registerUser(request, response) {
    try {
      const user = await service.register(request.body ?? {})
      return response.status(201).json({ user })
    } catch (error) {
      if (error instanceof RegistrationValidationError) {
        return response.status(400).json({ error: error.message })
      }

      if (error instanceof DuplicateEmailError) {
        return response.status(409).json({
          error: 'An account with this email already exists.',
        })
      }

      console.error('User registration failed.')
      return response.status(500).json({
        error: 'OrthoAI could not create your account. Please try again.',
      })
    }
  }

  async function loginUser(request, response) {
    try {
      const user = await service.login(request.body ?? {})
      await callSessionMethod(request, 'regenerate')
      request.session.userId = user.user_id
      await callSessionMethod(request, 'save')
      return response.status(200).json({ user })
    } catch (error) {
      if (error instanceof InvalidCredentialsError) {
        return response.status(401).json({
          error: 'Invalid email or password.',
        })
      }

      console.error('User login failed.')
      return response.status(500).json({
        error: 'OrthoAI could not log you in. Please try again.',
      })
    }
  }

  async function logoutUser(request, response) {
    let destroyFailed = false
    try {
      if (typeof request.session?.destroy === 'function') {
        await callSessionMethod(request, 'destroy')
      }
    } catch {
      destroyFailed = true
      console.error('User logout failed.')
    }

    response.clearCookie(SESSION_COOKIE_NAME, getSessionCookieOptions())
    if (destroyFailed) {
      return response.status(500).json({
        error: 'OrthoAI could not log you out. Please try again.',
      })
    }

    return response.status(200).json({ message: 'Logged out successfully.' })
  }

  return {
    getCsrfToken,
    getCurrentUser,
    registerUser,
    loginUser,
    logoutUser,
  }
}

export const authController = createAuthController()
export const {
  getCsrfToken,
  getCurrentUser,
  registerUser,
  loginUser,
  logoutUser,
} = authController
