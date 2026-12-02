import pool from '../db/pool.js'

const EMAIL_UNIQUE_CONSTRAINT = 'users_email_case_insensitive_uidx'

export function createUserRepository(database = pool) {
  return {
    async findById(userId) {
      const result = await database.query(
        `
          SELECT user_id, name, email, created_at
          FROM users
          WHERE user_id = $1
          LIMIT 1
        `,
        [userId],
      )

      return result.rows[0] ?? null
    },

    async findByEmail(email) {
      const result = await database.query(
        `
          SELECT user_id, name, email, password_hash, created_at
          FROM users
          WHERE lower(email) = $1
          LIMIT 1
        `,
        [email],
      )

      return result.rows[0] ?? null
    },

    async createUser({ name, email, passwordHash }) {
      try {
        const result = await database.query(
          `
            INSERT INTO users (name, email, password_hash)
            VALUES ($1, $2, $3)
            RETURNING user_id, name, email, created_at
          `,
          [name, email, passwordHash],
        )

        if (!result.rows[0]) {
          throw new Error('User registration did not return a created user.')
        }

        return result.rows[0]
      } catch (error) {
        if (
          error?.code === '23505' &&
          error?.constraint === EMAIL_UNIQUE_CONSTRAINT
        ) {
          return null
        }

        throw error
      }
    },
  }
}

export default createUserRepository()
