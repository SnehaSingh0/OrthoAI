import assert from 'node:assert/strict'
import test from 'node:test'
import { createUserRepository } from '../src/repositories/userRepository.js'

const user = {
  user_id: 'a0a80123-4567-489a-9abc-1234567890ab',
  name: 'Sneha',
  email: 'sneha@example.com',
  created_at: new Date('2026-11-28T10:00:00Z'),
}

test('looks up a user by ID without selecting password_hash', async () => {
  let receivedQuery
  const repository = createUserRepository({
    async query(sql, values) {
      receivedQuery = { sql, values }
      return { rows: [user] }
    },
  })

  const result = await repository.findById(user.user_id)

  assert.equal(result, user)
  assert.match(receivedQuery.sql, /WHERE user_id = \$1/)
  assert.match(receivedQuery.sql, /SELECT user_id, name, email, created_at/)
  assert.doesNotMatch(receivedQuery.sql, /password_hash/)
  assert.deepEqual(receivedQuery.values, [user.user_id])
})

test('looks up users by email with parameterized SQL', async () => {
  let receivedQuery
  const repository = createUserRepository({
    async query(sql, values) {
      receivedQuery = { sql, values }
      return { rows: [user] }
    },
  })

  const result = await repository.findByEmail(user.email)

  assert.equal(result, user)
  assert.match(receivedQuery.sql, /WHERE lower\(email\) = \$1/)
  assert.deepEqual(receivedQuery.values, [user.email])
})

test('looks up users by normalized email with parameterized SQL', async () => {
  let receivedQuery
  const repository = createUserRepository({
    async query(sql, values) {
      receivedQuery = { sql, values }
      return { rows: [user] }
    },
  })

  const result = await repository.findByEmail(user.email)

  assert.equal(result, user)
  assert.match(receivedQuery.sql, /WHERE lower\(email\) = \$1/)
  assert.deepEqual(receivedQuery.values, [user.email])
})

test('inserts a user with parameterized values and returns only safe columns', async () => {
  let receivedQuery
  const repository = createUserRepository({
    async query(sql, values) {
      receivedQuery = { sql, values }
      return { rows: [user] }
    },
  })

  const result = await repository.createUser({
    name: user.name,
    email: user.email,
    passwordHash: 'argon2id-test-hash',
  })

  assert.deepEqual(result, user)
  assert.match(receivedQuery.sql, /INSERT INTO users \(name, email, password_hash\)/)
  assert.match(receivedQuery.sql, /VALUES \(\$1, \$2, \$3\)/)
  assert.match(receivedQuery.sql, /RETURNING user_id, name, email, created_at/)
  assert.deepEqual(receivedQuery.values, [
    user.name,
    user.email,
    'argon2id-test-hash',
  ])
})

test('maps the case-insensitive email unique-index conflict to a duplicate result', async () => {
  const repository = createUserRepository({
    async query() {
      throw Object.assign(new Error('duplicate key detail'), {
        code: '23505',
        constraint: 'users_email_case_insensitive_uidx',
      })
    },
  })

  const result = await repository.createUser({
    name: user.name,
    email: user.email,
    passwordHash: 'argon2id-test-hash',
  })

  assert.equal(result, null)
})

test('rethrows unrelated database errors for safe handling by the controller', async () => {
  const databaseError = Object.assign(new Error('database unavailable'), {
    code: '08006',
  })
  const repository = createUserRepository({
    async query() {
      throw databaseError
    },
  })

  await assert.rejects(
    repository.createUser({
      name: user.name,
      email: user.email,
      passwordHash: 'argon2id-test-hash',
    }),
    (error) => error === databaseError,
  )
})
