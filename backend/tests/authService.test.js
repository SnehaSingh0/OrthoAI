import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createAuthService,
  InvalidCredentialsError,
} from '../src/services/authService.js'

const userRecord = {
  user_id: 'a0a80123-4567-489a-9abc-1234567890ab',
  name: 'Sneha',
  email: 'sneha@example.com',
  password_hash: '$argon2id$test-hash',
  created_at: new Date('2026-11-28T10:00:00Z'),
}
const credentials = {
  email: '  SNEHA@Example.COM ',
  password: 'ExamplePassword123!',
}

test('retrieves a user by ID and returns only safe details', async () => {
  let queriedUserId
  const service = createAuthService({
    repository: {
      async findById(userId) {
        queriedUserId = userId
        return userRecord
      },
    },
  })

  const user = await service.getUserById(userRecord.user_id)

  assert.equal(queriedUserId, userRecord.user_id)
  assert.deepEqual(user, {
    user_id: userRecord.user_id,
    name: userRecord.name,
    email: userRecord.email,
    created_at: userRecord.created_at,
  })
  assert.equal('password_hash' in user, false)
})

test('returns null for invalid or unknown user IDs', async (t) => {
  let repositoryCalls = 0
  const service = createAuthService({
    repository: {
      async findById() {
        repositoryCalls += 1
        return null
      },
    },
  })

  await t.test('invalid ID', async () => {
    assert.equal(await service.getUserById('not-a-uuid'), null)
    assert.equal(repositoryCalls, 0)
  })
  await t.test('unknown ID', async () => {
    assert.equal(await service.getUserById(userRecord.user_id), null)
    assert.equal(repositoryCalls, 1)
  })
})

test('looks up normalized email and returns only safe user details on login', async () => {
  let lookedUpEmail
  let verifiedCredentials
  const service = createAuthService({
    repository: {
      async findByEmail(email) {
        lookedUpEmail = email
        return userRecord
      },
    },
    async verifyPassword(passwordHash, password) {
      verifiedCredentials = { passwordHash, password }
      return true
    },
  })

  const user = await service.login(credentials)

  assert.equal(lookedUpEmail, 'sneha@example.com')
  assert.deepEqual(verifiedCredentials, {
    passwordHash: userRecord.password_hash,
    password: credentials.password,
  })
  assert.deepEqual(user, {
    user_id: userRecord.user_id,
    name: userRecord.name,
    email: userRecord.email,
    created_at: userRecord.created_at,
  })
  assert.equal('password_hash' in user, false)
})

test('returns the same invalid-credentials error for unknown email and wrong password', async (t) => {
  const cases = [
    {
      name: 'unknown email',
      findByEmail: async () => null,
      verifyPassword: async () => {
        assert.fail('Password verification should not run for an unknown user.')
      },
    },
    {
      name: 'incorrect password',
      findByEmail: async () => userRecord,
      verifyPassword: async () => false,
    },
  ]

  for (const testCase of cases) {
    await t.test(testCase.name, async () => {
      const service = createAuthService({
        repository: { findByEmail: testCase.findByEmail },
        verifyPassword: testCase.verifyPassword,
      })

      await assert.rejects(
        service.login(credentials),
        InvalidCredentialsError,
      )
    })
  }
})
