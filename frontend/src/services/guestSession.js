export const GUEST_SESSION_STORAGE_KEY = 'orthoai.guestSessionId'

export function getOrCreateGuestSessionId(
  storage = window.localStorage,
  cryptoApi = window.crypto,
) {
  const existingGuestSessionId = storage.getItem(GUEST_SESSION_STORAGE_KEY)
  if (existingGuestSessionId) {
    return existingGuestSessionId
  }

  const guestSessionId = cryptoApi.randomUUID()
  storage.setItem(GUEST_SESSION_STORAGE_KEY, guestSessionId)
  return guestSessionId
}
