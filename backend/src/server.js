import './config/loadEnvironment.js'
import app from './app.js'

const configuredPort = process.env.PORT?.trim()
const port = configuredPort ? Number(configuredPort) : 5000

if (!Number.isInteger(port) || port < 0 || port > 65535) {
  console.error('Invalid PORT configuration. Expected a port from 0 to 65535.')
  process.exitCode = 1
} else {
  const server = app.listen(port, '0.0.0.0', () => {
    console.log(`OrthoAI backend is running on port ${port}`)
  })

  server.on('error', (error) => {
    console.error('OrthoAI backend failed to start listening.', {
      code: typeof error?.code === 'string' ? error.code : 'unknown',
    })
    if (!server.listening) {
      process.exitCode = 1
    }
  })
}
