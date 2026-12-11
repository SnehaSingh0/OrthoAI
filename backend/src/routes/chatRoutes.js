import { Router } from 'express'
import { postChatMessage } from '../controllers/chatController.js'
import { identifySessionUser } from '../middleware/authentication.js'
import { requireCsrfToken } from '../middleware/csrfProtection.js'
import { createRateLimit } from '../middleware/rateLimit.js'
import { uploadAttachments } from '../middleware/uploadAttachments.js'

const chatRateLimit = createRateLimit({
  windowMs: 60 * 1000,
  maxRequests: 30,
  message: 'Too many chat requests. Please wait a moment before trying again.',
})
const chatPrincipalRateLimit = createRateLimit({
  windowMs: 60 * 1000,
  maxRequests: 30,
  message: 'Too many chat requests for this account. Please wait before trying again.',
  keyGenerator(request) {
    const userId = request.authenticatedUser?.user_id
    if (typeof userId === 'string' && userId) {
      return `user:${userId}`
    }

    const guestSessionId = request.body?.guestSessionId
    return typeof guestSessionId === 'string' && guestSessionId
      ? `guest:${guestSessionId}`
      : ''
  },
})

export function createChatRouter({
  controller = postChatMessage,
  identifyUser = identifySessionUser,
  csrfProtection = requireCsrfToken,
  rateLimit = chatRateLimit,
  principalRateLimit = chatPrincipalRateLimit,
  upload = uploadAttachments,
} = {}) {
  const router = Router()

  function protectAuthenticatedChat(request, response, next) {
    if (!request.authenticatedUser) {
      return next()
    }
    return csrfProtection(request, response, next)
  }

  router.post(
    '/chat',
    identifyUser,
    rateLimit,
    principalRateLimit,
    protectAuthenticatedChat,
    upload,
    controller,
  )

  return router
}

export default createChatRouter()
