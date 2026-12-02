const apiBaseUrl = import.meta.env?.VITE_API_BASE_URL

function createRequestError(message, status) {
  const error = new Error(message)
  error.status = status
  return error
}

function getSafeUser(data) {
  const user = data?.user
  if (
    !user ||
    typeof user.user_id !== 'string' ||
    typeof user.name !== 'string' ||
    typeof user.email !== 'string'
  ) {
    throw new Error('OrthoAI returned an unexpected response. Please try again.')
  }

  return {
    user_id: user.user_id,
    name: user.name,
    email: user.email,
    created_at: user.created_at,
  }
}

export function createAuthApi({
  baseUrl = apiBaseUrl,
  fetchRequest = fetch,
} = {}) {
  let currentUserRequest

  async function request(path, options = {}) {
    if (!baseUrl) {
      throw new Error('OrthoAI is unavailable because its server address is not configured.')
    }

    let response
    try {
      response = await fetchRequest(
        `${baseUrl.replace(/\/+$/, '')}${path}`,
        {
          ...options,
          credentials: 'include',
        },
      )
    } catch {
      throw new Error("Couldn't reach OrthoAI. Check your connection and try again.")
    }

    const data = await response.json().catch(() => null)
    if (!response.ok) {
      const message =
        typeof data?.error === 'string'
          ? data.error
          : 'OrthoAI could not complete that request. Please try again.'
      throw createRequestError(message, response.status)
    }

    return data
  }

  async function fetchCsrfToken() {
    const data = await request('/api/auth/csrf', { method: 'GET' })
    if (typeof data?.csrfToken !== 'string' || !data.csrfToken) {
      throw new Error('OrthoAI could not prepare a secure request. Please try again.')
    }
    return data.csrfToken
  }

  async function protectedPost(path, body) {
    const csrfToken = await fetchCsrfToken()
    return request(path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': csrfToken,
      },
      body: JSON.stringify(body),
    })
  }

  async function getCurrentUser() {
    if (!currentUserRequest) {
      currentUserRequest = request('/api/auth/me', { method: 'GET' })
        .then((data) => {
          if (data?.user === null) {
            return null
          }
          return getSafeUser(data)
        })
        .finally(() => {
          currentUserRequest = undefined
        })
    }
    return currentUserRequest
  }

  return {
    fetchCsrfToken,

    async register({ name, email, password }) {
      const data = await protectedPost('/api/auth/register', {
        name,
        email,
        password,
      })
      return getSafeUser(data)
    },

    async login({ email, password }) {
      const data = await protectedPost('/api/auth/login', { email, password })
      const user = getSafeUser(data)

      // Login regenerates the session, so any later protected request needs a
      // token issued for the new session.
      let csrfTokenRefreshed = false
      try {
        await fetchCsrfToken()
        csrfTokenRefreshed = true
      } catch {
        // The next protected operation retries token retrieval and reports any
        // failure to the user (for example, when claiming guest history).
      }

      return { user, csrfTokenRefreshed }
    },

    async logout() {
      return protectedPost('/api/auth/logout', {})
    },

    async getCurrentUser() {
      return getCurrentUser()
    },

    async claimGuestConversations(guestSessionId) {
      const data = await protectedPost('/api/conversations/claim', {
        guestSessionId,
      })
      if (!Number.isInteger(data?.transferredCount) || data.transferredCount < 0) {
        throw new Error('OrthoAI returned an unexpected response. Please try again.')
      }
      return data.transferredCount
    },
  }
}

export const authApi = createAuthApi()
