export function createInitialAuthState() {
  return {
    status: 'checking',
    user: null,
  }
}

export function authReducer(state, action) {
  switch (action.type) {
    case 'session-restored':
    case 'signed-in':
      return {
        status: action.user ? 'authenticated' : 'guest',
        user: action.user,
      }
    case 'signed-out':
    case 'session-expired':
      return {
        status: 'guest',
        user: null,
      }
    default:
      return state
  }
}
