const GREETING_PATTERN =
  /^(?:hi|hello|hey|hiya|good morning|good afternoon|good evening)(?: there)?[.!?]*$/i
const CASUAL_PATTERN =
  /^(?:how are you(?: doing)?|how's it going|what's up)[.!?]*$/i
const GRATITUDE_PATTERN =
  /^(?:thanks|thank you|thanks a lot|thank you so much|got it|understood)[.!?]*$/i
const CONTEXTUAL_ACKNOWLEDGEMENT_PATTERN =
  /^(?:yes|yeah|yep|no|nope|ok|okay|sure)[.!?]*$/i
const KNOWLEDGE_QUESTION_PATTERN =
  /^(?:what|why|how|when|where|can|could|should|would|is|are|does|do|will)\b|\b(?:cause|causes|symptom|symptoms|sign|signs|treat|treatment|recover|recovery|prevent|prevention|mean)\b/i
const EXPLICIT_ORTHOPEDIC_KNOWLEDGE_PATTERN =
  /^(?:explain|describe|tell me about)\b/i
const CONTEXTUAL_ASSESSMENT_QUESTION_PATTERN =
  /^(?:(?:can|could|should|would|do|does|is|are)\s+(?:i|me|my|we|us|it|this|that|these|those)\b|what should (?:i|we)\b|how can (?:i|we)\b)/i
const SYMPTOM_WORD_PATTERN =
  /\b(?:pain(?:ful)?|ache|aching|hurt|hurts|sore|swollen|swelling|stiff|stiffness|numb|tingling|weak|weakness|bruised|bruising|tender|tenderness|injury|injured|difficulty walking|difficulty moving|limited movement|can't move|cannot move|unable to move|unable to bear weight|can't bear weight|cannot bear weight)\b/i
const SYMPTOM_REPORT_OPENING_PATTERN =
  /^(?:i (?:have|feel|am experiencing|am getting|am unable to|cannot|can't|fell|slipped|twisted|injured|hurt)\b|my [a-z][\w -]{0,35}\b|it\b|fell\b|(?:since|after|following)\b)/i
const ORTHOPEDIC_CONTEXT_PATTERN =
  /\b(?:orthopedic|musculoskeletal|joint|muscle|bone|knee|knees|hip|hips|ankle|ankles|foot|feet|toe|toes|heel|heels|shoulder|shoulders|elbow|elbows|wrist|wrists|hand|hands|finger|fingers|arm|arms|leg|legs|back|spine|neck|pain|ache|aching|hurt|hurts|injury|injured|swelling|swollen|stiff|stiffness|sprain|strain|fracture|arthritis|tendon|ligament|meniscus|meniscal|movement|mobility)\b/i
const CLEARLY_UNRELATED_PATTERN =
  /\b(?:capital of|weather|recipe|cooking|cook|bake|joke|poem|politics|political|election|programming|coding|code|software|javascript|python|math|calculate|equation|photosynthesis|quantum|movie|movies|film|films|song|songs|music|travel|stock market|investing|investment)\b/i

const IMMEDIATE_REPLIES = Object.freeze({
  greeting:
    "Hi! I can help with orthopedic and muscle or joint concerns. What would you like to ask?",
  casual:
    "I'm here to help with orthopedic concerns. What would you like to ask?",
  gratitude: "You're welcome!",
  acknowledgement:
    "Got it. What orthopedic question can I help you with?",
  out_of_scope:
    "I can help with orthopedic and muscle or joint concerns, but not that topic.",
})

function messageText(entry) {
  return typeof entry?.message_content === 'string'
    ? entry.message_content
    : typeof entry?.content === 'string'
      ? entry.content
      : ''
}

function hasOrthopedicContext(history) {
  return history
    .slice(-6)
    .some((entry) => ORTHOPEDIC_CONTEXT_PATTERN.test(messageText(entry)))
}

function hasUserReportedOrthopedicContext(history) {
  return history
    .slice(-6)
    .some(
      (entry) =>
        entry?.role === 'user' &&
        ORTHOPEDIC_CONTEXT_PATTERN.test(messageText(entry)),
    )
}

function hasPendingAssistantQuestion(history) {
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const entry = history[index]
    if (entry?.role === 'assistant') {
      return messageText(entry).includes('?')
    }
  }

  return false
}

function isShortAssessmentAnswer(text, history) {
  const wordCount = text.match(/\b[\w'-]+\b/g)?.length ?? 0
  return (
    wordCount <= 8 &&
    hasOrthopedicContext(history) &&
    hasPendingAssistantQuestion(history) &&
    !KNOWLEDGE_QUESTION_PATTERN.test(text)
  )
}

function isContextualAssessmentQuestion(text, history) {
  const wordCount = text.match(/\b[\w'-]+\b/g)?.length ?? 0
  return (
    wordCount <= 14 &&
    hasUserReportedOrthopedicContext(history) &&
    CONTEXTUAL_ASSESSMENT_QUESTION_PATTERN.test(text)
  )
}

function isSymptomReport(text) {
  return (
    SYMPTOM_REPORT_OPENING_PATTERN.test(text) &&
    SYMPTOM_WORD_PATTERN.test(text)
  )
}

export function classifyMessageIntent({
  message,
  history = [],
  hasAttachments = false,
}) {
  if (hasAttachments) {
    return 'continue'
  }

  const text = typeof message === 'string' ? message.trim() : ''

  if (GREETING_PATTERN.test(text)) {
    return 'greeting'
  }

  if (CASUAL_PATTERN.test(text)) {
    return 'casual'
  }

  if (GRATITUDE_PATTERN.test(text)) {
    return 'gratitude'
  }

  if (CONTEXTUAL_ACKNOWLEDGEMENT_PATTERN.test(text)) {
    if (
      hasOrthopedicContext(history) ||
      hasPendingAssistantQuestion(history)
    ) {
      return 'assessment'
    }

    return 'acknowledgement'
  }

  if (isContextualAssessmentQuestion(text, history)) {
    return 'assessment'
  }

  if (
    EXPLICIT_ORTHOPEDIC_KNOWLEDGE_PATTERN.test(text) &&
    ORTHOPEDIC_CONTEXT_PATTERN.test(text)
  ) {
    return 'continue'
  }

  if (
    !KNOWLEDGE_QUESTION_PATTERN.test(text) &&
    (isShortAssessmentAnswer(text, history) ||
      isSymptomReport(text))
  ) {
    return 'assessment'
  }

  if (
    !ORTHOPEDIC_CONTEXT_PATTERN.test(text) &&
    CLEARLY_UNRELATED_PATTERN.test(text)
  ) {
    return 'out_of_scope'
  }

  return 'continue'
}

export function getImmediateReply(intent) {
  return IMMEDIATE_REPLIES[intent] ?? null
}
