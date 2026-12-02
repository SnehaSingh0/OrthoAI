import { Router } from 'express'
import { conversationController } from '../controllers/conversationController.js'
import { requireCsrfToken } from '../middleware/csrfProtection.js'
import {
  identifySessionUser,
  requireAuthenticatedUser,
} from '../middleware/authentication.js'

export function createConversationRouter({
  controller = conversationController,
  identifyUser = identifySessionUser,
  requireAuth = requireAuthenticatedUser,
  csrfProtection = requireCsrfToken,
} = {}) {
  const router = Router()

  router.get('/conversations', identifyUser, controller.getGuestConversations)
  router.get(
    '/conversations/:conversationId/messages',
    identifyUser,
    controller.getConversationMessages,
  )
  router.post(
    '/conversations/claim',
    requireAuth,
    csrfProtection,
    controller.claimGuestConversations,
  )

  return router
}

export default createConversationRouter()
