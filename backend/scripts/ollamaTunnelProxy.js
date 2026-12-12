import { timingSafeEqual } from 'node:crypto'
import { createServer, request as createUpstreamRequest } from 'node:http'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const DEFAULT_PROXY_PORT = 11435
const DEFAULT_UPSTREAM_PORT = 11434
const DEFAULT_MAX_BODY_BYTES = 24 * 1024 * 1024
const MAX_CONFIGURED_BODY_BYTES = 64 * 1024 * 1024
const DEFAULT_HEADERS_TIMEOUT_MS = 10_000
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000
const DEFAULT_CONNECT_TIMEOUT_MS = 5_000
const DEFAULT_UPSTREAM_IDLE_TIMEOUT_MS = 180_000
const SECRET_PATTERN = /^[A-Fa-f0-9]{64}$/
const ROUTES = new Map([
  ['/api/tags', new Set(['GET'])],
  ['/api/chat', new Set(['POST'])],
  ['/api/show', new Set(['POST'])],
  ['/api/embed', new Set(['POST'])],
])

function getSecretBuffer(secret) {
  if (typeof secret !== 'string' || !SECRET_PATTERN.test(secret)) {
    throw new Error(
      'OLLAMA_PROXY_SECRET must be 32 random bytes encoded as 64 hexadecimal characters.',
    )
  }
  return Buffer.from(secret, 'hex')
}

function getIntegerSetting(value, fallback) {
  if (value === undefined || value === '') {
    return fallback
  }
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    return Number.NaN
  }
  return Number(value)
}

function isAuthorized(request, expectedSecret) {
  const authorization = request.headers.authorization
  const match =
    typeof authorization === 'string'
      ? /^Bearer ([A-Fa-f0-9]{64})$/.exec(authorization)
      : null
  const providedSecret = match
    ? Buffer.from(match[1], 'hex')
    : Buffer.alloc(expectedSecret.length)
  const matches = timingSafeEqual(providedSecret, expectedSecret)
  return Boolean(match && matches)
}

function sendJson(response, statusCode, message, { close = false } = {}) {
  const body = JSON.stringify({ error: message })
  response.statusCode = statusCode
  response.setHeader('content-type', 'application/json; charset=utf-8')
  response.setHeader('content-length', Buffer.byteLength(body))
  response.setHeader('cache-control', 'no-store')
  if (close) {
    response.setHeader('connection', 'close')
  }
  response.end(body)
}

function rejectRequest(request, response, statusCode, message) {
  sendJson(response, statusCode, message, { close: true })
  response.once('finish', () => request.socket.destroy())
}

function getRoute(request) {
  return ROUTES.get(request.url) ?? null
}

function getRequestContentLength(request) {
  const value = request.headers['content-length']
  if (value === undefined) {
    return null
  }
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    return Number.NaN
  }
  return Number(value)
}

function createRequestHandler({
  expectedSecret,
  maxBodyBytes,
  connectTimeoutMs,
  upstreamIdleTimeoutMs,
  upstreamPort,
}) {
  return function handleRequest(request, response) {
    let bodyRejected = false
    if (!isAuthorized(request, expectedSecret)) {
      rejectRequest(request, response, 401, 'Unauthorized.')
      return
    }

    const allowedMethods = getRoute(request)
    if (!allowedMethods) {
      rejectRequest(request, response, 404, 'Not found.')
      return
    }
    if (!allowedMethods.has(request.method)) {
      response.setHeader('allow', [...allowedMethods].join(', '))
      rejectRequest(request, response, 405, 'Method not allowed.')
      return
    }

    const contentLength = getRequestContentLength(request)
    if (Number.isNaN(contentLength)) {
      rejectRequest(request, response, 400, 'Invalid request.')
      return
    }
    if (contentLength !== null && contentLength > maxBodyBytes) {
      rejectRequest(request, response, 413, 'Request body too large.')
      return
    }

    if (request.method === 'GET') {
      if (
        (contentLength !== null && contentLength > 0) ||
        request.headers['transfer-encoding']
      ) {
        rejectRequest(request, response, 400, 'Invalid request.')
        return
      }
    } else {
      const contentType = request.headers['content-type']
      if (
        typeof contentType !== 'string' ||
        !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(contentType)
      ) {
        rejectRequest(request, response, 415, 'Unsupported media type.')
        return
      }
    }

    if (request.headers.expect?.toLowerCase() === '100-continue') {
      response.writeContinue()
    }

    const upstreamHeaders = {
      accept: 'application/json, application/x-ndjson',
    }
    if (request.method === 'POST') {
      upstreamHeaders['content-type'] = 'application/json'
      if (contentLength !== null) {
        upstreamHeaders['content-length'] = String(contentLength)
      }
    }

    const upstreamRequest = createUpstreamRequest(
      {
        host: '127.0.0.1',
        port: upstreamPort,
        method: request.method,
        path: request.url,
        headers: upstreamHeaders,
      },
      (upstreamResponse) => {
        response.statusCode = upstreamResponse.statusCode ?? 502
        response.setHeader('cache-control', 'no-store')
        const contentType = upstreamResponse.headers['content-type']
        const upstreamContentLength =
          upstreamResponse.headers['content-length']
        if (typeof contentType === 'string') {
          response.setHeader('content-type', contentType)
        }
        if (typeof upstreamContentLength === 'string') {
          response.setHeader('content-length', upstreamContentLength)
        }
        response.flushHeaders()
        upstreamResponse.on('error', () => response.destroy())
        upstreamResponse.pipe(response)
      },
    )

    let timedOut = false
    const connectTimeout = setTimeout(() => {
      timedOut = true
      upstreamRequest.destroy()
    }, connectTimeoutMs)
    upstreamRequest.on('socket', (socket) => {
      if (socket.connecting) {
        socket.once('connect', () => clearTimeout(connectTimeout))
      } else {
        clearTimeout(connectTimeout)
      }
    })
    upstreamRequest.setTimeout(upstreamIdleTimeoutMs, () => {
      timedOut = true
      upstreamRequest.destroy()
    })
    upstreamRequest.on('error', () => {
      clearTimeout(connectTimeout)
      if (bodyRejected) {
        return
      }
      if (response.headersSent) {
        response.destroy()
      } else {
        rejectRequest(
          request,
          response,
          timedOut ? 504 : 502,
          timedOut ? 'Ollama request timed out.' : 'Ollama is unavailable.',
        )
      }
    })

    let receivedBytes = 0
    request.on('data', (chunk) => {
      if (bodyRejected) {
        return
      }
      receivedBytes += chunk.length
      if (receivedBytes > maxBodyBytes) {
        bodyRejected = true
        upstreamRequest.destroy()
        rejectRequest(request, response, 413, 'Request body too large.')
        return
      }
      if (!upstreamRequest.write(chunk)) {
        request.pause()
      }
    })
    upstreamRequest.on('drain', () => request.resume())
    request.on('end', () => {
      if (request.method === 'POST' && !bodyRejected) {
        upstreamRequest.end()
      }
    })
    request.on('aborted', () => upstreamRequest.destroy())
    request.on('error', () => upstreamRequest.destroy())
    response.on('close', () => {
      if (!response.writableFinished) {
        upstreamRequest.destroy()
      }
    })
    if (request.method === 'GET') {
      upstreamRequest.end()
    }
  }
}

export function createOllamaTunnelProxy({
  secret = process.env.OLLAMA_PROXY_SECRET,
  port = DEFAULT_PROXY_PORT,
  maxBodyBytes = getIntegerSetting(
    process.env.OLLAMA_PROXY_MAX_BODY_BYTES ||
      String(DEFAULT_MAX_BODY_BYTES),
    DEFAULT_MAX_BODY_BYTES,
  ),
  requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  connectTimeoutMs = DEFAULT_CONNECT_TIMEOUT_MS,
  upstreamIdleTimeoutMs = DEFAULT_UPSTREAM_IDLE_TIMEOUT_MS,
  upstreamPort = DEFAULT_UPSTREAM_PORT,
} = {}) {
  const expectedSecret = getSecretBuffer(secret)
  if (
    !Number.isInteger(port) ||
    port < 0 ||
    port > 65535 ||
    !Number.isInteger(upstreamPort) ||
    upstreamPort < 1 ||
    upstreamPort > 65535 ||
    upstreamPort === port ||
    !Number.isInteger(maxBodyBytes) ||
    maxBodyBytes < 1 ||
    maxBodyBytes > MAX_CONFIGURED_BODY_BYTES ||
    !Number.isInteger(requestTimeoutMs) ||
    requestTimeoutMs < 1 ||
    !Number.isInteger(connectTimeoutMs) ||
    connectTimeoutMs < 1 ||
    !Number.isInteger(upstreamIdleTimeoutMs) ||
    upstreamIdleTimeoutMs < 1
  ) {
    throw new TypeError('Ollama proxy settings are invalid.')
  }

  const handleRequest = createRequestHandler({
    expectedSecret,
    maxBodyBytes,
    connectTimeoutMs,
    upstreamIdleTimeoutMs,
    upstreamPort,
  })
  const server = createServer({ maxHeaderSize: 8 * 1024 }, handleRequest)
  server.headersTimeout = DEFAULT_HEADERS_TIMEOUT_MS
  server.requestTimeout = requestTimeoutMs
  server.timeout = 0
  server.keepAliveTimeout = 5_000
  server.on('checkContinue', handleRequest)
  server.on('checkExpectation', (request, response) => {
    rejectRequest(request, response, 417, 'Expectation failed.')
  })
  server.on('clientError', (_error, socket) => {
    if (socket.writable) {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
    }
  })
  return server
}

function startOllamaTunnelProxy() {
  const port = getIntegerSetting(
    process.env.OLLAMA_PROXY_PORT,
    DEFAULT_PROXY_PORT,
  )
  const server = createOllamaTunnelProxy({ port })
  server.listen(port, '127.0.0.1', () => {
    console.info(`Ollama tunnel proxy listening on 127.0.0.1:${port}`)
  })
  server.on('error', (error) => {
    console.error('Ollama tunnel proxy failed to start.', {
      code: typeof error?.code === 'string' ? error.code : 'unknown',
    })
    if (!server.listening) {
      process.exitCode = 1
    }
  })
  return server
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === resolve(process.argv[1])
) {
  try {
    startOllamaTunnelProxy()
  } catch {
    console.error('Ollama tunnel proxy configuration is invalid.')
    process.exitCode = 1
  }
}
