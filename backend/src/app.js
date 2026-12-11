import cors from 'cors'
import express from 'express'
import { getAllowedOrigins } from './config/cors.js'
import { createSessionMiddleware } from './config/session.js'
import authRoutes from './routes/authRoutes.js'
import chatRoutes from './routes/chatRoutes.js'
import conversationRoutes from './routes/conversationRoutes.js'
import healthRoutes from './routes/healthRoutes.js'
import providerRoutes from './routes/providerRoutes.js'

const app = express()
if (process.env.RENDER === 'true') {
  app.set('trust proxy', 1)
}

const allowedOrigins = getAllowedOrigins()

app.use(cors({ origin: allowedOrigins, credentials: true }))
app.use(express.json({ limit: '64kb' }))
app.use(createSessionMiddleware())
app.use('/api/auth', authRoutes)
app.use('/api', healthRoutes)
app.use('/api', providerRoutes)
app.use('/api', chatRoutes)
app.use('/api', conversationRoutes)

export default app
