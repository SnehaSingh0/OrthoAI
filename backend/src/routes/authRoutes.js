import { Router } from 'express'
import { authController } from '../controllers/authController.js'
import { requireCsrfToken } from '../middleware/csrfProtection.js'
import { createRateLimit } from '../middleware/rateLimit.js'

export function createAuthRouter({
  controller = authController,
  csrfProtection = requireCsrfToken,
} = {}) {
  const router = Router()
  const authAttemptRateLimit = createRateLimit({
    windowMs: 15 * 60 * 1000,
    maxRequests: 10,
    message: 'Too many sign-in or registration attempts. Please try again later.',
  })

  router.get('/csrf', controller.getCsrfToken)
  router.get('/me', controller.getCurrentUser)
  router.post(
    '/register',
    authAttemptRateLimit,
    csrfProtection,
    controller.registerUser,
  )
  router.post('/login', authAttemptRateLimit, csrfProtection, controller.loginUser)
  router.post('/logout', csrfProtection, controller.logoutUser)

  return router
}

export default createAuthRouter()
