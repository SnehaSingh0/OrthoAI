import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

function validateProductionApiUrl() {
  const apiBaseUrl = process.env.VITE_API_BASE_URL?.trim()
  if (!apiBaseUrl) {
    throw new Error(
      'VITE_API_BASE_URL must be set to the HTTPS backend origin for production builds.',
    )
  }

  let parsedUrl
  try {
    parsedUrl = new URL(apiBaseUrl)
  } catch {
    throw new Error('VITE_API_BASE_URL must be a valid HTTPS backend origin.')
  }

  const normalizedApiBaseUrl = apiBaseUrl.replace(/\/+$/, '')
  if (
    parsedUrl.protocol !== 'https:' ||
    parsedUrl.origin !== normalizedApiBaseUrl ||
    parsedUrl.username ||
    parsedUrl.password ||
    ['localhost', '127.0.0.1', '::1', '[::1]'].includes(
      parsedUrl.hostname.toLowerCase(),
    )
  ) {
    throw new Error(
      'VITE_API_BASE_URL must be an HTTPS backend origin, not a local address or API path.',
    )
  }
}

export default defineConfig(({ mode }) => {
  if (mode === 'production') {
    validateProductionApiUrl()
  }

  return {
    plugins: [react()],
  }
})
