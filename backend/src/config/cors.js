const DEVELOPMENT_ORIGINS = Object.freeze([
  'http://localhost:5173',
  'http://127.0.0.1:5173',
])

export function getAllowedOrigins(environment = process.env) {
  const isProduction =
    environment.NODE_ENV === 'production' || environment.RENDER === 'true'
  const configuredOrigins = (environment.FRONTEND_URL ?? '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean)

  if (isProduction && configuredOrigins.length === 0) {
    throw new Error(
      'FRONTEND_URL must contain the deployed frontend HTTPS origin in production.',
    )
  }

  if (configuredOrigins.length === 0) {
    return [...DEVELOPMENT_ORIGINS]
  }

  return [...new Set(configuredOrigins)].map((origin) => {
    let parsedOrigin
    try {
      parsedOrigin = new URL(origin)
    } catch {
      throw new Error(
        'FRONTEND_URL must contain exact origin values, not URLs with paths.',
      )
    }

    if (
      parsedOrigin.origin !== origin ||
      parsedOrigin.username ||
      parsedOrigin.password ||
      (isProduction && parsedOrigin.protocol !== 'https:')
    ) {
      throw new Error(
        'FRONTEND_URL must contain exact HTTPS origins in production.',
      )
    }

    return origin
  })
}
