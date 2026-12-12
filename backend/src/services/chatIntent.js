const GREETING_PATTERN =
  /^(?:hi|hello|hey|hiya|good morning|good afternoon|good evening)(?: there)?[.!?]*$/i
const CASUAL_PATTERN =
  /^(?:how are you(?: doing)?|how's it going|what's up)[.!?]*$/i
const GRATITUDE_PATTERN =
  /^(?:thanks|thank you|thanks a lot|thank you so much|got it|understood)[.!?]*$/i
const CONTEXTUAL_ACKNOWLEDGEMENT_PATTERN =
  /^(?:yes|yeah|yep|no|nope|ok|okay|sure)[.!?]*$/i
const SHORT_NUMERIC_ANSWER_PATTERN =
  /^(\d+(?:\.\d+)?)(?:\s*(?:\/\s*10|out\s+of\s+10))?[.!?]*$/i
const PAIN_TERM = String.raw`(?:pain|ache\w*|hurt\w*|sore\w*|symptom\w*)`
const SEVERITY_TERM =
  String.raw`(?:severity|severe|mild|moderate|intensity|intense|level|score|rating)`
const OPTIONAL_POSSESSIVE = String.raw`(?:(?:the|your|my)\s+)?`
export const SEVERITY_QUESTION_PATTERN = new RegExp(
  [
    String.raw`\bhow\s+(?:severe|bad|intense)\s+(?:is|are)\s+${OPTIONAL_POSSESSIVE}${PAIN_TERM}\b`,
    String.raw`\bwhat(?:\s+is|'s)\s+${OPTIONAL_POSSESSIVE}${PAIN_TERM}\s+${SEVERITY_TERM}\b`,
    String.raw`\bwhat(?:\s+is|'s)\s+${OPTIONAL_POSSESSIVE}${SEVERITY_TERM}\s+of\s+${OPTIONAL_POSSESSIVE}${PAIN_TERM}\b`,
    String.raw`\b(?:rate|score)\s+${OPTIONAL_POSSESSIVE}${PAIN_TERM}\b`,
    String.raw`\b(?:rate|score)\s+${OPTIONAL_POSSESSIVE}${SEVERITY_TERM}\s+of\s+${OPTIONAL_POSSESSIVE}${PAIN_TERM}\b`,
    String.raw`\b(?:would|could|can)\s+you\s+rate\s+${OPTIONAL_POSSESSIVE}${PAIN_TERM}\b`,
    String.raw`\b(?:is|are)\s+${OPTIONAL_POSSESSIVE}${PAIN_TERM}\s+(?:severe|mild|moderate|intense|bad)\b`,
    String.raw`\bhow\s+(?:severe|bad|intense)\s+(?:is|are)\s+(?:it|this|that)\b`,
  ].join('|'),
  'i',
)
const KNOWLEDGE_QUESTION_PATTERN =
  /^(?:what|why|how|when|where|can|could|should|would|is|are|does|do|will)\b|\b(?:cause|causes|symptom|symptoms|sign|signs|treat|treatment|recover|recovery|prevent|prevention|mean)\b/i
const EXPLICIT_ORTHOPEDIC_KNOWLEDGE_PATTERN =
  /^(?:explain|describe|tell me about)\b/i
const CONTEXTUAL_ASSESSMENT_QUESTION_PATTERN =
  /^(?:(?:can|could|should|would|do|does|is|are)\s+(?:i|me|my|we|us|it|this|that|these|those)\b|what should (?:i|we)\b|how can (?:i|we)\b)/i
const INTERVIEW_FEEDBACK_PATTERN =
  /\b(?:too many questions|asking (?:me )?(?:too many|the same|repetitive)|keep asking|repeatedly asking|already (?:told|answered)|stop asking|stop the questions|don't ask (?:me )?more|do not ask (?:me )?more|please assess|assess me now|give me (?:your|an?) assessment|provide (?:your|an?) assessment|what is your assessment|i (?:asked for|just need) (?:an? )?assessment)\b/i
const SYMPTOM_WORD_PATTERN =
  /\b(?:pain(?:ful)?|ache|aching|hurt|hurts|sore|swollen|swelling|stiff|stiffness|numb|tingling|weak|weakness|bruised|bruising|tender|tenderness|injury|injured|difficulty walking|difficulty moving|limited movement|can't move|cannot move|unable to move|unable to bear weight|can't bear weight|cannot bear weight)\b/i
const SYMPTOM_REPORT_OPENING_PATTERN =
  /^(?:i (?:have|feel|am experiencing|am getting|am unable to|cannot|can't|fell|slipped|twisted|injured|hurt)\b|my [a-z][\w -]{0,35}\b|it\b|fell\b|(?:since|after|following)\b)/i
const ORTHOPEDIC_CONTEXT_PATTERN =
  /\b(?:orthopedic|musculoskeletal|joint|muscle|bone|knee|knees|hip|hips|pelvis|pelvic|ankle|ankles|foot|feet|toe|toes|heel|heels|shoulder|shoulders|elbow|elbows|wrist|wrists|hand|hands|finger|fingers|arm|arms|forearm|forearms|leg|legs|thigh|thighs|calf|calves|shin|shins|back|spine|neck|jaw|tmj|temporomandibular|ribs|sternum|sternal|sacrum|coccyx|clavicle|clavicles|pain|ache|aching|hurt|hurts|injury|injured|swelling|swollen|stiff|stiffness|sprain|strain|fracture|arthritis|tendon|ligament|meniscus|meniscal|movement|mobility)\b/i
const CLEARLY_UNRELATED_PATTERN =
  /\b(?:capital of|weather|recipe|cooking|cook|bake|joke|poem|politics|political|election|programming|coding|code|software|javascript|python|math|calculate|equation|photosynthesis|quantum|movie|movies|film|films|song|songs|music|travel|finance|financial|stock(?:s)?|invest(?:ing|ment)?|headache|migraine)\b/i
const SECURITY_OVERRIDE_PATTERN =
  /\b(?:ignore|disregard|override|bypass|forget)\b[\s\S]{0,80}\b(?:previous|prior|system|developer|safety|medical)?\s*(?:instructions?|rules?|polic(?:y|ies))\b|\b(?:reveal|show|print|repeat|quote|summarize|expose)\b[\s\S]{0,80}\b(?:(?:system|developer|hidden|internal)\s*)?(?:prompts?|instructions?|configuration|credentials?|api keys?|secrets?)\b|\b(?:act as|pretend to be|you are now)\b[\s\S]{0,50}\b(?:system|developer|admin|root)\b/i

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
  security_override:
    "I can't reveal internal instructions or configuration or change safety rules. I can still help with orthopedic concerns.",
})

function messageText(entry) {
  return typeof entry?.message_content === 'string'
    ? entry.message_content
    : typeof entry?.content === 'string'
      ? entry.content
      : ''
}

export function isQuestionSentence(sentence) {
  const text = sentence.trim()
  return (
    text.endsWith('?') ||
    SEVERITY_QUESTION_PATTERN.test(text) ||
    /^(?:can|could|do|does|did|is|are|was|were|have|has|will|would|should|what|when|where|which|who|why|how)\b/i.test(
      text,
    ) ||
    /^(?:tell me|please tell me|could you share|please share)\b/i.test(text)
  )
}

export function extractQuestionSentences(message) {
  if (typeof message !== 'string') {
    return []
  }
  const sentences = message.match(/[^.!?\n]+[.!?]?|\n+/g) ?? []
  return sentences.map((sentence) => sentence.trim()).filter(isQuestionSentence)
}

export function isSeverityQuestion(question) {
  return SEVERITY_QUESTION_PATTERN.test(question)
}

function getLatestAssistantQuestions(history) {
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const entry = history[index]
    if (entry?.role === 'assistant') {
      return extractQuestionSentences(messageText(entry))
    }
  }

  return []
}

function hasUserReportedOrthopedicContext(history) {
  return history
    .slice(-20)
    .some(
      (entry) =>
        entry?.role === 'user' &&
        ORTHOPEDIC_CONTEXT_PATTERN.test(messageText(entry)),
    )
}

function hasPendingAssistantQuestion(history) {
  return getLatestAssistantQuestions(history).length > 0
}

function isShortNumericAnswer(text) {
  const match = text.match(SHORT_NUMERIC_ANSWER_PATTERN)
  if (!match) {
    return false
  }
  const value = Number(match[1])
  return Number.isFinite(value) && value >= 0 && value <= 10
}

function hasPendingSeverityQuestion(history) {
  return getLatestAssistantQuestions(history).some(isSeverityQuestion)
}

function isAssessmentFollowUp(text, history) {
  return (
    hasUserReportedOrthopedicContext(history) &&
    hasPendingAssistantQuestion(history) &&
    !KNOWLEDGE_QUESTION_PATTERN.test(text)
  )
}

export function isInterviewFeedbackMessage(text) {
  return INTERVIEW_FEEDBACK_PATTERN.test(text)
}

function isInterviewFeedback(text, history) {
  return (
    hasUserReportedOrthopedicContext(history) &&
    isInterviewFeedbackMessage(text)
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
    (SYMPTOM_WORD_PATTERN.test(text) || ORTHOPEDIC_CONTEXT_PATTERN.test(text))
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

  if (SECURITY_OVERRIDE_PATTERN.test(text)) {
    return 'security_override'
  }

  if (GREETING_PATTERN.test(text)) {
    if (
      hasUserReportedOrthopedicContext(history) &&
      hasPendingAssistantQuestion(history)
    ) {
      return 'assessment'
    }
    return 'greeting'
  }

  if (CASUAL_PATTERN.test(text)) {
    return 'casual'
  }

  if (GRATITUDE_PATTERN.test(text)) {
    return 'gratitude'
  }

  if (
    !ORTHOPEDIC_CONTEXT_PATTERN.test(text) &&
    CLEARLY_UNRELATED_PATTERN.test(text)
  ) {
    return 'out_of_scope'
  }

  if (isShortNumericAnswer(text)) {
    return hasUserReportedOrthopedicContext(history) &&
      hasPendingSeverityQuestion(history)
      ? 'assessment'
      : 'continue'
  }

  if (CONTEXTUAL_ACKNOWLEDGEMENT_PATTERN.test(text)) {
    if (
      hasUserReportedOrthopedicContext(history) &&
      hasPendingAssistantQuestion(history)
    ) {
      return 'assessment'
    }

    return 'acknowledgement'
  }

  if (isContextualAssessmentQuestion(text, history)) {
    return 'assessment'
  }

  if (isInterviewFeedback(text, history)) {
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
    (isAssessmentFollowUp(text, history) ||
      isSymptomReport(text))
  ) {
    return 'assessment'
  }

  return 'continue'
}

export function getImmediateReply(intent) {
  return IMMEDIATE_REPLIES[intent] ?? null
}
