const DEFAULT_MAX_TRACKED_CLIENTS = 5000

export function createRateLimit({
  windowMs,
  maxRequests,
  message = 'Too many requests. Please try again later.',
  now = Date.now,
  maxTrackedClients = DEFAULT_MAX_TRACKED_CLIENTS,
  keyGenerator,
} = {}) {
  if (
    !Number.isInteger(windowMs) ||
    windowMs < 1 ||
    !Number.isInteger(maxRequests) ||
    maxRequests < 1 ||
    !Number.isInteger(maxTrackedClients) ||
    maxTrackedClients < 1 ||
    (keyGenerator !== undefined && typeof keyGenerator !== 'function')
  ) {
    throw new TypeError('Rate-limit settings must be positive integers.')
  }

  const clients = new Map()
  let requestCount = 0

  return function rateLimit(request, response, next) {
    const timestamp = now()
    requestCount += 1

    if (requestCount % 100 === 0) {
      for (const [client, window] of clients) {
        if (window.resetAt <= timestamp) {
          clients.delete(client)
        }
      }
    }

    const generatedKey = keyGenerator?.(request)
    const client =
      typeof generatedKey === 'string' && generatedKey
        ? generatedKey
        : typeof request.ip === 'string' && request.ip
          ? request.ip
          : request.socket?.remoteAddress || 'unknown'
    let window = clients.get(client)

    if (!window || window.resetAt <= timestamp) {
      if (window) {
        clients.delete(client)
      }
      if (clients.size >= maxTrackedClients) {
        clients.delete(clients.keys().next().value)
      }
      window = { count: 0, resetAt: timestamp + windowMs }
    }

    if (window.count >= maxRequests) {
      response.set(
        'Retry-After',
        String(Math.max(1, Math.ceil((window.resetAt - timestamp) / 1000))),
      )
      return response.status(429).json({ error: message })
    }

    window.count += 1
    clients.delete(client)
    clients.set(client, window)
    return next()
  }
}
