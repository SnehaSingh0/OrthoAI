import { csrfSync } from 'csrf-sync'

const csrf = csrfSync({
  errorConfig: {
    statusCode: 403,
    message: 'CSRF token is missing or invalid.',
    code: 'EBADCSRFTOKEN',
  },
})

export const generateCsrfToken = csrf.generateToken

export function requireCsrfToken(request, response, next) {
  return csrf.csrfSynchronisedProtection(request, response, (error) => {
    if (error?.code === 'EBADCSRFTOKEN') {
      return response.status(403).json({
        error: 'CSRF token is missing or invalid.',
      })
    }

    if (error) {
      return next(error)
    }

    return next()
  })
}
