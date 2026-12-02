import argon2 from 'argon2'
import validator from 'validator'
import userRepository from '../repositories/userRepository.js'

const MIN_PASSWORD_LENGTH = 8
const MAX_PASSWORD_LENGTH = 128

export class RegistrationValidationError extends Error {}
export class DuplicateEmailError extends Error {}
export class InvalidCredentialsError extends Error {}

function validateRegistration({ name, email, password } = {}) {
  if (
    typeof name !== 'string' ||
    typeof email !== 'string' ||
    typeof password !== 'string'
  ) {
    throw new RegistrationValidationError(
      'Name, email, and password are required.',
    )
  }

  const normalizedName = name.trim()
  const normalizedEmail = email.trim().toLowerCase()

  if (!normalizedName) {
    throw new RegistrationValidationError('Name cannot be blank.')
  }

  if (
    normalizedEmail.length > 254 ||
    !validator.isEmail(normalizedEmail)
  ) {
    throw new RegistrationValidationError('Email address must be valid.')
  }

  const passwordLength = Array.from(password).length
  if (
    passwordLength < MIN_PASSWORD_LENGTH ||
    passwordLength > MAX_PASSWORD_LENGTH
  ) {
    throw new RegistrationValidationError(
      `Password must be between ${MIN_PASSWORD_LENGTH} and ${MAX_PASSWORD_LENGTH} characters.`,
    )
  }

  return { name: normalizedName, email: normalizedEmail, password }
}

export function createAuthService({
  repository = userRepository,
  hashPassword = (password, options) => argon2.hash(password, options),
  verifyPassword = (passwordHash, password) =>
    argon2.verify(passwordHash, password),
} = {}) {
  return {
    async getUserById(userId) {
      if (typeof userId !== 'string' || !validator.isUUID(userId)) {
        return null
      }

      const user = await repository.findById(userId)
      if (!user) {
        return null
      }

      return {
        user_id: user.user_id,
        name: user.name,
        email: user.email,
        created_at: user.created_at,
      }
    },

    async register(registration) {
      const { name, email, password } = validateRegistration(registration)
      const passwordHash = await hashPassword(password, {
        type: argon2.argon2id,
      })
      const user = await repository.createUser({ name, email, passwordHash })

      if (!user) {
        throw new DuplicateEmailError(
          'An account with this email already exists.',
        )
      }

      return {
        user_id: user.user_id,
        name: user.name,
        email: user.email,
        created_at: user.created_at,
      }
    },

    async login({ email, password } = {}) {
      if (typeof email !== 'string' || typeof password !== 'string') {
        throw new InvalidCredentialsError()
      }

      const normalizedEmail = email.trim().toLowerCase()
      if (
        normalizedEmail.length > 254 ||
        !validator.isEmail(normalizedEmail) ||
        !password
      ) {
        throw new InvalidCredentialsError()
      }

      const user = await repository.findByEmail(normalizedEmail)
      if (
        !user ||
        !(await verifyPassword(user.password_hash, password))
      ) {
        throw new InvalidCredentialsError()
      }

      return {
        user_id: user.user_id,
        name: user.name,
        email: user.email,
        created_at: user.created_at,
      }
    },
  }
}

export default createAuthService()
