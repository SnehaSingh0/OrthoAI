import 'dotenv/config'

const requiredVariables = [
  'PGHOST',
  'PGPORT',
  'PGDATABASE',
  'PGUSER',
  'PGPASSWORD',
]
const missingVariables = requiredVariables.filter(
  (variable) => !process.env[variable],
)

if (missingVariables.length > 0) {
  console.error(
    `Database connection test not run. Set these environment variables: ${missingVariables.join(', ')}.`,
  )
  process.exitCode = 1
} else if (!Number.isInteger(Number(process.env.PGPORT))) {
  console.error('Database connection test not run. PGPORT must be a number.')
  process.exitCode = 1
} else {
  const { default: pool } = await import('../src/db/pool.js')

  try {
    const result = await pool.query('SELECT NOW()')
    console.log(`Database connection successful. Server time: ${result.rows[0].now}`)
  } catch (error) {
    console.error('Database connection failed. Check the PostgreSQL settings.')
    if (error?.code) {
      console.error(`Database error code: ${error.code}`)
    }
    process.exitCode = 1
  } finally {
    await pool.end()
  }
}
