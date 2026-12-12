import assert from 'node:assert/strict'
import test from 'node:test'
import {
  appendTranscript,
  createSpeechRecognitionController,
  getRecognitionEndStatus,
  isSpeechRecognitionSupported,
} from '../src/services/speechRecognition.js'
import {
  createAssistantVoiceOutput,
  createSpeechSynthesisController,
  getSavedVoiceRepliesEnabled,
  isSpeechSynthesisSupported,
  saveVoiceRepliesEnabled,
} from '../src/services/speechSynthesis.js'

function createRecognitionScope({ startError } = {}) {
  const instances = []
  class MockRecognition {
    constructor() {
      instances.push(this)
    }

    start() {
      if (startError) {
        throw startError
      }
      this.startCount = (this.startCount ?? 0) + 1
      this.started = true
    }

    stop() {
      this.stopped = true
      this.onend?.()
    }

    abort() {
      this.aborted = true
    }
  }

  return {
    instances,
    scope: { SpeechRecognition: MockRecognition },
  }
}

function createSynthesisScope() {
  const utterances = []
  const calls = {
    spoken: [],
    cancelCount: 0,
    pauseCount: 0,
    resumeCount: 0,
  }

  class MockUtterance {
    constructor(text) {
      this.text = text
      utterances.push(this)
    }
  }

  const speechSynthesis = {
    speak(utterance) {
      calls.spoken.push(utterance)
    },
    cancel() {
      calls.cancelCount += 1
    },
    pause() {
      calls.pauseCount += 1
    },
    resume() {
      calls.resumeCount += 1
    },
  }

  return {
    calls,
    utterances,
    scope: { SpeechSynthesisUtterance: MockUtterance, speechSynthesis },
  }
}

test('voice input fills editable composer text without submitting it', () => {
  const { instances, scope } = createRecognitionScope()
  let message = 'My knee '
  const controller = createSpeechRecognitionController({
    scope,
    onTranscript(transcript) {
      message = appendTranscript(message, transcript)
    },
  })

  assert.equal(isSpeechRecognitionSupported(scope), true)
  assert.equal(controller.start(), true)
  instances[0].onstart()
  instances[0].onresult({
    results: [{ 0: { transcript: 'hurts after walking' }, isFinal: true }],
  })
  assert.equal(message, 'My knee hurts after walking')

  message = `${message} today`
  assert.equal(message, 'My knee hurts after walking today')
  controller.destroy()
  assert.equal(instances[0].aborted, true)
})

test('shows interim text and appends each final result only once', () => {
  const { instances, scope } = createRecognitionScope()
  const finalParts = []
  let interim = ''
  const controller = createSpeechRecognitionController({
    scope,
    onTranscript(value) {
      finalParts.push(value)
    },
    onInterimTranscript(value) {
      interim = value
    },
  })

  controller.start()
  instances[0].onresult({
    resultIndex: 0,
    results: [{ 0: { transcript: 'My knee hurts' }, isFinal: false }],
  })
  assert.equal(interim, 'My knee hurts')
  instances[0].onresult({
    resultIndex: 0,
    results: [{ 0: { transcript: 'My knee hurts.' }, isFinal: true }],
  })
  instances[0].onresult({
    resultIndex: 1,
    results: [
      { 0: { transcript: 'My knee hurts.' }, isFinal: true },
      { 0: { transcript: 'Then it swells.' }, isFinal: true },
    ],
  })
  instances[0].onresult({
    resultIndex: 1,
    results: [
      { 0: { transcript: 'My knee hurts.' }, isFinal: true },
      { 0: { transcript: 'Then it swells.' }, isFinal: true },
    ],
  })

  assert.deepEqual(finalParts, ['My knee hurts.', 'Then it swells.'])
  assert.equal(interim, '')
  controller.destroy()
})

test('finalizes pending interim speech when manually stopped', () => {
  const { instances, scope } = createRecognitionScope()
  const transcripts = []
  const controller = createSpeechRecognitionController({
    scope,
    onTranscript(value) {
      transcripts.push(value)
    },
  })

  controller.start()
  instances[0].onresult({
    resultIndex: 0,
    results: [{ 0: { transcript: 'Please check my shoulder' }, isFinal: false }],
  })
  controller.stop()

  assert.deepEqual(transcripts, ['Please check my shoulder'])
  assert.equal(instances[0].stopped, true)
  controller.destroy()
})

test('manual stop reports a transcript as ready and an empty recording clearly', () => {
  assert.equal(
    getRecognitionEndStatus('Stopping… review the transcript before sending.', true),
    'Transcript ready. Review or edit it before sending.',
  )
  assert.equal(
    getRecognitionEndStatus('Stopping… review the transcript before sending.', false),
    'No speech detected. Try again or type your message.',
  )
})

test('reports unsupported speech recognition and empty transcripts', () => {
  const unsupported = createSpeechRecognitionController({ scope: {} })
  assert.equal(isSpeechRecognitionSupported({}), false)
  assert.equal(unsupported.supported, false)
  assert.equal(unsupported.start(), false)

  const { instances, scope } = createRecognitionScope()
  let errorMessage = ''
  const controller = createSpeechRecognitionController({
    scope,
    onError(message) {
      errorMessage = message
    },
  })
  controller.start()
  instances[0].onresult({ results: [] })
  assert.match(errorMessage, /No speech was recognized/)
})

test('reports microphone permission denial without restarting', () => {
  const { instances, scope } = createRecognitionScope()
  let errorMessage = ''
  let isListening = false
  const controller = createSpeechRecognitionController({
    scope,
    onError(message) {
      errorMessage = message
    },
    onListeningChange(value) {
      isListening = value
    },
  })

  controller.start()
  assert.equal(isListening, false)
  instances[0].onstart()
  assert.equal(isListening, true)
  instances[0].onerror({ error: 'not-allowed' })
  assert.match(errorMessage, /permission was denied/i)
  assert.equal(isListening, false)
})

test('recovers after a temporary browser network disconnect', async () => {
  const { instances, scope } = createRecognitionScope()
  let state = ''
  const controller = createSpeechRecognitionController({
    scope,
    onStateChange(value) {
      state = value
    },
  })

  controller.start()
  instances[0].onerror({
    error: 'network',
    message: 'speech service unavailable',
  })

  assert.equal(state, 'reconnecting')
  instances[0].onend()
  await new Promise((resolve) => setTimeout(resolve, 325))
  assert.equal(instances.length, 2)
  controller.cancel()
})

test('uses on-device recognition only when a local dictation pack is available', async () => {
  const instances = []
  class LocalRecognition {
    static async available(options) {
      assert.deepEqual(options, {
        langs: ['en-US'],
        quality: 'dictation',
        processLocally: true,
      })
      return 'available'
    }

    constructor() {
      this.processLocally = false
      instances.push(this)
    }

    start() {}

    abort() {}
  }
  let privacyMode = ''
  const controller = createSpeechRecognitionController({
    scope: { SpeechRecognition: LocalRecognition },
    onPrivacyModeChange(mode) {
      privacyMode = mode
    },
  })

  assert.equal(controller.start(), true)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(instances[0].processLocally, true)
  assert.equal(privacyMode, 'on-device')
  controller.cancel()
})

test('preserves the name and message of startup exceptions', () => {
  const error = new Error('microphone is in use by another application')
  error.name = 'NotReadableError'
  const { scope } = createRecognitionScope({ startError: error })
  let errorMessage = ''
  const controller = createSpeechRecognitionController({
    scope,
    onError(message) {
      errorMessage = message
    },
  })

  assert.equal(controller.start(), false)
  assert.match(errorMessage, /No microphone is available/)
  assert.match(errorMessage, /NotReadableError/)
  assert.match(errorMessage, /microphone is in use/)
})

test('includes unknown startup exception details in the fallback message', () => {
  const error = new TypeError('recognition start failed internally')
  const { scope } = createRecognitionScope({ startError: error })
  let errorMessage = ''
  const controller = createSpeechRecognitionController({
    scope,
    onError(message) {
      errorMessage = message
    },
  })

  assert.equal(controller.start(), false)
  assert.match(errorMessage, /TypeError/)
  assert.match(errorMessage, /recognition start failed internally/)
})

test('uses recognition lifecycle events and recovers after no-speech', async () => {
  const { instances, scope } = createRecognitionScope()
  let isListening = false
  const controller = createSpeechRecognitionController({
    scope,
    onListeningChange(value) {
      isListening = value
    },
  })

  controller.start()
  assert.equal(isListening, false)
  instances[0].onstart()
  assert.equal(isListening, true)
  instances[0].onerror({ error: 'no-speech' })
  assert.equal(isListening, true)
  instances[0].onend()
  await new Promise((resolve) => setTimeout(resolve, 325))

  assert.equal(instances.length, 2)
  assert.equal(instances[1].started, true)
  instances[1].onstart()
  assert.equal(isListening, true)

  controller.stop()
  assert.equal(instances[1].stopped, true)
  assert.equal(isListening, false)
  controller.destroy()
})

test('recovers from unexpected recognition end without duplicating final transcript', async () => {
  const { instances, scope } = createRecognitionScope()
  const transcripts = []
  const controller = createSpeechRecognitionController({
    scope,
    onTranscript(value) {
      transcripts.push(value)
    },
  })

  assert.equal(controller.start(), true)
  assert.equal(instances[0].continuous, true)
  assert.equal(instances[0].interimResults, true)
  instances[0].onresult({
    resultIndex: 0,
    results: [{ 0: { transcript: 'My knee' }, isFinal: true }],
  })
  instances[0].onend()
  await new Promise((resolve) => setTimeout(resolve, 325))

  assert.equal(instances.length, 2)
  instances[1].onresult({
    resultIndex: 0,
    results: [{ 0: { transcript: 'hurts' }, isFinal: true }],
  })
  assert.deepEqual(transcripts, ['My knee', 'hurts'])

  controller.stop()
  assert.equal(instances[1].stopped, true)
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(instances.length, 2)
  controller.destroy()
})

test('stops a pending recognition restart when the user presses Stop', async () => {
  const { instances, scope } = createRecognitionScope()
  let listening = false
  const controller = createSpeechRecognitionController({
    scope,
    onListeningChange(value) {
      listening = value
    },
  })

  controller.start()
  instances[0].onend()
  controller.stop()
  await new Promise((resolve) => setTimeout(resolve, 5))

  assert.equal(instances[0].startCount, 1)
  assert.equal(listening, false)
  controller.destroy()
})

test('prevents multiple recognition instances in a session', () => {
  const { instances, scope } = createRecognitionScope()
  const controller = createSpeechRecognitionController({ scope })

  assert.equal(controller.start(), true)
  assert.equal(controller.start(), false)
  assert.equal(instances.length, 1)
  controller.cancel()
})

test('keeps recovering through repeated unexpected recognition ends', async () => {
  const { instances, scope } = createRecognitionScope()
  let errorMessage = ''
  let listening = false
  const controller = createSpeechRecognitionController({
    scope,
    onError(message) {
      errorMessage = message
    },
    onListeningChange(value) {
      listening = value
    },
  })

  controller.start()
  for (let attempt = 0; attempt < 3; attempt += 1) {
    instances[attempt].onend()
    const delay = Math.min(300 * 2 ** attempt, 5000) + 25
    await new Promise((resolve) => setTimeout(resolve, delay))
  }

  assert.equal(instances.length, 4)
  assert.equal(errorMessage, '')
  assert.equal(listening, false)
  controller.stop()
  controller.destroy()
})

test('stops reconnecting after repeated failures and keeps the transcript', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })

  const { instances, scope } = createRecognitionScope()
  const transcripts = []
  let errorMessage = ''
  let state = ''
  const controller = createSpeechRecognitionController({
    scope,
    onTranscript(transcript) {
      transcripts.push(transcript)
    },
    onError(message) {
      errorMessage = message
    },
    onStateChange(value) {
      state = value
    },
  })

  controller.start()
  instances[0].onresult({
    resultIndex: 0,
    results: [{ 0: { transcript: 'My knee still hurts' }, isFinal: false }],
  })

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const recognition = instances.at(-1)
    recognition.onerror({ error: 'network' })
    recognition.onend()
    t.mock.timers.tick(Math.min(300 * 2 ** attempt, 5000))
  }

  assert.equal(instances.length, 6)
  instances[5].onerror({ error: 'network' })
  instances[5].onend()
  t.mock.timers.tick(10000)

  assert.equal(instances.length, 6)
  assert.deepEqual(transcripts, ['My knee still hurts'])
  assert.match(errorMessage, /disconnected repeatedly/i)
  assert.equal(state, 'idle')
  controller.destroy()
})

test('cancels recognition without accepting a later transcript', () => {
  const { instances, scope } = createRecognitionScope()
  let transcript = ''
  let isListening = false
  const controller = createSpeechRecognitionController({
    scope,
    onTranscript(value) {
      transcript = value
    },
    onListeningChange(value) {
      isListening = value
    },
  })

  controller.start()
  instances[0].onstart()
  assert.equal(isListening, true)
  assert.equal(controller.cancel(), true)
  assert.equal(instances[0].aborted, true)
  assert.equal(isListening, false)
  instances[0].onresult?.({
    results: [{ 0: { transcript: 'incomplete speech' }, isFinal: true }],
  })
  assert.equal(transcript, '')
  assert.equal(controller.cancel(), false)
})

test('maps a microphone permission exception from recognition start', () => {
  const error = new Error('permission denied')
  error.name = 'NotAllowedError'
  const { scope } = createRecognitionScope({ startError: error })
  let errorMessage = ''
  const controller = createSpeechRecognitionController({
    scope,
    onError(message) {
      errorMessage = message
    },
  })

  assert.equal(controller.start(), false)
  assert.match(errorMessage, /permission was denied/i)
  assert.match(errorMessage, /NotAllowedError/)
  assert.match(errorMessage, /permission denied/)
})

test('speaks only explicitly supplied new responses when voice output is enabled', () => {
  const fake = createSynthesisScope()
  const speech = createSpeechSynthesisController({ scope: fake.scope })
  const voice = createAssistantVoiceOutput(speech)
  let started = false
  let ended = false

  assert.equal(isSpeechSynthesisSupported(fake.scope), true)
  assert.equal(voice.speakNewResponse('Old conversation response'), false)
  assert.equal(fake.calls.spoken.length, 0)

  voice.setEnabled(true)
  assert.equal(
    voice.speakNewResponse('New assistant response', {
      onStart() {
        started = true
      },
      onEnd() {
        ended = true
      },
    }),
    true,
  )
  assert.equal(fake.calls.spoken.length, 1)
  assert.equal(fake.calls.spoken[0].text, 'New assistant response')
  fake.calls.spoken[0].onstart()
  fake.calls.spoken[0].onend()
  assert.equal(started, true)
  assert.equal(ended, true)
})

test('disabling voice output and stop-speaking cancel current speech', () => {
  const fake = createSynthesisScope()
  const voice = createAssistantVoiceOutput(
    createSpeechSynthesisController({ scope: fake.scope }),
  )

  voice.setEnabled(true)
  voice.speakNewResponse('Assistant response')
  const cancelCountBeforeStop = fake.calls.cancelCount
  voice.stop()
  assert.equal(fake.calls.cancelCount, cancelCountBeforeStop + 1)

  voice.speakNewResponse('Another response')
  const cancelCountBeforeDisable = fake.calls.cancelCount
  voice.setEnabled(false)
  assert.equal(fake.calls.cancelCount, cancelCountBeforeDisable + 1)
  assert.equal(voice.speakNewResponse('Muted response'), false)
  assert.equal(fake.calls.spoken.length, 2)
})

test('supports pausing and resuming a spoken response', () => {
  const fake = createSynthesisScope()
  const voice = createAssistantVoiceOutput(
    createSpeechSynthesisController({ scope: fake.scope }),
  )

  voice.setEnabled(true)
  voice.speakNewResponse('A spoken response.')
  assert.equal(voice.pause(), true)
  assert.equal(voice.resume(), true)
  assert.equal(fake.calls.pauseCount, 1)
  assert.equal(fake.calls.resumeCount, 1)
})

test('speaks long responses in sequential chunks without losing text', () => {
  const fake = createSynthesisScope()
  const speech = createSpeechSynthesisController({ scope: fake.scope })
  const response = 'A longer response with several complete sentences. '.repeat(12)
  let ended = false

  assert.equal(
    speech.speak(response, {
      onEnd() {
        ended = true
      },
    }),
    true,
  )
  assert.equal(fake.calls.spoken.length, 1)
  for (let index = 0; index < fake.utterances.length; index += 1) {
    fake.utterances[index].onend()
  }

  assert.ok(fake.utterances.length > 1)
  assert.equal(
    fake.utterances.map((utterance) => utterance.text).join(' '),
    response.trim(),
  )
  assert.equal(ended, true)
})

test('new responses replace ongoing speech and unsupported synthesis is safe', () => {
  const fake = createSynthesisScope()
  const voice = createAssistantVoiceOutput(
    createSpeechSynthesisController({ scope: fake.scope }),
  )
  voice.setEnabled(true)
  voice.speakNewResponse('First response')
  const cancelCount = fake.calls.cancelCount
  voice.speakNewResponse('Second response')
  assert.equal(fake.calls.cancelCount, cancelCount + 1)
  assert.equal(fake.calls.spoken.length, 2)

  const unsupported = createAssistantVoiceOutput(
    createSpeechSynthesisController({ scope: {} }),
  )
  assert.equal(isSpeechSynthesisSupported({}), false)
  assert.equal(unsupported.supported, false)
  unsupported.setEnabled(true)
  assert.equal(unsupported.speakNewResponse('Response'), false)
})

test('persists the voice replies preference without requiring storage access', () => {
  const values = new Map()
  const storage = {
    getItem(key) {
      return values.get(key) ?? null
    },
    setItem(key, value) {
      values.set(key, value)
    },
  }

  assert.equal(getSavedVoiceRepliesEnabled(storage), false)
  assert.equal(saveVoiceRepliesEnabled(true, storage), true)
  assert.equal(getSavedVoiceRepliesEnabled(storage), true)
  assert.equal(saveVoiceRepliesEnabled(false, storage), true)
  assert.equal(getSavedVoiceRepliesEnabled(storage), false)
  assert.equal(
    getSavedVoiceRepliesEnabled({
      getItem() {
        throw new Error('storage is disabled')
      },
    }),
    false,
  )
})
