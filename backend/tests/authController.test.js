import assert from 'node:assert/strict'
import test from 'node:test'
import argon2 from 'argon2'
import { createAuthController } from '../src/controllers/authController.js'
import { createAuthService } from '../src/services/authService.js'

const createdUser = {
  user_id: 'a0a80123-4567-489a-9abc-1234567890ab',
  name: 'Sneha',
  email: 'sneha@example.com',
  created_at: new Date('2026-11-28T10:00:00Z'),
}
const originalPassword = 'ExamplePassword123!'

function createResponse() {
  return {
    statusCode: undefined,
    body: undefined,
    status(statusCode) {
      this.statusCode = statusCode
      return this
    },
    json(body) {
      this.body = body
      return this
    },
  }
}

function createController({
  createUser = async () => ({ ...createdUser }),
  hashPassword = async () => 'argon2id-test-hash',
} = {}) {
  const repositoryCalls = []
  const hashCalls = []
  const service = createAuthService({
    repository: {
      async createUser(values) {
        repositoryCalls.push(values)
        return createUser(values)
      },
    },
    async hashPassword(password, options) {
      hashCalls.push({ password, options })
      return hashPassword(password, options)
    },
  })

  return {
    controller: createAuthController({ service }),
    repositoryCalls,
    hashCalls,
  }
}

test('registers a user with a normalized email and stores only an Argon2id hash', async () => {
  const { controller, repositoryCalls, hashCalls } = createController({
    createUser: async (values) => ({
      ...createdUser,
      name: values.name,
      email: values.email,
      password_hash: values.passwordHash,
    }),
  })
  const response = createResponse()

  await controller.registerUser(
    {
      body: {
        name: '  Sneha  ',
        email: ' SNEHA@Example.COM ',
        password: originalPassword,
      },
    },
    response,
  )

  assert.equal(response.statusCode, 201)
  assert.deepEqual(response.body, { user: createdUser })
  assert.deepEqual(repositoryCalls, [
    {
      name: 'Sneha',
      email: 'sneha@example.com',
      passwordHash: 'argon2id-test-hash',
    },
  ])
  assert.equal(hashCalls[0].password, originalPassword)
  assert.equal(hashCalls[0].options.type, argon2.argon2id)
  assert.doesNotMatch(
    JSON.stringify(response.body),
    /password|argon2id-test-hash/i,
  )
})

test('accepts valid email addresses', async (t) => {
  for (const email of [
    'sneha@example.com',
    'sneha.patel+ortho@example.co.uk',
  ]) {
    await t.test(email, async () => {
      const { controller } = createController()
      const response = createResponse()

      await controller.registerUser(
        {
          body: {
            name: 'Sneha',
            email,
            password: originalPassword,
          },
        },
        response,
      )

      assert.equal(response.statusCode, 201)
    })
  }
})

test('rejects missing registration fields before hashing or database access', async (t) => {
  const requests = [
    {
      name: 'missing name',
      body: { email: 'sneha@example.com', password: originalPassword },
    },
    { name: 'missing email', body: { name: 'Sneha', password: originalPassword } },
    { name: 'missing password', body: { name: 'Sneha', email: 'sneha@example.com' } },
  ]

  for (const { name, body } of requests) {
    await t.test(name, async () => {
      const { controller, repositoryCalls, hashCalls } = createController()
      const response = createResponse()

      await controller.registerUser({ body }, response)

      assert.equal(response.statusCode, 400)
      assert.equal(repositoryCalls.length, 0)
      assert.equal(hashCalls.length, 0)
    })
  }
})

test('rejects blank names, invalid emails, and passwords outside the length limits', async (t) => {
  const requests = [
    {
      name: 'blank name',
      body: { name: '  ', email: 'sneha@example.com', password: originalPassword },
    },
    {
      name: 'invalid email',
      body: { name: 'Sneha', email: 'not-an-email', password: originalPassword },
    },
    {
      name: 'malformed domain',
      body: {
        name: 'Sneha',
        email: 'sneha@example..com',
        password: originalPassword,
      },
    },
    {
      name: 'angle brackets in local part',
      body: {
        name: 'Sneha',
        email: '<sneha>@example.com',
        password: originalPassword,
      },
    },
    {
      name: 'blank email',
      body: { name: 'Sneha', email: '  ', password: originalPassword },
    },
    {
      name: 'short password',
      body: { name: 'Sneha', email: 'sneha@example.com', password: 'short7!' },
    },
    {
      name: 'overlong password',
      body: { name: 'Sneha', email: 'sneha@example.com', password: 'a'.repeat(129) },
    },
  ]

  for (const { name, body } of requests) {
    await t.test(name, async () => {
      const { controller, repositoryCalls, hashCalls } = createController()
      const response = createResponse()

      await controller.registerUser({ body }, response)

      assert.equal(response.statusCode, 400)
      assert.equal(repositoryCalls.length, 0)
      assert.equal(hashCalls.length, 0)
    })
  }
})

test('returns conflict for duplicate emails, including case-insensitive duplicates', async () => {
  const storedEmails = new Set()
  const { controller } = createController({
    createUser: async (values) => {
      if (storedEmails.has(values.email)) {
        return null
      }
      storedEmails.add(values.email)
      return { ...createdUser, email: values.email }
    },
  })
  const firstResponse = createResponse()
  const duplicateResponse = createResponse()

  await controller.registerUser(
    {
      body: {
        name: 'Sneha',
        email: 'Sneha@Example.com',
        password: originalPassword,
      },
    },
    firstResponse,
  )
  await controller.registerUser(
    {
      body: {
        name: 'Sneha',
        email: '  SNEHA@example.COM ',
        password: originalPassword,
      },
    },
    duplicateResponse,
  )

  assert.equal(firstResponse.statusCode, 201)
  assert.equal(duplicateResponse.statusCode, 409)
  assert.deepEqual(duplicateResponse.body, {
    error: 'An account with this email already exists.',
  })
})

test('returns a generic error when registration fails unexpectedly', async () => {
  const { controller } = createController({
    createUser: async () => {
      throw new Error('sensitive database detail')
    },
  })
  const response = createResponse()
  const originalConsoleError = console.error
  console.error = () => {}

  try {
    await controller.registerUser(
      {
        body: {
          name: 'Sneha',
          email: 'sneha@example.com',
          password: originalPassword,
        },
      },
      response,
    )
  } finally {
    console.error = originalConsoleError
  }

  assert.equal(response.statusCode, 500)
  assert.deepEqual(response.body, {
    error: 'OrthoAI could not create your account. Please try again.',
  })
  assert.doesNotMatch(JSON.stringify(response.body), /sensitive database detail/)
})
