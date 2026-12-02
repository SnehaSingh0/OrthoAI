export const GUEST_TRANSFER_ERROR =
  "We couldn't transfer your guest conversations. They are still saved and can be transferred by trying again."

export class AccountCreatedSignInError extends Error {
  constructor() {
    super('Your account was created, but we could not sign you in. Please log in.')
    this.name = 'AccountCreatedSignInError'
  }
}

async function finishAuthentication({ api, user, guestSessionId }) {
  try {
    const transferredCount =
      await api.claimGuestConversations(guestSessionId)
    return { user, transferredCount, transferError: '' }
  } catch {
    return {
      user,
      transferredCount: 0,
      transferError: GUEST_TRANSFER_ERROR,
    }
  }
}

export async function loginAndClaimGuestHistory({
  api,
  email,
  password,
  guestSessionId,
}) {
  const { user } = await api.login({ email, password })
  return finishAuthentication({ api, user, guestSessionId })
}

export async function registerAndClaimGuestHistory({
  api,
  name,
  email,
  password,
  guestSessionId,
}) {
  await api.register({ name, email, password })

  let user
  try {
    const loginResult = await api.login({ email, password })
    user = loginResult.user
  } catch {
    throw new AccountCreatedSignInError()
  }

  return finishAuthentication({ api, user, guestSessionId })
}
