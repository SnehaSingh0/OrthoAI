function getSpeechRecognitionConstructor(scope) {
  return scope?.SpeechRecognition ?? scope?.webkitSpeechRecognition
}

export function isSpeechRecognitionSupported(scope = globalThis) {
  return typeof getSpeechRecognitionConstructor(scope) === 'function'
}

export function appendTranscript(currentMessage, transcript) {
  const current = typeof currentMessage === 'string' ? currentMessage : ''
  const recognized = typeof transcript === 'string' ? transcript.trim() : ''
  if (!recognized) {
    return current
  }
  return `${current.trimEnd()}${current.trim() ? ' ' : ''}${recognized}`
}

export function getRecognitionEndStatus(currentStatus, transcriptReceived) {
  if (
    currentStatus.startsWith('Stopping') ||
    currentStatus.startsWith('Finalizing')
  ) {
    return transcriptReceived
      ? 'Transcript ready. Review or edit it before sending.'
      : 'No speech detected. Try again or type your message.'
  }
  if (!currentStatus) {
    return transcriptReceived
      ? 'Transcript ready. Review or edit it before sending.'
      : 'No speech detected. Try again or type your message.'
  }
  return currentStatus
}

function getRecognitionErrorMessage(error, browserMessage = '') {
  let message
  if (error === 'not-allowed' || error === 'service-not-allowed') {
    message =
      'Microphone permission was denied. Allow microphone access or type your message.'
  } else if (error === 'audio-capture') {
    message =
      'No microphone is available. Check your microphone or type your message.'
  } else if (error === 'network') {
    message =
      'The browser could not reach its speech recognition service. Check your internet connection and browser speech service, or type your message.'
  } else if (error === 'no-speech') {
    message = 'No speech was detected. Try again or type your message.'
  } else {
    const errorCode = typeof error === 'string' && error ? ` (${error})` : ''
    message = `Voice input could not be started${errorCode}. You can type your message instead.`
  }
  const detail =
    typeof browserMessage === 'string' ? browserMessage.trim() : ''
  const errorCodeDetail =
    typeof error === 'string' && error
      ? ` Browser error code: ${error}.`
      : ''
  return `${message}${errorCodeDetail}${
    detail ? ` Browser detail: ${detail}` : ''
  }`
}

function getStartErrorMessage(error) {
  const name =
    typeof error?.name === 'string' && error.name ? error.name : 'UnknownError'
  const detail =
    typeof error?.message === 'string' && error.message
      ? error.message
      : 'The browser did not provide additional details.'

  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return getRecognitionErrorMessage('not-allowed', `${name}: ${detail}`)
  }
  if (
    name === 'NotFoundError' ||
    name === 'DevicesNotFoundError' ||
    name === 'NotReadableError'
  ) {
    return `No microphone is available or it is already in use. Check your microphone and close other apps using it. Browser detail (${name}): ${detail}`
  }
  if (name === 'NetworkError') {
    return `${getRecognitionErrorMessage('network')} Browser detail (${name}): ${detail}`
  }
  if (name === 'SecurityError') {
    return `Browser security settings prevented microphone access. Use HTTPS or localhost and allow microphone access. Browser detail (${name}): ${detail}`
  }
  if (name === 'InvalidStateError') {
    return `Voice recognition could not start because a recognition session is already active. Stop it and try again. Browser detail (${name}): ${detail}`
  }
  return `Voice input could not start (${name}): ${detail} You can type your message instead.`
}

const LANGUAGE = 'en-US'
const RESTART_DELAY_MS = 300
const MAX_RESTART_DELAY_MS = 5000
const MAX_RESTART_ATTEMPTS = 5

export function createSpeechRecognitionController({
  scope = globalThis,
  onTranscript = () => {},
  onInterimTranscript = () => {},
  onError = () => {},
  onListeningChange = () => {},
  onStateChange = () => {},
  onPrivacyModeChange = () => {},
} = {}) {
  const Recognition = getSpeechRecognitionConstructor(scope)
  if (typeof Recognition !== 'function') {
    return {
      supported: false,
      start: () => false,
      stop: () => {},
      cancel: () => false,
      destroy: () => {},
    }
  }

  let recognition
  let active = false
  let stopRequested = false
  let restartAttempts = 0
  let restartTimer
  let starting = false
  let pendingInterim = ''
  let sessionVersion = 0

  function clearRestartTimer() {
    clearTimeout(restartTimer)
    restartTimer = undefined
  }

  function finalizePendingInterim() {
    if (!pendingInterim) {
      return
    }
    const transcript = pendingInterim
    pendingInterim = ''
    onInterimTranscript('')
    onTranscript(transcript)
  }

  function finishWithError(message) {
    finalizePendingInterim()
    clearRestartTimer()
    active = false
    stopRequested = true
    starting = false
    recognition = undefined
    onListeningChange(false)
    onStateChange('idle')
    onError(message)
  }

  function getRestartDelay() {
    return Math.min(
      RESTART_DELAY_MS * 2 ** Math.max(0, restartAttempts - 1),
      MAX_RESTART_DELAY_MS,
    )
  }

  function scheduleRestart() {
    if (!active || stopRequested || restartTimer !== undefined) {
      return
    }
    if (restartAttempts >= MAX_RESTART_ATTEMPTS) {
      finishWithError(
        'Speech recognition disconnected repeatedly. Your recognized text is saved; restart recording or type your message.',
      )
      return
    }
    restartAttempts += 1
    onStateChange('reconnecting')
    restartTimer = setTimeout(() => {
      restartTimer = undefined
      if (active && !stopRequested) {
        void startRecognition()
      }
    }, getRestartDelay())
  }

  function startRecognition() {
    if (!active || stopRequested || starting || recognition) {
      return false
    }

    starting = true
    const version = sessionVersion
    function startWithMode(processLocally) {
      if (!active || stopRequested || version !== sessionVersion) {
        starting = false
        return false
      }

      let currentRecognition
      try {
        currentRecognition = new Recognition()
        recognition = currentRecognition
        let nextFinalResultIndex = 0
        currentRecognition.lang = LANGUAGE
        currentRecognition.continuous = true
        currentRecognition.interimResults = true
        const useLocalProcessing =
          processLocally && 'processLocally' in currentRecognition
        if (useLocalProcessing) {
          currentRecognition.processLocally = true
        }
        onPrivacyModeChange(
          useLocalProcessing ? 'on-device' : 'browser-service',
        )
        currentRecognition.onstart = () => {
          if (recognition === currentRecognition && active) {
            starting = false
            onListeningChange(true)
            onStateChange('listening')
          }
        }
        currentRecognition.onresult = (event) => {
          if (recognition !== currentRecognition || !active) {
            return
          }
          const results = event.results ?? []
          const eventStartIndex = Number.isInteger(event.resultIndex)
            ? event.resultIndex
            : 0
          const finalParts = []
          const interimParts = []
          for (let index = 0; index < results.length; index += 1) {
            const result = results[index]
            if (result?.isFinal === false) {
              if (index >= nextFinalResultIndex) {
                const interimText = result?.[0]?.transcript
                if (typeof interimText === 'string' && interimText.trim()) {
                  interimParts.push(interimText.trim())
                }
              }
              continue
            }
            if (index < Math.max(eventStartIndex, nextFinalResultIndex)) {
              continue
            }
            const finalText = result?.[0]?.transcript
            if (typeof finalText === 'string' && finalText.trim()) {
              finalParts.push(finalText.trim())
            }
            nextFinalResultIndex = index + 1
          }

          if (finalParts.length > 0) {
            restartAttempts = 0
            onTranscript(finalParts.join(' '))
          } else if (results.length === 0) {
            onError('No speech was recognized. Try again or type your message.')
          }
          pendingInterim = interimParts.join(' ')
          onInterimTranscript(pendingInterim)
        }
        currentRecognition.onerror = (event) => {
          if (recognition !== currentRecognition || !active) {
            return
          }
          if (
            event.error === 'no-speech' ||
            event.error === 'aborted' ||
            event.error === 'network'
          ) {
            if (event.error === 'network') {
              onListeningChange(false)
              onStateChange('reconnecting')
            }
            return
          }
          finishWithError(
            getRecognitionErrorMessage(event.error, event.message),
          )
        }
        currentRecognition.onend = () => {
          if (recognition !== currentRecognition) {
            return
          }
          if (!active || stopRequested) {
            finalizePendingInterim()
            active = false
            starting = false
            recognition = undefined
            onListeningChange(false)
            onStateChange('idle')
            return
          }

          finalizePendingInterim()
          recognition = undefined
          starting = false
          onListeningChange(false)
          scheduleRestart()
        }
        currentRecognition.start()
        return true
      } catch (error) {
        starting = false
        recognition = undefined
        if (!active || stopRequested || version !== sessionVersion) {
          return false
        }
        if (restartAttempts > 0) {
          scheduleRestart()
        } else {
          finishWithError(getStartErrorMessage(error))
        }
        return false
      }
    }

    if (typeof Recognition.available !== 'function') {
      return startWithMode(false)
    }

    let availability
    try {
      availability = Recognition.available({
        langs: [LANGUAGE],
        quality: 'dictation',
        processLocally: true,
      })
    } catch {
      return startWithMode(false)
    }
    if (!availability || typeof availability.then !== 'function') {
      return startWithMode(availability === 'available')
    }
    Promise.resolve(availability).then(
      (result) => startWithMode(result === 'available'),
      () => startWithMode(false),
    )
    return true
  }

  return {
    supported: true,
    start() {
      if (active) {
        return false
      }

      try {
        active = true
        stopRequested = false
        restartAttempts = 0
        sessionVersion += 1
        onStateChange('starting')
        return startRecognition()
      } catch (error) {
        finishWithError(getStartErrorMessage(error))
        return false
      }
    },
    stop() {
      if (!active || stopRequested) {
        return
      }
      stopRequested = true
      clearRestartTimer()
      onStateChange('stopping')
      if (!recognition) {
        active = false
        starting = false
        onListeningChange(false)
        onStateChange('idle')
        return
      }
      try {
        recognition?.stop()
      } catch (error) {
        active = false
        starting = false
        recognition = undefined
        onListeningChange(false)
        onStateChange('idle')
        onError(getStartErrorMessage(error))
      }
    },
    cancel() {
      const currentRecognition = recognition
      const hadActiveSession =
        active || starting || currentRecognition !== undefined
      recognition = undefined
      clearRestartTimer()
      active = false
      stopRequested = true
      restartAttempts = 0
      starting = false
      sessionVersion += 1
      pendingInterim = ''
      onInterimTranscript('')
      let canceled = true
      if (currentRecognition) {
        currentRecognition.onresult = null
        currentRecognition.onerror = null
        currentRecognition.onend = null
        try {
          currentRecognition.abort?.()
        } catch {
          canceled = false
          onError('Voice recording could not be canceled. You can type instead.')
        }
      }
      onListeningChange(false)
      onStateChange('idle')
      return canceled && hadActiveSession
    },
    destroy() {
      const currentRecognition = recognition
      recognition = undefined
      clearRestartTimer()
      active = false
      stopRequested = true
      starting = false
      sessionVersion += 1
      if (!currentRecognition) {
        return
      }

      currentRecognition.onresult = null
      currentRecognition.onerror = null
      currentRecognition.onend = null
      try {
        currentRecognition.abort?.()
      } catch {
        onListeningChange(false)
        return
      }
      onListeningChange(false)
    },
  }
}
