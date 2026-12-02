import { useEffect, useState } from 'react'

function AuthPanel({
  mode,
  isSubmitting,
  error,
  onClose,
  onModeChange,
  onSubmit,
}) {
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [validationError, setValidationError] = useState('')
  const isRegistering = mode === 'register'

  useEffect(() => {
    function handleEscape(event) {
      if (event.key === 'Escape' && !isSubmitting) {
        onClose()
      }
    }

    window.addEventListener('keydown', handleEscape)
    return () => window.removeEventListener('keydown', handleEscape)
  }, [isSubmitting, onClose])

  function handleModeChange(nextMode) {
    setValidationError('')
    onModeChange(nextMode)
  }

  function handleSubmit(event) {
    event.preventDefault()
    setValidationError('')

    if (!email.trim() || !password) {
      setValidationError('Enter your email and password to continue.')
      return
    }

    if (isRegistering) {
      if (!name.trim()) {
        setValidationError('Enter your name to create an account.')
        return
      }
      const passwordLength = Array.from(password).length
      if (passwordLength < 8 || passwordLength > 128) {
        setValidationError('Password must be between 8 and 128 characters.')
        return
      }
      if (password !== confirmPassword) {
        setValidationError('The passwords do not match.')
        return
      }
    }

    void onSubmit({
      mode,
      name: name.trim(),
      email: email.trim(),
      password,
    })
  }

  return (
    <div
      className="auth-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !isSubmitting) {
          onClose()
        }
      }}
    >
      <section
        className="auth-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="auth-panel-title"
      >
        <button
          className="auth-panel__close"
          type="button"
          aria-label="Close"
          disabled={isSubmitting}
          onClick={onClose}
        >
          ×
        </button>
        <p className="eyebrow">{isRegistering ? 'JOIN ORTHOAI' : 'WELCOME BACK'}</p>
        <h2 id="auth-panel-title">
          {isRegistering ? 'Create your account' : 'Log in to OrthoAI'}
        </h2>
        <p className="auth-panel__description">
          {isRegistering
            ? 'Save your conversations and continue them across visits.'
            : 'Access your saved conversations securely.'}
        </p>

        <form className="auth-form" onSubmit={handleSubmit} noValidate>
          {isRegistering && (
            <label>
              Name
              <input
                autoComplete="name"
                onChange={(event) => setName(event.target.value)}
                value={name}
                disabled={isSubmitting}
              />
            </label>
          )}
          <label>
            Email
            <input
              autoComplete="email"
              type="email"
              maxLength={254}
              onChange={(event) => setEmail(event.target.value)}
              value={email}
              disabled={isSubmitting}
            />
          </label>
          <label>
            Password
            <input
              autoComplete={isRegistering ? 'new-password' : 'current-password'}
              type="password"
              onChange={(event) => setPassword(event.target.value)}
              value={password}
              disabled={isSubmitting}
            />
          </label>
          {isRegistering && (
            <label>
              Confirm password
              <input
                autoComplete="new-password"
                type="password"
                onChange={(event) => setConfirmPassword(event.target.value)}
                value={confirmPassword}
                disabled={isSubmitting}
              />
            </label>
          )}

          {(validationError || error) && (
            <p className="auth-form__error" role="alert">
              {validationError || error}
            </p>
          )}

          <button
            className="auth-form__submit"
            disabled={isSubmitting}
            type="submit"
          >
            {isSubmitting
              ? 'Please wait...'
              : isRegistering
                ? 'Create account'
                : 'Log in'}
          </button>
        </form>

        <p className="auth-panel__switch">
          {isRegistering ? 'Already have an account?' : 'New to OrthoAI?'}{' '}
          <button
            type="button"
            disabled={isSubmitting}
            onClick={() =>
              handleModeChange(isRegistering ? 'login' : 'register')
            }
          >
            {isRegistering ? 'Log in' : 'Create an account'}
          </button>
        </p>
      </section>
    </div>
  )
}

export default AuthPanel
