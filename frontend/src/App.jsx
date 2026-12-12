import { useEffect, useReducer, useRef, useState } from 'react'
import AuthPanel from './components/AuthPanel.jsx'
import ConversationHistory from './components/ConversationHistory.jsx'
import MessageComposer from './components/MessageComposer.jsx'
import MessageBubble from './components/MessageBubble.jsx'
import TypingIndicator from './components/TypingIndicator.jsx'
import { authApi } from './services/authApi.js'
import {
  AccountCreatedSignInError,
  GUEST_TRANSFER_ERROR,
  loginAndClaimGuestHistory,
  registerAndClaimGuestHistory,
} from './services/authFlow.js'
import { authReducer, createInitialAuthState } from './services/authState.js'
import {
  fetchConversationMessages,
  fetchConversations,
  sendChatMessage,
} from './services/chatApi.js'
import { getOrCreateGuestSessionId } from './services/guestSession.js'
import { fetchProviderAvailability } from './services/providerApi.js'
import { getRagReadinessWarning } from './services/ragReadiness.js'
import {
  getAISelectionFromCombinedValue,
  getCombinedSelectionValue,
  getDefaultAISelection,
  getModelOptionLabel,
  getProviderModelGroups,
  getSavedAISelection,
  saveAISelection,
} from './services/aiSelection.js'
import {
  createAssistantVoiceOutput,
  getSavedVoiceRepliesEnabled,
  saveVoiceRepliesEnabled,
} from './services/speechSynthesis.js'
import {
  conversationReducer,
  createInitialConversationState,
  mapConversationMessages,
} from './services/conversationState.js'
import './App.css'

const MOBILE_LAYOUT_QUERY = '(max-width: 760px)'

function isMobileViewport() {
  return globalThis.matchMedia?.(MOBILE_LAYOUT_QUERY).matches ?? false
}

function getProviderUnavailableMessage(provider, reason, displayName) {
  const providerId = typeof provider === 'string' ? provider : 'AI provider'
  const providerName =
    displayName ??
    providerId
      .split(/[-_]/)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ')
  if (reason === 'disabled') {
    return `${providerName} is disabled in the backend configuration.`
  }

  if (provider === 'openrouter') {
    if (reason === 'catalog_unavailable') {
      return 'OpenRouter free-model pricing could not be verified. Try again later; no paid model fallback is used.'
    }
    if (reason === 'model_unavailable') {
      return 'This OpenRouter model is no longer listed at zero cost. Choose another available model.'
    }
    if (
      reason === 'embedding_provider_not_configured' ||
      reason === 'embedding_profile_unavailable'
    ) {
      return 'OpenRouter uses the configured RAG embedding provider (Gemini by default). Configure it and index its profile before using this model.'
    }
    if (reason === 'configuration_invalid') {
      return 'The configured RAG embedding provider is unsupported. Ask the service operator to check it.'
    }
    if (reason === 'service_unavailable') {
      return 'OpenRouter or the configured retrieval service is temporarily unavailable.'
    }
    if (reason === 'not_configured') {
      return 'OpenRouter is not configured on the backend. Set OPENROUTER_API_KEY in the backend environment; never put its value in the frontend.'
    }
    return 'OpenRouter is not configured on the backend. Ask the service operator to configure it.'
  }

  if (provider === 'groq') {
    if (reason === 'embedding_provider_not_configured') {
      return 'Groq needs RAG_EMBEDDING_PROVIDER set to gemini, openai, or ollama, with knowledge documents indexed for that embedding profile. No automatic provider fallback is used.'
    }
    if (reason === 'embedding_profile_unavailable') {
      return 'Groq is configured, but no compatible RAG embedding profile is indexed. Index the shared knowledge base for the configured RAG_EMBEDDING_PROVIDER; no automatic fallback is used.'
    }
    if (reason === 'configuration_invalid') {
      return 'The Groq RAG embedding provider configuration is invalid. Ask the service operator to check it.'
    }
    if (reason === 'service_unavailable') {
      return 'Groq or its configured RAG embedding provider is temporarily unavailable. OrthoAI will not switch providers automatically.'
    }
    return 'Groq is not configured on the backend. Ask the service operator to configure it; OrthoAI will not switch providers automatically.'
  }

  if (provider === 'ollama') {
    if (reason === 'model_not_installed') {
      return 'Ollama is reachable, but its configured model is not installed on the configured server.'
    }
    if (reason === 'model_not_configured') {
      return 'Ollama has no chat model configured. Ask the service operator to configure a model.'
    }
    if (reason === 'configuration_invalid') {
      return 'The Ollama endpoint configuration is invalid. Ask the service operator to check it.'
    }
    return 'The configured Ollama endpoint cannot be reached. Check the backend endpoint and its secure connection; OrthoAI will not switch providers automatically.'
  }

  if (reason === 'configuration_invalid') {
    return `The ${providerName} configuration is invalid. Ask the service operator to check it.`
  }
  if (reason === 'service_unavailable') {
    return `${providerName} is temporarily unavailable. OrthoAI will not switch providers automatically.`
  }
  return `${providerName} is not configured on the backend. Ask the service operator to configure it; OrthoAI will not switch providers automatically.`
}

function getProviderStatusLabel(provider, status = provider?.status) {
  const providerId =
    typeof provider === 'string' ? provider : provider?.id
  const name =
    (typeof provider === 'object' && provider?.displayName) ||
    providerId
      ?.split(/[-_]/)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ') ||
    'AI provider'
  if (provider?.enabled === false || status === 'disabled') {
    return `${name} (disabled)`
  }
  if (status === 'configured' || status === 'available') {
    return `${name} (configured)`
  }
  if (status === 'temporarily_unavailable') {
    return `${name} (temporarily unavailable)`
  }
  if (status === 'rate_limited') return `${name} (rate limit exceeded)`
  if (status === 'quota_exceeded') return `${name} (quota exceeded)`
  if (status === 'not_configured') return `${name} (not configured)`
  return `${name} (unavailable)`
}

function App() {
  const [guestSessionId] = useState(() => getOrCreateGuestSessionId())
  const [isMobileLayout, setIsMobileLayout] = useState(isMobileViewport)
  const [isHistoryOpen, setIsHistoryOpen] = useState(
    () => !isMobileViewport(),
  )
  const [authState, dispatchAuth] = useReducer(
    authReducer,
    undefined,
    createInitialAuthState,
  )
  const [conversationState, dispatch] = useReducer(
    conversationReducer,
    undefined,
    createInitialConversationState,
  )
  const [configuredProvider, setConfiguredProvider] = useState()
  const [providerAvailability, setProviderAvailability] = useState()
  const [modelCatalog, setModelCatalog] = useState([])
  const [providerSelectionStatus, setProviderSelectionStatus] =
    useState('checking')
  const [aiSelection, setAISelection] = useState(getSavedAISelection)
  const [isAssistantTyping, setIsAssistantTyping] = useState(false)
  const [isAssistantStreaming, setIsAssistantStreaming] = useState(false)
  const [isLoadingHistory, setIsLoadingHistory] = useState(true)
  const [loadingConversationId, setLoadingConversationId] = useState()
  const [chatError, setChatError] = useState('')
  const [historyError, setHistoryError] = useState('')
  const [authNotice, setAuthNotice] = useState('')
  const [guestTransferError, setGuestTransferError] = useState('')
  const [authPanelMode, setAuthPanelMode] = useState('')
  const [authFormError, setAuthFormError] = useState('')
  const [isAuthSubmitting, setIsAuthSubmitting] = useState(false)
  const [isLoggingOut, setIsLoggingOut] = useState(false)
  const [isTransferRetrying, setIsTransferRetrying] = useState(false)
  const [historyRefreshKey, setHistoryRefreshKey] = useState(0)
  const [voiceOutput] = useState(() => {
    const output = createAssistantVoiceOutput()
    output.setEnabled(getSavedVoiceRepliesEnabled())
    return output
  })
  const [isVoiceOutputEnabled, setIsVoiceOutputEnabled] = useState(
    getSavedVoiceRepliesEnabled,
  )
  const [isSpeaking, setIsSpeaking] = useState(false)
  const [isSpeechPaused, setIsSpeechPaused] = useState(false)
  const [voiceOutputError, setVoiceOutputError] = useState('')
  const chatSubmissionActiveRef = useRef(false)
  const chatAbortControllerRef = useRef(null)
  const messageListRef = useRef(null)
  const { messages, conversations, conversationId } = conversationState
  const lastAssistantResponse =
    messages
      .slice()
      .reverse()
      .find((message) => message.role === 'assistant')?.content ?? ''
  const isAuthenticated = authState.status === 'authenticated'
  const isChatBusy =
    isAssistantTyping ||
    isLoadingHistory ||
    Boolean(loadingConversationId) ||
    isLoggingOut

  useEffect(() => {
    const mediaQuery = window.matchMedia(MOBILE_LAYOUT_QUERY)
    function handleLayoutChange(event) {
      setIsMobileLayout(event.matches)
      setIsHistoryOpen(!event.matches)
    }

    mediaQuery.addEventListener('change', handleLayoutChange)
    return () => mediaQuery.removeEventListener('change', handleLayoutChange)
  }, [])

  useEffect(() => {
    const messageList = messageListRef.current
    if (messageList) {
      messageList.scrollTop = messageList.scrollHeight
    }
  }, [messages, isAssistantTyping, loadingConversationId])

  useEffect(() => {
    let isCurrent = true
    fetchProviderAvailability()
      .then((availability) => {
        if (isCurrent) {
          setConfiguredProvider(availability.configuredProvider)
          setProviderAvailability({
            ...availability.providers,
            ragEmbedding: availability.ragEmbedding,
          })
          setModelCatalog(availability.models)
          setProviderSelectionStatus(
            availability.supportsRequestSelection ? 'supported' : 'unsupported',
          )
          setAISelection((current) =>
            current ?? getDefaultAISelection(availability.configuredProvider),
          )
        }
      })
      .catch(() => {
        if (isCurrent) {
          setConfiguredProvider(undefined)
          setProviderAvailability(undefined)
          setProviderSelectionStatus('unavailable')
        }
      })

    return () => {
      isCurrent = false
    }
  }, [])

  useEffect(
    () => () => {
      voiceOutput.destroy()
    },
    [voiceOutput],
  )

  function stopSpeaking() {
    const stopped = voiceOutput.stop()
    if (stopped) {
      setIsSpeaking(false)
      setIsSpeechPaused(false)
    } else {
      setVoiceOutputError('Voice response could not be stopped.')
    }
  }

  function handleVoiceOutputChange(enabled) {
    const updated = voiceOutput.setEnabled(enabled)
    setIsVoiceOutputEnabled(enabled)
    saveVoiceRepliesEnabled(enabled)
    setVoiceOutputError(
      updated === false ? 'Voice response could not be stopped.' : '',
    )
    if (!enabled && updated !== false) {
      setIsSpeaking(false)
      setIsSpeechPaused(false)
    }
  }

  function pauseSpeaking() {
    if (voiceOutput.pause()) {
      setIsSpeechPaused(true)
    } else {
      setVoiceOutputError('Voice response could not be paused.')
    }
  }

  function resumeSpeaking() {
    if (voiceOutput.resume()) {
      setIsSpeechPaused(false)
    } else {
      setVoiceOutputError('Voice response could not be resumed.')
    }
  }

  function speakNewAssistantResponse(content) {
    setVoiceOutputError('')
    setIsSpeechPaused(false)
    const started = voiceOutput.speakNewResponse(content, {
      onStart: () => {
        setIsSpeaking(true)
        setIsSpeechPaused(false)
      },
      onEnd: () => {
        setIsSpeaking(false)
        setIsSpeechPaused(false)
      },
      onError: () => {
        setIsSpeaking(false)
        setIsSpeechPaused(false)
        setVoiceOutputError('Voice response could not be played.')
      },
    })
    setIsSpeaking(started)
  }

  function updateProviderRuntimeStatus(provider, status) {
    setProviderAvailability((current) => {
      if (!current?.[provider]) {
        return current
      }
      return {
        ...current,
        [provider]: {
          ...current[provider],
          status,
        },
      }
    })
  }

  useEffect(() => {
    let isCurrent = true

    authApi
      .getCurrentUser()
      .then((user) => {
        if (isCurrent) {
          dispatchAuth({ type: 'session-restored', user })
        }
      })
      .catch(() => {
        if (isCurrent) {
          dispatchAuth({ type: 'session-restored', user: null })
          setAuthNotice(
            "We couldn't check your sign-in. You can continue as a guest or log in again.",
          )
        }
      })

    return () => {
      isCurrent = false
    }
  }, [])

  useEffect(() => {
    if (authState.status === 'checking') {
      return undefined
    }

    let isCurrent = true

    async function loadConversationHistory() {
      setIsLoadingHistory(true)
      setHistoryError('')

      try {
        const savedConversations = await fetchConversations(
          guestSessionId,
          isAuthenticated,
        )
        if (!isCurrent) {
          return
        }

        dispatch({
          type: 'conversations-loaded',
          conversations: savedConversations,
        })

        const mostRecentConversation = savedConversations[0]
        if (mostRecentConversation) {
          const mostRecentConversationId =
            mostRecentConversation.conversation_id
          setLoadingConversationId(mostRecentConversationId)
          const savedMessages = await fetchConversationMessages(
            mostRecentConversationId,
            guestSessionId,
            isAuthenticated,
          )
          if (!isCurrent) {
            return
          }

          dispatch({
            type: 'conversation-opened',
            conversationId: mostRecentConversationId,
            messages: mapConversationMessages(savedMessages),
          })
        }
      } catch (error) {
        if (isCurrent) {
          if (error.status === 401 && isAuthenticated) {
            voiceOutput.stop()
            setIsSpeaking(false)
            dispatchAuth({ type: 'session-expired' })
            dispatch({ type: 'conversation-context-reset' })
            setAuthNotice('Your session expired. You are now using guest mode.')
          } else {
            setHistoryError(
              error.message ||
                'OrthoAI could not load your conversations. Please try again.',
            )
          }
        }
      } finally {
        if (isCurrent) {
          setLoadingConversationId(undefined)
          setIsLoadingHistory(false)
        }
      }
    }

    void loadConversationHistory()

    return () => {
      isCurrent = false
    }
  }, [
    authState.status,
    authState.user?.user_id,
    guestSessionId,
    historyRefreshKey,
    isAuthenticated,
  ])

  async function handleSelectConversation(selectedConversationId) {
    if (
      isAssistantTyping ||
      isLoadingHistory ||
      loadingConversationId === selectedConversationId
    ) {
      return
    }

    stopSpeaking()
    setLoadingConversationId(selectedConversationId)
    setHistoryError('')
    setChatError('')

    try {
      const savedMessages = await fetchConversationMessages(
        selectedConversationId,
        guestSessionId,
        isAuthenticated,
      )
      dispatch({
        type: 'conversation-opened',
        conversationId: selectedConversationId,
        messages: mapConversationMessages(savedMessages),
      })
      if (isMobileLayout) {
        setIsHistoryOpen(false)
      }
    } catch (error) {
      if (error.status === 401 && isAuthenticated) {
        stopSpeaking()
        dispatchAuth({ type: 'session-expired' })
        dispatch({ type: 'conversation-context-reset' })
        setAuthNotice('Your session expired. You are now using guest mode.')
      } else {
        setHistoryError(
          error.message ||
            'OrthoAI could not open that conversation. Please try again.',
        )
      }
    } finally {
      setLoadingConversationId(undefined)
    }
  }

  function handleNewConversation() {
    if (isAssistantTyping || isLoadingHistory || loadingConversationId) {
      return
    }

    stopSpeaking()
    dispatch({ type: 'new-conversation' })
    setChatError('')
    setHistoryError('')
    if (isMobileLayout) {
      setIsHistoryOpen(false)
    }
  }

  async function refreshConversationList() {
    try {
      const savedConversations = await fetchConversations(
        guestSessionId,
        isAuthenticated,
      )
      dispatch({
        type: 'conversations-loaded',
        conversations: savedConversations,
      })
      setHistoryError('')
    } catch (error) {
      if (error.status === 401 && isAuthenticated) {
        stopSpeaking()
        dispatchAuth({ type: 'session-expired' })
        dispatch({ type: 'conversation-context-reset' })
        setAuthNotice('Your session expired. You are now using guest mode.')
      } else {
        setHistoryError(
          error.message ||
            'OrthoAI could not refresh your conversations. Please try again.',
        )
      }
    }
  }

  async function handleSendMessage(
    content,
    attachments = [],
    onAccepted = () => {},
  ) {
    if (isChatBusy || chatSubmissionActiveRef.current) {
      return false
    }

    const requestAISelection = providerSelectionSupported
      ? activeAISelection
        ? {
            mode: activeAISelection.mode,
            provider: activeAISelection.provider,
            ...(selectedModel ? { modelId: selectedModel.id } : {}),
          }
        : undefined
      : undefined
    if (providerAvailability && requestAISelection) {
      const selectedProvider =
        providerAvailability[requestAISelection.provider]
      if (!selectedProvider?.available) {
        setChatError(
          getProviderUnavailableMessage(
            requestAISelection.provider,
            selectedProvider?.reason,
            selectedProvider?.displayName,
          ),
        )
        return false
      }
    }

    const frontendRequestStartedAt = performance.now()
    const abortController = new AbortController()
    chatAbortControllerRef.current = abortController
    let firstTokenRecorded = false
    chatSubmissionActiveRef.current = true
    const newMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content: content || 'Please review the attached orthopedic information.',
      attachments: attachments.map((file) => file.name),
    }

    dispatch({ type: 'user-message-added', message: newMessage })
    setChatError('')
    setIsAssistantTyping(true)

    const isNewConversation = !conversationId
    const assistantMessageId = crypto.randomUUID()
    let hasStreamedResponse = false
    let streamConversationId
    let streamedReply = ''

    try {
      const result = await sendChatMessage(
        content,
        guestSessionId,
        conversationId,
        isAuthenticated,
        attachments,
        {
          onConversationId(id) {
            streamConversationId = id
            dispatch({ type: 'conversation-created', conversationId: id })
            onAccepted()
          },
          onToken(text) {
            if (!firstTokenRecorded) {
              firstTokenRecorded = true
              console.info('OrthoAI frontend timing', {
                stage: 'time_to_first_token',
                provider: requestAISelection?.provider ?? 'backend-configured',
                durationMs:
                  Math.round(
                    (performance.now() - frontendRequestStartedAt) * 10,
                  ) / 10,
              })
            }
            hasStreamedResponse = true
            streamedReply += text
            setIsAssistantStreaming(true)
            dispatch({
              type: 'assistant-message-streamed',
              message: {
                id: assistantMessageId,
                role: 'assistant',
                content: streamedReply,
                sources: [],
              },
            })
          },
        },
        requestAISelection,
        abortController.signal,
      )

      if (!streamConversationId) {
        dispatch({
          type: 'conversation-created',
          conversationId: result.conversationId,
        })
        onAccepted()
      }
      const assistantMessage = {
        id: assistantMessageId,
        role: 'assistant',
        content: result.reply,
        sources: result.sources,
      }
      dispatch({
        type: hasStreamedResponse
          ? 'assistant-message-streamed'
          : 'assistant-message-added',
        message: assistantMessage,
      })
      if (requestAISelection?.provider) {
        updateProviderRuntimeStatus(requestAISelection.provider, 'available')
      }
      speakNewAssistantResponse(result.reply)

      if (isNewConversation) {
        void refreshConversationList()
      }
      return true
    } catch (error) {
      if (!streamConversationId) {
        dispatch({
          type: 'user-message-removed',
          messageId: newMessage.id,
        })
      }
      if (hasStreamedResponse) {
        dispatch({
          type: 'assistant-message-removed',
          messageId: assistantMessageId,
        })
      }
      if (isNewConversation && streamConversationId) {
        void refreshConversationList()
      }
      if (abortController.signal.aborted || error?.name === 'AbortError') {
        return false
      }
      if (error.status === 401 && isAuthenticated) {
        stopSpeaking()
        dispatchAuth({ type: 'session-expired' })
        dispatch({ type: 'conversation-context-reset' })
        setAuthNotice('Your session expired. You are now using guest mode.')
      } else {
        if (error.providerStatus) {
          updateProviderRuntimeStatus(
            error.providerStatus.provider,
            error.providerStatus.status,
          )
        }
        setChatError(
          error.message ||
            'OrthoAI could not send your message. Please try again.',
        )
      }
      return false
    } finally {
      console.info('OrthoAI frontend timing', {
        stage: 'send_to_response_completion',
        provider: requestAISelection?.provider ?? 'backend-configured',
        durationMs:
          Math.round((performance.now() - frontendRequestStartedAt) * 10) / 10,
      })
      setIsAssistantTyping(false)
      setIsAssistantStreaming(false)
      chatSubmissionActiveRef.current = false
      if (chatAbortControllerRef.current === abortController) {
        chatAbortControllerRef.current = null
      }
    }
  }

  function handleStopGeneration() {
    chatAbortControllerRef.current?.abort()
  }

  async function handleAuthentication(form) {
    stopSpeaking()
    setIsAuthSubmitting(true)
    setAuthFormError('')
    setAuthNotice('')

    try {
      const result =
        form.mode === 'register'
          ? await registerAndClaimGuestHistory({
              api: authApi,
              name: form.name,
              email: form.email,
              password: form.password,
              guestSessionId,
            })
          : await loginAndClaimGuestHistory({
              api: authApi,
              email: form.email,
              password: form.password,
              guestSessionId,
            })

      dispatchAuth({ type: 'signed-in', user: result.user })
      dispatch({ type: 'conversation-context-reset' })
      setGuestTransferError(result.transferError)
      setAuthPanelMode('')
      setHistoryError('')
    } catch (error) {
      if (error instanceof AccountCreatedSignInError) {
        setAuthPanelMode('login')
        setAuthFormError(error.message)
      } else {
        setAuthFormError(
          error.message || 'OrthoAI could not sign you in. Please try again.',
        )
      }
    } finally {
      setIsAuthSubmitting(false)
    }
  }

  async function handleLogout() {
    stopSpeaking()
    setIsLoggingOut(true)
    setAuthNotice('')
    try {
      await authApi.logout()
      dispatchAuth({ type: 'signed-out' })
      dispatch({ type: 'conversation-context-reset' })
      setGuestTransferError('')
      setHistoryError('')
      setChatError('')
    } catch (error) {
      setAuthNotice(
        error.message || 'OrthoAI could not log you out. Please try again.',
      )
    } finally {
      setIsLoggingOut(false)
    }
  }

  async function handleRetryGuestTransfer() {
    setIsTransferRetrying(true)
    try {
      await authApi.claimGuestConversations(guestSessionId)
      setGuestTransferError('')
      setHistoryRefreshKey((key) => key + 1)
    } catch {
      setGuestTransferError(GUEST_TRANSFER_ERROR)
    } finally {
      setIsTransferRetrying(false)
    }
  }

  const isAuthChecking = authState.status === 'checking'
  const providerSelectionSupported =
    providerSelectionStatus === 'supported'
  const activeAISelection = configuredProvider
    ? providerSelectionSupported
      ? aiSelection ?? getDefaultAISelection(configuredProvider)
      : getDefaultAISelection(configuredProvider)
    : undefined
  const providerModelGroups = getProviderModelGroups(
    modelCatalog,
    providerAvailability,
    activeAISelection?.mode,
  )
  const localProviderGroups = getProviderModelGroups(
    modelCatalog,
    providerAvailability,
    'local',
  )
  const selectedProviderGroup = providerModelGroups.find(
    (group) => group.provider === activeAISelection?.provider,
  )
  const ragReadinessWarning = getRagReadinessWarning(
    providerAvailability?.ragEmbedding,
  )
  const selectedModel = selectedProviderGroup?.models.find(
    (model) =>
      selectedProviderGroup.available &&
      model.available === true &&
      model.id === activeAISelection?.modelId,
  )
  const combinedSelectionValue = getCombinedSelectionValue(
    activeAISelection,
    providerModelGroups,
  )

  function updateAISelection(nextSelection) {
    setAISelection(nextSelection)
    saveAISelection(nextSelection)
  }

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="app-header__brand">
          <button
            aria-expanded={isHistoryOpen}
            aria-label={
              isHistoryOpen
                ? 'Hide conversation history'
                : 'Show conversation history'
            }
            className="sidebar-toggle"
            onClick={() => setIsHistoryOpen((open) => !open)}
            type="button"
          >
            <svg aria-hidden="true" viewBox="0 0 24 24">
              <path d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>
          <a className="brand" href="/" aria-label="OrthoAI home">
            <span className="brand-mark" aria-hidden="true">
              O
            </span>
            <span>OrthoAI</span>
          </a>
        </div>
        <div className="header-controls">
          {activeAISelection && (
            <div className="ai-mode-controls">
              <select
                aria-label="AI processing mode"
                disabled={
                  !providerSelectionSupported || !providerAvailability || isChatBusy
                }
                onChange={(event) => {
                  const mode = event.target.value
                  const providerGroups = getProviderModelGroups(
                    modelCatalog,
                    providerAvailability,
                    mode,
                  )
                  const providerGroup =
                    providerGroups.find(
                      (group) =>
                        group.provider === aiSelection?.provider &&
                        group.available,
                    ) ??
                    providerGroups.find((group) => group.available) ??
                    providerGroups.find(
                      (group) =>
                        group.provider ===
                        (mode === 'local' ? 'ollama' : configuredProvider),
                    ) ??
                    providerGroups[0]
                  const model = providerGroup?.models.find(
                    (entry) =>
                      providerGroup.available &&
                      entry.available === true &&
                      entry.id === aiSelection?.modelId,
                  )

                  if (providerGroup) {
                    updateAISelection({
                      mode,
                      provider: providerGroup.provider,
                      ...(model ? { modelId: model.id } : {}),
                    })
                    return
                  }

                  const defaultSelection = getDefaultAISelection(
                    mode === 'local'
                      ? 'ollama'
                      : configuredProvider === 'ollama'
                        ? 'gemini'
                        : configuredProvider,
                  )
                  updateAISelection(defaultSelection)
                }}
                value={activeAISelection.mode}
              >
                <option value="cloud">Cloud</option>
                <option
                  disabled={
                    !localProviderGroups.some((group) => group.enabled)
                  }
                  value="local"
                >
                  Local
                </option>
              </select>
              <select
                aria-label="AI provider and model"
                disabled={
                  !providerSelectionSupported ||
                  !providerAvailability ||
                  isChatBusy
                }
                onChange={(event) => {
                  const selection = getAISelectionFromCombinedValue(
                    event.target.value,
                    providerModelGroups,
                    activeAISelection.mode,
                  )
                  if (selection) {
                    updateAISelection(selection)
                  }
                }}
                value={combinedSelectionValue}
              >
                <option value="">Choose provider and model</option>
                {providerModelGroups.map((group) => (
                  <optgroup
                    key={group.provider}
                    label={getProviderStatusLabel(
                      {
                        ...providerAvailability?.[group.provider],
                        displayName: group.displayName,
                        id: group.provider,
                      },
                      group.status,
                    )}
                  >
                    <option
                      disabled={!group.available}
                      value={getCombinedSelectionValue(
                        { provider: group.provider },
                        [group],
                      )}
                    >
                      Provider default model
                    </option>
                    {group.models.map((model) => (
                      <option
                        key={model.id}
                        disabled={!group.available || model.available !== true}
                        value={model.id}
                      >
                        {getModelOptionLabel(model)}
                      </option>
                    ))}
                    {!group.models.length && (
                      <option disabled value={`@no-models:${group.provider}`}>
                        No models configured
                      </option>
                    )}
                  </optgroup>
                ))}
              </select>
            </div>
          )}
          {isAuthenticated ? (
            <div className="auth-controls">
              <span className="auth-controls__name">
                {authState.user?.name}
              </span>
              <button
                className="auth-controls__button auth-controls__button--quiet"
                disabled={isAuthChecking || isChatBusy || isLoggingOut}
                onClick={handleLogout}
                type="button"
              >
                {isLoggingOut ? 'Logging out...' : 'Log out'}
              </button>
            </div>
          ) : (
            <div className="auth-controls">
              <button
                className="auth-controls__button auth-controls__button--quiet"
                disabled={isAuthChecking || isChatBusy}
                onClick={() => {
                  setAuthFormError('')
                  setAuthPanelMode('login')
                }}
                type="button"
              >
                Log in
              </button>
              <button
                aria-label="Create account"
                className="auth-controls__button"
                disabled={isAuthChecking || isChatBusy}
                onClick={() => {
                  setAuthFormError('')
                  setAuthPanelMode('register')
                }}
                type="button"
              >
                <span className="auth-controls__desktop-label">
                  Create account
                </span>
                <span className="auth-controls__mobile-label">Sign up</span>
              </button>
            </div>
          )}
        </div>
      </header>

      {providerSelectionStatus === 'unsupported' && (
        <div className="app-notice" role="status">
          <span>
            This backend does not support provider selection yet. Chat is using
            its configured provider; update or restart the backend to enable
            switching.
          </span>
        </div>
      )}
      {providerSelectionStatus === 'unavailable' && (
        <div className="app-notice" role="status">
          <span>
            Provider settings could not be checked. Chat will use the
            backend-configured provider; switching is disabled.
          </span>
        </div>
      )}
      {providerSelectionSupported &&
        providerAvailability &&
        activeAISelection &&
        !providerAvailability[activeAISelection.provider]?.available && (
          <div className="app-notice" role="status">
            <span>
              {getProviderUnavailableMessage(
                activeAISelection.provider,
                providerAvailability[activeAISelection.provider]?.reason,
                providerAvailability[activeAISelection.provider]?.displayName,
              )}
            </span>
          </div>
        )}
      {authNotice && (
        <div className="app-notice" role="alert">
          <span>{authNotice}</span>
          <button type="button" onClick={() => setAuthNotice('')}>
            Dismiss
          </button>
        </div>
      )}
      {guestTransferError && isAuthenticated && (
        <div className="app-notice app-notice--transfer" role="alert">
          <span>{guestTransferError}</span>
          <button
            type="button"
            disabled={isTransferRetrying}
            onClick={handleRetryGuestTransfer}
          >
            {isTransferRetrying ? 'Retrying...' : 'Retry transfer'}
          </button>
        </div>
      )}

      <div className="chat-workspace">
        {isMobileLayout && isHistoryOpen && (
          <button
            aria-label="Close conversation history"
            className="sidebar-backdrop"
            onClick={() => setIsHistoryOpen(false)}
            type="button"
          />
        )}
        <ConversationHistory
          isOpen={isHistoryOpen}
          conversations={conversations}
          activeConversationId={conversationId}
          isLoading={isLoadingHistory}
          loadingConversationId={loadingConversationId}
          error={historyError}
          onSelectConversation={handleSelectConversation}
          onNewConversation={handleNewConversation}
          onClose={() => setIsHistoryOpen(false)}
        />

        <main className="chat-panel" aria-label="Orthopedic chat">
          <div
            className="message-list"
            aria-label="Conversation"
            aria-live="polite"
            ref={messageListRef}
          >
            {messages.length === 0 &&
              !isAssistantTyping &&
              !isLoadingHistory && (
                <div className="empty-state">
                  <span className="empty-state__mark" aria-hidden="true">
                    O
                  </span>
                </div>
              )}
            {messages.map((message) => (
              <MessageBubble key={message.id} message={message} />
            ))}
            {isAssistantTyping && !isAssistantStreaming && <TypingIndicator />}
          </div>

          {chatError && (
            <p className="chat-error" role="alert">
              {chatError}
            </p>
          )}
          {ragReadinessWarning && (
            <p className="ai-mode-warning" role="status">
              {ragReadinessWarning}
            </p>
          )}
          <MessageComposer
            key={`${authState.status}:${authState.user?.user_id ?? 'guest'}`}
            isSubmitting={isChatBusy}
            isGenerating={isAssistantTyping}
            onSendMessage={handleSendMessage}
            onStopGeneration={handleStopGeneration}
            isVoiceOutputEnabled={isVoiceOutputEnabled}
            aiMode={activeAISelection?.mode}
            aiProvider={activeAISelection?.provider}
            isVoiceOutputSupported={voiceOutput.supported}
            isSpeaking={isSpeaking}
            isSpeechPaused={isSpeechPaused}
            lastAssistantResponse={lastAssistantResponse}
            voiceOutputError={voiceOutputError}
            onVoiceOutputChange={handleVoiceOutputChange}
            onPlaySpeaking={speakNewAssistantResponse}
            onPauseSpeaking={pauseSpeaking}
            onResumeSpeaking={resumeSpeaking}
            onStopSpeaking={stopSpeaking}
          />

          <p className="medical-note">General information, not a diagnosis.</p>
        </main>
      </div>

      {authPanelMode && (
        <AuthPanel
          mode={authPanelMode}
          isSubmitting={isAuthSubmitting}
          error={authFormError}
          onClose={() => {
            if (!isAuthSubmitting) {
              setAuthPanelMode('')
              setAuthFormError('')
            }
          }}
          onModeChange={(mode) => {
            setAuthFormError('')
            setAuthPanelMode(mode)
          }}
          onSubmit={handleAuthentication}
        />
      )}
    </div>
  )
}

export default App
