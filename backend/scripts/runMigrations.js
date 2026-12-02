import 'dotenv/config'
import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import pool from '../src/db/pool.js'

const migrationsDirectory = fileURLToPath(
  new URL('../migrations/', import.meta.url),
)
const MIGRATION_LOCK_CLASS_ID = 1330794056
const MIGRATION_LOCK_OBJECT_ID = 1296648770

let client

async function runTransaction(client, operation) {
  await client.query('BEGIN')

  try {
    await client.query('SELECT pg_advisory_xact_lock($1, $2)', [
      MIGRATION_LOCK_CLASS_ID,
      MIGRATION_LOCK_OBJECT_ID,
    ])
    await operation()
    await client.query('COMMIT')
  } catch (error) {
    try {
      await client.query('ROLLBACK')
    } catch (rollbackError) {
      console.error('Failed to roll back the transaction.')
      console.error(
        rollbackError instanceof Error
          ? rollbackError.message
          : String(rollbackError),
      )
    }
    throw error
  }
}

try {
  client = await pool.connect()

  await runTransaction(client, async () => {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        migration_name text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `)
  })

  const migrationFiles = (await readdir(migrationsDirectory))
    .filter((filename) => filename.endsWith('.sql'))
    .sort((left, right) => left.localeCompare(right))

  if (migrationFiles.length === 0) {
    console.log('No SQL migration files found.')
  }

  for (const migrationName of migrationFiles) {
    const migrationPath = fileURLToPath(
      new URL(`../migrations/${migrationName}`, import.meta.url),
    )
    const sql = await readFile(migrationPath, 'utf8')
    const checksum = createHash('sha256').update(sql).digest('hex')

    await runTransaction(client, async () => {
      const existing = await client.query(
        'SELECT checksum FROM schema_migrations WHERE migration_name = $1',
        [migrationName],
      )

      if (existing.rows.length > 0) {
        if (existing.rows[0].checksum !== checksum) {
          throw new Error(
            `Checksum mismatch for applied migration "${migrationName}". The migration file may not be modified after it is applied.`,
          )
        }

        console.log(`Skipped ${migrationName}: already applied.`)
        return
      }

      await client.query(sql)
      await client.query(
        `
          INSERT INTO schema_migrations (migration_name, checksum)
          VALUES ($1, $2)
        `,
        [migrationName, checksum],
      )
      console.log(`Applied ${migrationName}.`)
    })
  }

  console.log('Database migrations completed successfully.')
} catch (error) {
  console.error('Database migration failed.')
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
} finally {
  if (client) {
    client.release()
  }
  await pool.end()
}
