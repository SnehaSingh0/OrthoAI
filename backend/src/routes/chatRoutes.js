import { Router } from 'express'
import { postChatMessage } from '../controllers/chatController.js'
import { identifySessionUser } from '../middleware/authentication.js'
import { createRateLimit } from '../middleware/rateLimit.js'
import { uploadAttachments } from '../middleware/uploadAttachments.js'

const router = Router()
const chatRateLimit = createRateLimit({
  windowMs: 60 * 1000,
  maxRequests: 30,
  message: 'Too many chat requests. Please wait a moment before trying again.',
})

router.post(
  '/chat',
  chatRateLimit,
  identifySessionUser,
  uploadAttachments,
  postChatMessage,
)

export default router
