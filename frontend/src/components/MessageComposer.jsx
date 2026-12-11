import { useEffect, useRef, useState } from 'react'
import {
  appendTranscript,
  createSpeechRecognitionController,
  getRecognitionEndStatus,
  isSpeechRecognitionSupported,
} from '../services/speechRecognition.js'
import {
  formatFileSize,
  getAttachmentKind,
  validateAttachmentSelection,
} from '../services/attachmentPolicy.js'
import { getPrivacyDisclosure } from '../services/privacyDisclosure.js'
import {
  acquireSubmissionLock,
  releaseSubmissionLock,
  sendMessageWithAcceptance,
} from '../services/messageSubmission.js'

function PaperclipIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24">
      <path d="m8 12.5 6.7-6.7a4 4 0 0 1 5.7 5.7l-8.5 8.5a6 6 0 0 1-8.5-8.5l8.4-8.4" />
    </svg>
  )
}

function MicrophoneIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24">
      <rect x="9" y="3" width="6" height="12" rx="3" />
      <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3m-4 0h8" />
    </svg>
  )
}

function SendIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24">
      <path d="M12 19V5m-6 6 6-6 6 6" />
    </svg>
  )
}

function StopIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24">
      <rect x="6" y="6" width="12" height="12" rx="2" />
    </svg>
  )
}

function MessageComposer({
  isSubmitting,
  isGenerating = false,
  onSendMessage,
  onStopGeneration = () => {},
  isVoiceOutputEnabled = false,
  isVoiceOutputSupported = true,
  isSpeaking = false,
  isSpeechPaused = false,
  lastAssistantResponse = '',
  voiceOutputError = '',
  onVoiceOutputChange = () => {},
  onPlaySpeaking = () => {},
  onPauseSpeaking = () => {},
  onResumeSpeaking = () => {},
  onStopSpeaking = () => {},
  aiMode,
  aiProvider,
}) {
  const [message, setMessage] = useState('')
  const [voiceSessionState, setVoiceSessionState] = useState('idle')
  const [interimTranscript, setInterimTranscript] = useState('')
  const [voicePrivacyMode, setVoicePrivacyMode] = useState('')
  const [voiceInputStatus, setVoiceInputStatus] = useState('')
  const [attachments, setAttachments] = useState([])
  const [attachmentError, setAttachmentError] = useState('')
  const [isSubmissionLocked, setIsSubmissionLocked] = useState(false)
  const submitLockRef = useRef(false)
  const recognitionRef = useRef(null)
  const transcriptReceivedRef = useRef(false)
  const voiceBaseMessageRef = useRef('')
  const attachmentInputRef = useRef(null)
  const attachmentsRef = useRef(attachments)
  const isVoiceInputSupported = isSpeechRecognitionSupported()
  attachmentsRef.current = attachments

  useEffect(
    () => () => {
      recognitionRef.current?.destroy()
      for (const attachment of attachmentsRef.current) {
        if (attachment.previewUrl) {
          URL.revokeObjectURL(attachment.previewUrl)
        }
      }
    },
    [],
  )

  function handleAttachmentSelection(event) {
    const selectedFiles = Array.from(event.currentTarget.files ?? [])
    event.currentTarget.value = ''
    if (selectedFiles.length === 0) {
      return
    }

    const error = validateAttachmentSelection(
      attachments.map((attachment) => attachment.file),
      selectedFiles,
    )
    if (error) {
      setAttachmentError(error)
      return
    }

    const additions = selectedFiles.map((file) => {
      let previewUrl = ''
      if (getAttachmentKind(file.name) === 'image') {
        try {
          previewUrl = URL.createObjectURL(file)
        } catch {
          previewUrl = ''
        }
      }
      return { id: crypto.randomUUID(), file, previewUrl }
    })
    setAttachments((current) => [...current, ...additions])
    setAttachmentError('')
  }

  function handleRemoveAttachment(attachmentId) {
    const removed = attachments.find(
      (attachment) => attachment.id === attachmentId,
    )
    if (removed?.previewUrl) {
      URL.revokeObjectURL(removed.previewUrl)
    }
    setAttachments((current) =>
      current.filter((attachment) => attachment.id !== attachmentId),
    )
    setAttachmentError('')
  }

  function clearSubmittedAttachments(submittedAttachments) {
    for (const attachment of submittedAttachments) {
      if (attachment.previewUrl) {
        URL.revokeObjectURL(attachment.previewUrl)
      }
    }
    setAttachments((current) =>
      current.filter(
        (attachment) =>
          !submittedAttachments.some(
            (submitted) => submitted.id === attachment.id,
          ),
      ),
    )
    setAttachmentError('')
  }

  function handleSubmit(event) {
    event.preventDefault()

    if (isSubmitting || isSubmissionLocked) {
      return
    }

    if (isVoiceInputActive) {
      if (voiceSessionState !== 'stopping') {
        handleStopRecording()
      }
      return
    }

    const trimmedMessage = message.trim()
    if (!trimmedMessage && attachments.length === 0) {
      return
    }

    if (!acquireSubmissionLock(submitLockRef)) {
      return
    }

    setIsSubmissionLocked(true)
    void submitMessage(trimmedMessage)
  }

  async function submitMessage(trimmedMessage) {
    const submittedAttachments = attachments
    let accepted = false
    try {
      await sendMessageWithAcceptance({
        onSendMessage,
        message: trimmedMessage,
        attachments: submittedAttachments.map((attachment) => attachment.file),
        onAccepted() {
          accepted = true
          setMessage('')
          clearSubmittedAttachments(submittedAttachments)
        },
      })
    } catch {
      setAttachmentError(
        accepted
          ? 'Your message was received, but OrthoAI could not finish the response. You can try again with a new message.'
          : 'The message could not be sent. Your text and selected files are still here; please try again.',
      )
    } finally {
      releaseSubmissionLock(submitLockRef)
      setIsSubmissionLocked(false)
    }
  }

  function handleStartRecording() {
    recognitionRef.current?.destroy()
    voiceBaseMessageRef.current = message
    setVoiceInputStatus('')
    setVoiceSessionState('starting')
    setInterimTranscript('')
    setVoicePrivacyMode('')
    transcriptReceivedRef.current = false
    const controller = createSpeechRecognitionController({
      onTranscript(transcript) {
        setMessage((current) => appendTranscript(current, transcript))
        transcriptReceivedRef.current = true
        setVoiceInputStatus('Transcript ready. Review or edit it before sending.')
      },
      onInterimTranscript(transcript) {
        setInterimTranscript(transcript)
      },
      onError(message) {
        setVoiceInputStatus(message)
      },
      onStateChange(state) {
        setVoiceSessionState(state)
        if (state === 'idle') {
          setInterimTranscript('')
          setVoiceInputStatus((current) =>
            getRecognitionEndStatus(current, transcriptReceivedRef.current),
          )
        }
      },
      onPrivacyModeChange(mode) {
        setVoicePrivacyMode(mode)
      },
    })

    if (!controller.supported) {
      setVoiceSessionState('idle')
      setVoiceInputStatus("Voice input isn't supported. Type your message instead.")
      return
    }

    recognitionRef.current = controller
    setVoiceInputStatus('Starting voice input…')
    if (!controller.start()) {
      setVoiceSessionState('idle')
      setVoiceInputStatus((current) => current || 'Voice input could not start.')
    }
  }

  function handleStopRecording() {
    if (!recognitionRef.current) {
      return
    }
    setVoiceSessionState('stopping')
    setVoiceInputStatus('Finalizing speech…')
    recognitionRef.current.stop()
  }

  function handleCancelRecording() {
    const canceled = recognitionRef.current?.cancel() ?? false
    recognitionRef.current = null
    transcriptReceivedRef.current = false
    setMessage(voiceBaseMessageRef.current)
    setInterimTranscript('')
    setVoiceSessionState('idle')
    setVoiceInputStatus(
      canceled
        ? 'Recording canceled.'
        : 'Voice recording could not be canceled. You can type instead.',
    )
  }

  const isVoiceInputActive = voiceSessionState !== 'idle'
  const isStopping = voiceSessionState === 'stopping'
  const isBusy = isSubmitting || isSubmissionLocked
  const voiceStatus =
    voiceSessionState === 'listening'
      ? 'Listening… pauses will not stop dictation. Nothing is sent automatically.'
      : voiceSessionState === 'reconnecting'
        ? 'Speech service disconnected; reconnecting. Your transcript is saved.'
        : voiceSessionState === 'stopping'
          ? 'Finalizing speech…'
          : voiceSessionState === 'starting'
            ? 'Starting voice input…'
            : voiceInputStatus ||
              voiceOutputError ||
              (!isVoiceInputSupported
                ? "Voice input isn't supported in this browser."
                : !isVoiceOutputSupported
                  ? "Voice output isn't supported by this browser."
                  : '')
  const displayedMessage = appendTranscript(message, interimTranscript)

  return (
    <form className="composer" onSubmit={handleSubmit}>
      <div className="composer__editor">
        <textarea
          aria-label="Your message"
          autoComplete="off"
          disabled={isBusy}
          readOnly={isVoiceInputActive}
          onChange={(event) => {
            setMessage(event.target.value)
            setInterimTranscript('')
            setVoiceInputStatus('')
          }}
          onKeyDown={(event) => {
            if (
              event.key === 'Enter' &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault()
              event.currentTarget.form?.requestSubmit()
            }
          }}
          rows={1}
          value={displayedMessage}
        />
      </div>
      {attachments.length > 0 && (
        <ul className="composer__attachments" aria-label="Selected attachments">
          {attachments.map((attachment) => (
            <li className="composer__attachment" key={attachment.id}>
              {attachment.previewUrl ? (
                <img
                  alt={`Preview of ${attachment.file.name}`}
                  className="composer__attachment-preview"
                  src={attachment.previewUrl}
                />
              ) : (
                <span className="composer__attachment-icon" aria-hidden="true">
                  FILE
                </span>
              )}
              <span className="composer__attachment-name">
                {attachment.file.name} ({formatFileSize(attachment.file.size)})
              </span>
              <button
                aria-label={`Remove ${attachment.file.name}`}
                className="composer__button--quiet"
                disabled={isBusy}
                onClick={() => handleRemoveAttachment(attachment.id)}
                type="button"
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      {attachmentError && (
        <p className="composer__attachment-error" role="alert">
          {attachmentError}
        </p>
      )}
      <div className="composer__toolbar">
        <div className="composer__toolbar-actions">
          <button
            aria-label="Attach orthopedic files"
            className="composer__action"
            disabled={isBusy || attachments.length >= 4}
            onClick={() => attachmentInputRef.current?.click()}
            type="button"
          >
            <PaperclipIcon />
            <span>Attach</span>
          </button>
          <input
            accept=".pdf,.docx,.txt,.jpg,.jpeg,.png"
            aria-label="Attach PDF, DOCX, TXT, JPG, JPEG, or PNG files"
            className="composer__file-input"
            disabled={isBusy || attachments.length >= 4}
            id="chat-attachments"
            multiple
            onChange={handleAttachmentSelection}
            ref={attachmentInputRef}
            type="file"
          />
          <button
            aria-label={
              isVoiceInputActive && !isStopping
                ? 'Stop recording'
                : isStopping
                  ? 'Finalizing voice input'
                  : 'Start voice input'
            }
            aria-pressed={isVoiceInputActive}
            className={`composer__action${
              isVoiceInputActive ? ' composer__action--recording' : ''
            }`}
            disabled={isBusy || !isVoiceInputSupported || isStopping}
            onClick={isVoiceInputActive ? handleStopRecording : handleStartRecording}
            type="button"
          >
            <MicrophoneIcon />
            <span>
              {isStopping
                ? 'Finalizing…'
                : isVoiceInputActive
                  ? 'Stop'
                  : 'Voice'}
            </span>
          </button>
          {isVoiceInputActive && (
            <button
              aria-label="Cancel voice recording"
              className="composer__action composer__action--cancel"
              onClick={handleCancelRecording}
              type="button"
            >
              Cancel
            </button>
          )}
        </div>
        {isGenerating ? (
          <button
            aria-label="Stop generating"
            className="composer__send composer__stop"
            onClick={(event) => {
              event.preventDefault()
              onStopGeneration()
            }}
            type="button"
          >
            <StopIcon />
            <span>Stop</span>
          </button>
        ) : (
          <button
            aria-label="Send message"
            className="composer__send"
            disabled={
              (!message.trim() && attachments.length === 0) ||
              isSubmitting ||
              isSubmissionLocked ||
              isVoiceInputActive
            }
            type="submit"
          >
            <SendIcon />
            <span>Send</span>
          </button>
        )}
      </div>
      <div className="composer__footer">
        <div className="composer__voice-controls">
          <button
            aria-pressed={isVoiceOutputEnabled}
            className="composer__voice-toggle"
            disabled={!isVoiceOutputSupported}
            onClick={() => onVoiceOutputChange(!isVoiceOutputEnabled)}
            type="button"
          >
            Voice replies {isVoiceOutputEnabled ? 'on' : 'off'}
          </button>
          {isSpeaking && (
            <button
              className="composer__voice-toggle"
              onClick={isSpeechPaused ? onResumeSpeaking : onPauseSpeaking}
              type="button"
            >
              {isSpeechPaused ? 'Play / resume' : 'Pause speaking'}
            </button>
          )}
          {!isSpeaking && isVoiceOutputEnabled && lastAssistantResponse && (
            <button
              className="composer__voice-toggle"
              onClick={() => onPlaySpeaking(lastAssistantResponse)}
              type="button"
            >
              Play response
            </button>
          )}
          {isSpeaking && (
            <button
              className="composer__voice-toggle"
              onClick={onStopSpeaking}
              type="button"
            >
              Stop speaking
            </button>
          )}
          <span
            aria-live="polite"
            className={`composer__voice-status${
              isVoiceInputActive ? ' composer__voice-status--listening' : ''
            }`}
            role={
              voiceStatus.toLowerCase().includes('permission') ||
              voiceStatus.toLowerCase().includes('could not') ||
              voiceStatus.toLowerCase().includes('no microphone') ||
              Boolean(voiceOutputError)
                ? 'alert'
                : 'status'
            }
          >
            {voiceStatus}
          </span>
          {voicePrivacyMode && (
            <span className="composer__voice-status">
              {voicePrivacyMode === 'on-device'
                ? 'On-device recognition'
                : 'Browser speech service (may use network)'}
            </span>
          )}
        </div>
        <details className="composer__privacy">
          <summary>Privacy</summary>
          <p>
            {getPrivacyDisclosure(aiMode, aiProvider)} Original files and
            extracted contents are not saved; filenames remain in chat history.
            Reattach a file to ask about its contents later.
          </p>
          <p>
            Voice dictation uses your browser&apos;s speech recognition. OrthoAI
            uses on-device recognition when the browser confirms an installed
            local language pack; otherwise the browser may send audio to its
            own speech service. OrthoAI does not send microphone audio to its
            chat AI provider. Voice replies use your browser&apos;s speech
            synthesis.
          </p>
        </details>
      </div>
    </form>
  )
}

export default MessageComposer
