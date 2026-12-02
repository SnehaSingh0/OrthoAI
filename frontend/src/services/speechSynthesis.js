const VOICE_REPLIES_STORAGE_KEY = 'orthoai.voice-replies-enabled'

function getSpeechSynthesis(scope) {
  const synthesis = scope?.speechSynthesis
  const Utterance = scope?.SpeechSynthesisUtterance
  if (
    typeof synthesis?.speak !== 'function' ||
    typeof synthesis?.cancel !== 'function' ||
    typeof synthesis?.pause !== 'function' ||
    typeof synthesis?.resume !== 'function' ||
    typeof Utterance !== 'function'
  ) {
    return null
  }
  return { synthesis, Utterance }
}

export function isSpeechSynthesisSupported(scope = globalThis) {
  return getSpeechSynthesis(scope) !== null
}

export function getSavedVoiceRepliesEnabled(storage) {
  try {
    return (
      (storage ?? globalThis.localStorage).getItem(VOICE_REPLIES_STORAGE_KEY) ===
      'true'
    )
  } catch {
    return false
  }
}

export function saveVoiceRepliesEnabled(enabled, storage) {
  try {
    const voiceStorage = storage ?? globalThis.localStorage
    voiceStorage.setItem(
      VOICE_REPLIES_STORAGE_KEY,
      String(Boolean(enabled)),
    )
    return true
  } catch {
    return false
  }
}

export function createSpeechSynthesisController({ scope = globalThis } = {}) {
  const api = getSpeechSynthesis(scope)
  if (!api) {
    return {
      supported: false,
      speak: () => false,
      pause: () => false,
      resume: () => false,
      cancel: () => true,
    }
  }

  const MAX_CHUNK_LENGTH = 220
  let activeUtterance
  let generation = 0

  function splitSpeechText(text) {
    const sentences = text.match(/[^.!?]+[.!?]+(?:["')\]]+)?|[^.!?]+$/g) ?? [
      text,
    ]
    const chunks = []
    let currentChunk = ''

    for (const sentence of sentences) {
      let remaining = sentence.trim()
      while (remaining.length > MAX_CHUNK_LENGTH) {
        const splitAt = remaining.lastIndexOf(' ', MAX_CHUNK_LENGTH)
        const boundary =
          splitAt > MAX_CHUNK_LENGTH / 2 ? splitAt : MAX_CHUNK_LENGTH
        const part = remaining.slice(0, boundary).trim()
        if (part) {
          chunks.push(part)
        }
        remaining = remaining.slice(boundary).trim()
      }

      if (!remaining) {
        continue
      }
      if (
        currentChunk &&
        currentChunk.length + remaining.length + 1 <= MAX_CHUNK_LENGTH
      ) {
        currentChunk = `${currentChunk} ${remaining}`
      } else {
        if (currentChunk) {
          chunks.push(currentChunk)
        }
        currentChunk = remaining
      }
    }

    if (currentChunk) {
      chunks.push(currentChunk)
    }
    return chunks
  }

  function cancel() {
    generation += 1
    activeUtterance = undefined
    try {
      api.synthesis.cancel()
      return true
    } catch {
      return false
    }
  }

  return {
    supported: true,
    speak(text, { onStart = () => {}, onEnd = () => {}, onError = () => {} } = {}) {
      const content = typeof text === 'string' ? text.trim() : ''
      if (!content) {
        return false
      }

      if (!cancel()) {
        onError()
        return false
      }
      const currentGeneration = generation
      const chunks = splitSpeechText(content)
      let chunkIndex = 0
      let hasStarted = false

      function speakNextChunk() {
        if (generation !== currentGeneration) {
          return
        }
        if (chunkIndex >= chunks.length) {
          activeUtterance = undefined
          onEnd()
          return
        }

        const utterance = new api.Utterance(chunks[chunkIndex])
        chunkIndex += 1
        activeUtterance = utterance
        utterance.lang = 'en-US'
        utterance.onstart = () => {
          if (generation === currentGeneration && !hasStarted) {
            hasStarted = true
            onStart()
          }
        }
        utterance.onend = () => {
          if (generation === currentGeneration) {
            speakNextChunk()
          }
        }
        utterance.onerror = () => {
          if (generation === currentGeneration) {
            activeUtterance = undefined
            generation += 1
            onError()
          }
        }
        try {
          api.synthesis.speak(utterance)
        } catch {
          if (generation === currentGeneration) {
            activeUtterance = undefined
            generation += 1
            onError()
          }
          return false
        }
        return true
      }
      return speakNextChunk()
    },
    pause() {
      if (!activeUtterance) {
        return false
      }
      try {
        api.synthesis.pause()
        return true
      } catch {
        return false
      }
    },
    resume() {
      if (!activeUtterance) {
        return false
      }
      try {
        api.synthesis.resume()
        return true
      } catch {
        return false
      }
    },
    cancel,
  }
}

export function createAssistantVoiceOutput(
  controller = createSpeechSynthesisController(),
) {
  let enabled = false

  return {
    supported: controller.supported,
    setEnabled(value) {
      enabled = Boolean(value)
      if (!enabled) {
        return controller.cancel()
      }
      return true
    },
    speakNewResponse(text, callbacks) {
      if (!enabled) {
        controller.cancel()
        return false
      }
      return controller.speak(text, callbacks)
    },
    pause() {
      return enabled && controller.pause()
    },
    resume() {
      return enabled && controller.resume()
    },
    stop() {
      return controller.cancel()
    },
    destroy() {
      controller.cancel()
    },
  }
}
