import connectPgSimple from 'connect-pg-simple'
import session from 'express-session'
import pool from '../db/pool.js'

const PgSessionStore = connectPgSimple(session)

export const SESSION_TABLE_NAME = 'orthoai_sessions'
export const SESSION_COOKIE_NAME = 'orthoai.sid'
export const SESSION_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000

export function getSessionCookieOptions({
  isProduction =
    process.env.NODE_ENV === 'production' || process.env.RENDER === 'true',
} = {}) {
  return {
    httpOnly: true,
    sameSite: isProduction ? 'none' : 'lax',
    secure: isProduction,
    path: '/',
  }
}

export function getSessionOptions({
  secret = process.env.SESSION_SECRET,
  isProduction =
    process.env.NODE_ENV === 'production' || process.env.RENDER === 'true',
} = {}) {
  if (typeof secret !== 'string' || !secret.trim()) {
    throw new Error(
      'SESSION_SECRET must be set to a non-empty value before starting the backend.',
    )
  }

  return {
    name: SESSION_COOKIE_NAME,
    secret,
    resave: false,
    saveUninitialized: false,
    cookie: {
      ...getSessionCookieOptions({ isProduction }),
      maxAge: SESSION_MAX_AGE_MS,
    },
  }
}

export function createPostgresSessionStore(sessionPool = pool) {
  return new PgSessionStore({
    pool: sessionPool,
    tableName: SESSION_TABLE_NAME,
    createTableIfMissing: false,
    ttl: SESSION_MAX_AGE_MS / 1000,
  })
}

export function createSessionMiddleware({
  secret,
  isProduction,
  sessionPool = pool,
} = {}) {
  return session({
    ...getSessionOptions({ secret, isProduction }),
    store: createPostgresSessionStore(sessionPool),
  })
}
