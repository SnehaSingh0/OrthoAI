import { Pool } from 'pg'

export const POSTGRES_POOL_MAX = 5
export const POSTGRES_IDLE_TIMEOUT_MS = 10000
export const POSTGRES_CONNECTION_TIMEOUT_MS = 10000

export function getPostgresPoolConfig(environment = process.env) {
  const connectionString = environment.DATABASE_URL?.trim()
  const sslMode =
    environment.PGSSLMODE?.trim().toLowerCase() ||
    (connectionString ? 'require' : 'disable')
  if (!['disable', 'require', 'verify-full'].includes(sslMode)) {
    throw new Error(
      'PGSSLMODE must be set to disable, require, or verify-full.',
    )
  }

  return {
    ...(connectionString
      ? { connectionString }
      : {
          host: environment.PGHOST,
          port: environment.PGPORT ? Number(environment.PGPORT) : undefined,
          database: environment.PGDATABASE,
          user: environment.PGUSER,
          password: environment.PGPASSWORD,
        }),
    max: POSTGRES_POOL_MAX,
    idleTimeoutMillis: POSTGRES_IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: POSTGRES_CONNECTION_TIMEOUT_MS,
    ...(sslMode === 'disable'
      ? {}
      : { ssl: { rejectUnauthorized: true } }),
  }
}

const pool = new Pool(getPostgresPoolConfig())

pool.on('error', (error) => {
  console.error('Unexpected idle PostgreSQL client error.', {
    code: typeof error?.code === 'string' ? error.code : 'unknown',
  })
})

export default pool
