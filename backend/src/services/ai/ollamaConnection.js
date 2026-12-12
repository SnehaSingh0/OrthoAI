const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1'])
const OLLAMA_PROXY_SECRET_PATTERN = /^[A-Fa-f0-9]{64}$/
const OLLAMA_API_PATHS = new Set([
  '/api/tags',
  '/api/chat',
  '/api/show',
  '/api/embed',
])

function configurationError() {
  const error = new TypeError(
    'Use a loopback Ollama URL or an HTTPS remote endpoint with proxy authentication.',
  )
  error.code = 'OLLAMA_CONFIGURATION_INVALID'
  return error
}

export function createOllamaRequest(baseUrl, path, getProxySecret, options) {
  if (typeof baseUrl !== 'string' || !baseUrl.trim() || !OLLAMA_API_PATHS.has(path)) {
    throw configurationError()
  }

  let url
  try {
    url = new URL(baseUrl)
  } catch {
    throw configurationError()
  }

  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  const isLoopback = LOOPBACK_HOSTNAMES.has(hostname)
  const isValidBasePath = url.pathname === '' || url.pathname === '/'
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !isValidBasePath ||
    (isLoopback
      ? !['http:', 'https:'].includes(url.protocol)
      : url.protocol !== 'https:')
  ) {
    throw configurationError()
  }

  const requestOptions = {
    ...options,
    headers: { ...options.headers },
  }
  if (!isLoopback) {
    const secret =
      typeof getProxySecret === 'function' ? getProxySecret() : ''
    if (
      typeof secret !== 'string' ||
      !OLLAMA_PROXY_SECRET_PATTERN.test(secret.trim())
    ) {
      throw configurationError()
    }
    requestOptions.headers.authorization = `Bearer ${secret.trim()}`
    requestOptions.redirect = 'error'
  }

  return {
    url: `${url.origin}${path}`,
    options: requestOptions,
  }
}
