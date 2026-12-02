import assert from 'node:assert/strict'
import test from 'node:test'
import { getPostgresPoolConfig } from '../src/db/pool.js'

test('configures PostgreSQL TLS with certificate verification when requested', () => {
  const config = getPostgresPoolConfig({
    PGHOST: 'db.example.test',
    PGPORT: '5432',
    PGDATABASE: 'orthoai',
    PGUSER: 'app',
    PGPASSWORD: 'test-password',
    PGSSLMODE: 'verify-full',
  })

  assert.deepEqual(config, {
    host: 'db.example.test',
    port: 5432,
    database: 'orthoai',
    user: 'app',
    password: 'test-password',
    max: 5,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 10000,
    ssl: { rejectUnauthorized: true },
  })
})

test('uses Neon pooled DATABASE_URL with TLS and a small shared connection pool', () => {
  const config = getPostgresPoolConfig({
    DATABASE_URL: 'postgresql://ep-example-pooler.neon.tech/orthoai',
  })

  assert.deepEqual(config, {
    connectionString: 'postgresql://ep-example-pooler.neon.tech/orthoai',
    max: 5,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 10000,
    ssl: { rejectUnauthorized: true },
  })
})

test('keeps local PostgreSQL TLS disabled by default and rejects unknown modes', () => {
  assert.deepEqual(
    getPostgresPoolConfig({ PGHOST: 'localhost' }),
    {
      host: 'localhost',
      port: undefined,
      database: undefined,
      user: undefined,
      password: undefined,
      max: 5,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 10000,
    },
  )
  assert.throws(
    () => getPostgresPoolConfig({ PGSSLMODE: 'allow-insecure' }),
    /PGSSLMODE must be set/,
  )
})
