import {
  extractQuestionSentences,
  isInterviewFeedbackMessage,
  isQuestionSentence,
  isSeverityQuestion,
  SEVERITY_QUESTION_PATTERN,
} from './chatIntent.js'

const MAX_ROUTINE_QUESTIONS = 7
const GREETING_PATTERN =
  /^(?:hi|hello|hey|hiya|good morning|good afternoon|good evening)(?: there)?[.!?]*$/i
const ACKNOWLEDGEMENT_PATTERN =
  /^(?:thanks|thank you|thanks a lot|thank you so much|got it|understood|okay|ok)[.!?]*$/i
const SYMPTOM_PATTERN =
  /\b(?:pain\w*|ache\w*|hurt\w*|sore\w*|swelling|swollen|stiff\w*|numb\w*|tingling|weak\w*|injur\w*|locked|locking)\b/i
const DIRECT_FUNCTIONAL_REPORT_PATTERN =
  /\b(?:can|cannot|can't|unable to|able to|difficult to|difficulty)\s+(?:walk|bear weight|put weight|stand|bend|straighten|raise|lift|turn|rotate)\b|\b(?:walking|standing|bending|straightening|raising|lifting)\s+(?:is|feels)\s+(?:difficult|easy|normal|painful)\b/i
const NEW_COMPLAINT_OPENING_PATTERN =
  /^(?:(?:also|now|new issue|another issue|separate concern|different issue)\b|i also have\b|my\b|i have\b|i'm having\b)/i
const EXPLICIT_NEW_ISSUE_PATTERN =
  /\b(?:new issue|another issue|separate concern|different issue|new complaint|new episode|new injury|new pain)\b|\b(?:pain\w*|ache\w*|hurt\w*|swell\w*|stiff\w*|numb\w*|tingl\w*|weak\w*)\s+(?:is|are|feels?)?\s+new\b/i
const RECURRENT_SYMPTOM_PATTERN =
  /\b(?:again|came back|come back|returned|returning|recurred|recurring|started again|starting again|back again)\b/i
const NEW_ONSET_PATTERN =
  /\b(?:new|sudden(?:ly)?|started|began|developed|came on)\b.{0,35}\b(?:pain\w*|ache\w*|hurt\w*|swell\w*|stiff\w*|numb\w*|tingl\w*|weak\w*)\b|\b(?:pain\w*|ache\w*|hurt\w*|swell\w*|stiff\w*|numb\w*|tingl\w*|weak\w*)\b.{0,35}\b(?:started|began|developed|came on)\b/i
const RESOLVED_SYMPTOM_PATTERN =
  /\b(?:(?:pain\w*|ache\w*|swelling|swollen|numbness|numb|weakness|weak|stiffness|stiff|tingling|symptoms?)\s+(?:(?:has|have|is|are|was|were)\s+(?:now\s+)?)?(?:resolved|gone|cleared|stopped|went away|no longer (?:there|present|happening))|(?:no longer|no more|not experiencing|don't have|do not have|don't feel|do not feel|don't experience|do not experience)\s+(?:(?:have|feel|experience|experiencing|any|the)\s+)*(?:pain\w*|ache\w*|swelling|numbness|weakness|stiffness|tingling|symptoms?|it|them)|back to normal|all better|normal now)\b/i
const RADIATING_PAIN_PATTERN =
  /\b(?:radiat\w*|shoot\w*|travel(?:s|ing)? down|spread\w* to)\b/i
const UNCERTAIN_ANSWER_PATTERN =
  /\b(?:not sure|unsure|don't know|do not know|can't tell|cannot tell|uncertain|maybe)\b/i
const CORRECTION_PATTERN =
  /\b(?:actually|correction|i meant|i mean|not .{1,35} but|rather|sorry,? i)\b/i
const NEGATION_NEAR_TOPIC_PATTERN =
  /\b(?:no|not|never|without)\s+(?:(?:any|new|the|a|an|my|your|their|his|her|its|currently)\s+)?$|\b(?:don't|do not|doesn't|does not|haven't|have not|isn't|is not)\s+(?:(?:have|has|any|the|a|an|my|your|their|his|her|its|currently)\s+){0,2}$/i

const BODY_PART_PATTERNS = Object.freeze([
  ['knee', /\b(?:knees?|kneecaps?|patellae?)\b/i],
  ['shoulder', /\b(?:shoulders?|rotator cuff|scapulae?)\b/i],
  ['wrist', /\b(?:wrists?|carpals?|scaphoid)\b/i],
  ['hand', /\b(?:hands?|fingers?|thumbs?|phalanges)\b/i],
  ['elbow', /\b(?:elbows?|olecranon)\b/i],
  ['hip', /\b(?:hips?|pelvis|pelvic)\b/i],
  ['ankle', /\b(?:ankles?|malleoli?|achilles)\b/i],
  ['foot', /\b(?:feet|foot|toes?|heels?|plantar)\b/i],
  ['back', /\b(?:backs?|spines?|vertebrae?|lumbar|thoracic)\b/i],
  ['neck', /\b(?:necks?|cervical)\b/i],
  ['arm', /\b(?:arms?|forearms?)\b/i],
  ['leg', /\b(?:legs?|thighs?|calves?|shins?)\b/i],
  ['jaw', /\b(?:jaws?|temporomandibular|tmj)\b/i],
  ['ribs', /\b(?:ribs?|sternum|chest wall)\b/i],
  ['tailbone', /\b(?:sacrum|sacral|coccyx|tailbone|buttocks?)\b/i],
])

const QUESTION_TOPICS = Object.freeze([
  [
    'mobility',
    /\b(?:can(?:not|'t)?(?: still)? walk|able to walk|walk normally|walk comfortably|difficulty walking|(?:is )?walking (?:is )?(?:difficult|hard|limited)|difficult to walk|hard to walk|trouble walking|hard to bear weight|bear weight|put weight|stand on (?:it|the leg|the foot)|take steps|able to stand|unable to stand|ambulat\w*|limp\w*)\b/i,
  ],
  ['body_part_movement', /\b(?:move|movement)\s+(?:your|the|my)?\s*(?:hands?|fingers?|thumbs?|arms?|elbows?|shoulders?|legs?|knees?|ankles?|feet|toes?|wrists?|necks?|backs?)\b/i],
  ['joint_locking', /\b(?:lock(?:ed|ing)?|stuck|jam(?:med)?)\b/i],
  ['mechanical_clicking', /\b(?:click(?:s|ed|ing)?|catch(?:es|ed|ing)?)\b/i],
  ['range_of_motion', /\b(?:bend|straighten|raise|lift|rotate|turn|flex|extend|range of motion)\b/i],
  ['time_course', /\b(?:when did|when was|how did it start|how long|how many days|how many weeks|how many months|since when|start(?:ed)?|began|sudden(?:ly)?|gradual(?:ly)?|yesterday|today|minutes?|hours?|days?|weeks?|months?)\b/i],
  ['location', /\b(?:where|which area|exact(?:ly)? where|inside|outside|front|back of|point to|specific spot)\b/i],
  ['side', /\b(?:which side|left|right|both(?: sides| knees?| shoulders?| wrists?| hips?| ankles?| feet)?|bilateral)\b/i],
  ['severity', SEVERITY_QUESTION_PATTERN],
  ['swelling', /\b(?:swell\w*|effusion)\b/i],
  ['injury', /\b(?:injur\w*|fall|fell|slip\w*|twist\w*|impact|accident|trauma)\b/i],
  ['numbness', /\b(?:numb\w*|tingl\w*|pins and needles|sensation)\b/i],
  ['weakness', /\b(?:weak\w*|giving way|instability|unstable)\b/i],
  ['stiffness', /\b(?:stiff\w*|rigid\w*)\b/i],
  ['aggravating_factors', /\b(?:worse|worsen\w*|aggravat\w*|trigger\w*|what makes .* hurt|what brings .* on)\b/i],
  ['relieving_factors', /\b(?:better|improv\w*|reliev\w*|what helps|rest)\b/i],
  ['fever_or_redness', /\b(?:fever|temperature|hot|warm|redness|red)\b/i],
])

const SYMPTOM_TOPICS = new Set([
  'joint_locking',
  'swelling',
  'numbness',
  'weakness',
  'stiffness',
  'fever_or_redness',
])

const FOLLOW_UP_TOPIC_PRIORITY = Object.freeze([
  'fever_or_redness',
  'weakness',
  'numbness',
  'injury',
  'mobility',
  'joint_locking',
  'range_of_motion',
  'body_part_movement',
  'time_course',
  'severity',
  'location',
  'side',
  'swelling',
  'aggravating_factors',
  'relieving_factors',
  'stiffness',
  'mechanical_clicking',
])

const URGENT_SIGNAL_PATTERNS = Object.freeze([
  ['hot', /\b(?:hot|warm|red|inflamed)\b/i],
  ['swollen', /\b(?:swoll\w*|swelling|puffy)\b/i],
  ['fever', /\b(?:fever|feverish|febrile|high temperature|have a temperature)\b/i],
  ['unwell', /\b(?:feel(?:ing)?\s+(?:very\s+)?(?:unwell|ill|sick)|very sick|shaking chills|chills and sweats|chills)\b/i],
  ['severeInjury', /\b(?:severe|serious|major)\s+injury\b/i],
  ['severePain', /\b(?:(?:(?:very|extremely)\s+)?painful|(?:severe|excruciating|unbearable|extreme|intense)\s+(?:joint\s+|limb\s+)?pain|pain.{0,20}(?:severe|excruciating|unbearable|extreme|intense))\b|\b(?:pain|severity)\s*(?:is|of|at|:)?\s*(?:8|9|10)(?:\s*(?:\/\s*10|out of 10))?\b/i],
  ['injury', /\b(?:injur\w*|fell|fall|twist\w*|impact|accident|trauma)\b/i],
  ['unableWeight', /\b(?:cannot|can't|unable to|not able to|having trouble|difficulty)\s+(?:bear|put|take)\s+weight\b|\b(?:cannot|can't|unable to|not able to|having trouble|difficulty)\s+(?:walk|stand|take steps)\b|\binability to (?:bear weight|walk|stand)\b/i],
  ['canBearWeight', /\b(?:can|am able to|able to)\s+(?:bear weight|put weight|walk|stand|take steps)\b/i],
  ['unableUseLimb', /\b(?:cannot|can't|unable to|not able to)\s+(?:use|move|lift|raise)\b.{0,35}\b(?:arm|leg|hand|foot|limb|joint|it)\b|\b(?:cannot|can't|unable to|not able to)\s+(?:move|use|lift|raise)\s+(?:my\s+|the\s+)?(?:arm|leg|hand|foot|limb|joint)\b/i],
  ['canUseLimb', /\b(?:can|am able to|able to)\s+(?:use|move|lift|raise)\s+(?:my\s+|the\s+)?(?:arm|leg|hand|foot|limb|joint)\b/i],
  ['deformity', /\b(?:visible deformity|deformed|looks? crooked|bent at an odd angle|at an odd angle|out of place|bone (?:is )?sticking out|exposed bone)\b/i],
  ['openWound', /\b(?:open wound|open fracture|bone (?:is )?exposed|bone (?:is )?sticking out)\b/i],
  ['fractureDislocation', /\b(?:suspected|possible|likely|may have|might have|think .*?(?:has|have))\s+(?:a\s+)?(?:fracture|broken bone|dislocation)|\b(?:fractured|broken bone|dislocated)\b/i],
  ['weakness', /\b(?:weakness|weak|loss of strength|lost strength|reduced strength|foot drop)\b/i],
  ['sensoryChange', /\b(?:numbness|numb|tingling|pins and needles|loss of sensation|lost feeling|cannot feel|can't feel|reduced sensation)\b/i],
  ['acuteChange', /\b(?:new|sudden(?:ly)?|just started|started today|getting worse|worsening|progressive(?:ly)?|rapidly worsening|went numb|became weak|has gone numb|has become weak|came on suddenly)\b/i],
  ['suddenLoss', /\b(?:sudden(?:ly)?|loss of|lost)\b.{0,35}\b(?:strength|sensation|feeling|movement)\b/i],
  ['coldLimb', /\b(?:cold|icy|unusually cool)\b/i],
  ['discoloredLimb', /\b(?:pale|blue|white|grey|gray|dusky|discolou?red|poor circulation|no circulation|no pulse|loss of pulse|weak pulse)\b/i],
  ['backPain', /\b(?:back|spine|lumbar)\b.{0,35}\b(?:pain|ache(?:s|d|ing)?|hurts?|sore)\b|\b(?:pain|ache(?:s|d|ing)?|hurts?|sore)\b.{0,35}\b(?:back|spine|lumbar)\b/i],
  ['bladderBowel', /\b(?:loss of|lost|lack of)\s+(?:bladder|bowel)\s+control\b|\b(?:can't|cannot|unable to)\s+control\s+(?:my\s+)?(?:bladder|bowel)\b|\blost control of (?:my\s+)?(?:bladder|bowel)\b|\b(?:urinary retention|cannot urinate|can't urinate|unable to urinate|difficulty urinating|trouble passing urine|new incontinence|incontinence)\b/i],
  ['saddleNumbness', /\b(?:(?:saddle|groin|between (?:the|my) legs)\b.{0,25}\b(?:numb\w*|loss of sensation|no feeling)\b|(?:numb\w*|loss of sensation|no feeling)\b.{0,25}\b(?:saddle|groin|between (?:the|my) legs)\b)\b/i],
  ['progressiveLegWeakness', /\b(?:progressive(?:ly)?|worsening|getting worse|new|sudden(?:ly)?)\b.{0,35}\b(?:leg|legs)\b.{0,20}\b(?:weak\w*|loss of strength)\b|\b(?:leg|legs)\b.{0,20}\b(?:weak\w*|loss of strength)\b.{0,35}\b(?:progressive(?:ly)?|worsening|getting worse|new|sudden(?:ly)?)\b|\b(?:weak\w*|loss of strength)\b.{0,30}\b(?:leg|legs)\b.{0,40}\b(?:progressive(?:ly)?|worsening|getting worse|new|sudden(?:ly)?)\b/i],
])
const RESOLVED_URGENT_SIGNALS = Object.freeze([
  'hot',
  'swollen',
  'fever',
  'unwell',
  'severePain',
  'unableWeight',
  'unableUseLimb',
  'weakness',
  'sensoryChange',
  'acuteChange',
  'suddenLoss',
  'coldLimb',
  'discoloredLimb',
  'backPain',
  'bladderBowel',
  'saddleNumbness',
  'progressiveLegWeakness',
])
const OLLAMA_WARNING_SIGNAL_LABELS = Object.freeze({
  hot: 'hot or red joint',
  swollen: 'swelling',
  fever: 'fever',
  unwell: 'feeling unwell',
  severeInjury: 'severe injury',
  severePain: 'severe pain',
  unableWeight: 'unable to bear weight or walk',
  unableUseLimb: 'unable to use or move a limb',
  deformity: 'visible deformity',
  openWound: 'open wound or exposed bone',
  fractureDislocation: 'possible fracture or dislocation mentioned',
  weakness: 'weakness',
  sensoryChange: 'numbness, tingling, or loss of sensation',
  acuteChange: 'sudden or worsening change',
  suddenLoss: 'sudden loss of strength, sensation, or movement',
  coldLimb: 'cold limb',
  discoloredLimb: 'pale, blue, or discolored limb',
  backPain: 'back or spine pain',
  bladderBowel: 'bladder or bowel symptoms',
  saddleNumbness: 'saddle or groin numbness',
  progressiveLegWeakness: 'progressive leg weakness',
})

function messageText(entry) {
  return typeof entry?.message_content === 'string'
    ? entry.message_content
    : typeof entry?.content === 'string'
      ? entry.content
      : ''
}

function extractQuestions(message) {
  return extractQuestionSentences(message)
}

export function hasClinicalQuestion(message) {
  return extractQuestions(message).length > 0
}

function getBodyParts(text) {
  return BODY_PART_PATTERNS.filter(([, pattern]) => pattern.test(text)).map(
    ([part]) => part,
  )
}

function isNewComplaint(text, activeBodyParts, episodeHasResolution = false) {
  const bodyParts = getBodyParts(text)
  if (
    SYMPTOM_PATTERN.test(text) &&
    bodyParts.length > 0 &&
    EXPLICIT_NEW_ISSUE_PATTERN.test(text)
  ) {
    return true
  }
  if (
    episodeHasResolution &&
    SYMPTOM_PATTERN.test(text) &&
    bodyParts.length > 0 &&
    (RECURRENT_SYMPTOM_PATTERN.test(text) || NEW_ONSET_PATTERN.test(text))
  ) {
    return true
  }
  const hasDifferentBodyPart = bodyParts.some(
    (part) => !activeBodyParts.has(part),
  )
  const mentionsExistingBodyPart = bodyParts.some((part) =>
    activeBodyParts.has(part),
  )
  return (
    SYMPTOM_PATTERN.test(text) &&
    NEW_COMPLAINT_OPENING_PATTERN.test(text) &&
    bodyParts.length > 0 &&
    hasDifferentBodyPart &&
    (!RADIATING_PAIN_PATTERN.test(text) || !mentionsExistingBodyPart)
  )
}

function getTopics(text) {
  return QUESTION_TOPICS.filter(([, pattern]) => pattern.test(text)).map(
    ([topic]) => topic,
  )
}

function hasExplicitSymptomResolution(text) {
  return RESOLVED_SYMPTOM_PATTERN.test(text)
}

const RESOLVED_SYMPTOM_TOPICS = Object.freeze([
  ['pain', /\b(?:pain\w*|ache\w*|hurt\w*|sore)\b/i],
  ['swelling', /\b(?:swelling|swollen)\b/i],
  ['numbness', /\b(?:numbness|numb|tingling)\b/i],
  ['weakness', /\b(?:weakness|weak)\b/i],
  ['stiffness', /\b(?:stiffness|stiff)\b/i],
])

function getResolvedSymptomTopics(text) {
  const resolvedTopics = new Set()
  for (const clause of text.split(/\b(?:but|however|although)\b/i)) {
    if (!hasExplicitSymptomResolution(clause)) {
      continue
    }
    for (const [topic, pattern] of RESOLVED_SYMPTOM_TOPICS) {
      if (pattern.test(clause)) {
        resolvedTopics.add(topic)
      }
    }
  }
  return [...resolvedTopics]
}

function hasExplicitSymptomDenial(text) {
  return RESOLVED_SYMPTOM_TOPICS.some(([, pattern]) => {
    const match = pattern.exec(text)
    if (!match) {
      return false
    }
    const following = text.slice(
      match.index + match[0].length,
      match.index + match[0].length + 40,
    )
    return (
      hasNegationNear(text, match.index) ||
      /^\s*(?:(?:is|are|was|were|has|have)\s+)?(?:not\s+(?:present|there|happening|occurring|felt)|absent|negative|denied|no longer)\b/i.test(
        following,
      )
    )
  })
}

function interpretAnswer(answer, question = '') {
  const text = answer.trim()
  if (UNCERTAIN_ANSWER_PATTERN.test(text)) {
    return { value: 'unknown', text }
  }

  const scaledSeverity = text.match(
    /^(\d+(?:\.\d+)?)\s*(?:\/\s*10|out\s+of\s+10)[.!?]*$/i,
  )
  if (
    scaledSeverity &&
    isSeverityQuestion(question) &&
    Number(scaledSeverity[1]) <= 10
  ) {
    return { value: String(Number(scaledSeverity[1])), text }
  }

  const isYesNoQuestion =
    /^\s*(?:can|could|do|does|did|is|are|was|were|have|has|will|would|should)\b/i.test(
      question,
    ) || /^\s*any\b/i.test(question)
  const shortValue = [
    ...text.matchAll(
      /\b(?:both sides|both|left|right|inside|outside|yesterday|today|few minutes|\d+(?:\.\d+)?(?:\s+out of\s+10)?)\b/gi,
    ),
  ]
  if (shortValue.length > 0) {
    const positiveValues = shortValue.filter(
      (match) => !isNegatedMatch(text, match),
    )
    const selectedValue = positiveValues.at(-1) ?? shortValue.at(-1)
    const value = selectedValue[0].replace(/\s+out of\s+10$/i, '')
    return { value: value.toLowerCase(), text }
  }
  if (/^(?:yes|yeah|yep|correct|i do|i have)\b/i.test(text)) {
    return {
      value: isYesNoQuestion ? 'yes' : 'unknown',
      text,
    }
  }
  if (/^(?:no|nope|not really|i don't|i do not|i haven't|i have not)\b/i.test(text)) {
    return {
      value: isYesNoQuestion ? 'no' : 'unknown',
      text,
    }
  }
  if (/^(?:a few minutes|few minutes|several minutes)[.!?]*$/i.test(text)) {
    return { value: 'few minutes', text }
  }
  if (
    /^(?:i )?(?:can|am able to)\s+(?:walk|bear weight|put weight|stand|bend|straighten|raise|lift|turn|rotate)\b/i.test(
      text,
    )
  ) {
    return { value: 'yes', text }
  }
  if (
    /^(?:i )?(?:cannot|can't|am unable to|find it difficult to|have difficulty)\s+(?:walk|bear weight|put weight|stand|bend|straighten|raise|lift|turn|rotate)\b/i.test(
      text,
    )
  ) {
    return { value: 'no', text }
  }
  return { value: 'reported', text }
}

function hasNegationNear(text, index) {
  return NEGATION_NEAR_TOPIC_PATTERN.test(
    text.slice(Math.max(0, index - 48), index),
  )
}

function extractExplicitNegativeTopics(text) {
  const topics = []
  for (const [topic, pattern] of QUESTION_TOPICS) {
    const match = pattern.exec(text)
    if (match && SYMPTOM_TOPICS.has(topic) && hasNegationNear(text, match.index)) {
      topics.push(topic)
    }
  }
  return topics
}

function findComplaintStart(messages) {
  let start = messages.findIndex(
    (entry) =>
      entry?.role === 'user' &&
      !GREETING_PATTERN.test(messageText(entry).trim()) &&
      !ACKNOWLEDGEMENT_PATTERN.test(messageText(entry).trim()),
  )
  if (start < 0) {
    return -1
  }

  let bodyParts = new Set(getBodyParts(messageText(messages[start])))
  let episodeHasResolution = hasExplicitSymptomResolution(
    messageText(messages[start]),
  )
  for (let index = start + 1; index < messages.length; index += 1) {
    const entry = messages[index]
    if (entry?.role === 'user') {
      const text = messageText(entry)
      if (isNewComplaint(text, bodyParts, episodeHasResolution)) {
        start = index
        bodyParts = new Set(getBodyParts(text))
        episodeHasResolution = hasExplicitSymptomResolution(text)
      } else if (hasExplicitSymptomResolution(text)) {
        episodeHasResolution = true
      }
    }
  }
  return start
}

function getExplicitSide(text) {
  const matches = [...text.matchAll(/\b(?:left|right|both)\b/gi)]
  const positiveMatches = matches.filter(
    (match) => !isNegatedMatch(text, match),
  )
  return positiveMatches.at(-1)?.[0].toLowerCase() ?? null
}

export function getEpisodeTransitionClarification(message, history = []) {
  if (
    typeof message !== 'string' ||
    !message.trim() ||
    EXPLICIT_NEW_ISSUE_PATTERN.test(message)
  ) {
    return null
  }

  const entries = Array.isArray(history) ? [...history] : []
  const currentMessageIndex = entries.findLastIndex(
    (entry) =>
      entry?.role === 'user' &&
      messageText(entry).trim() === message.trim(),
  )
  if (currentMessageIndex >= 0) {
    entries.splice(currentMessageIndex, 1)
  }
  const priorUserMessages = entries.filter((entry) => entry?.role === 'user')
  const priorComplaintStart = findComplaintStart(priorUserMessages)
  if (priorComplaintStart < 0) {
    return null
  }

  const previousEpisode = priorUserMessages.slice(priorComplaintStart)
  if (
    !previousEpisode.some((entry) => SYMPTOM_PATTERN.test(messageText(entry)))
  ) {
    return null
  }

  const currentBodyParts = getBodyParts(message)
  const previousBodyParts = new Set(
    previousEpisode.flatMap((entry) => getBodyParts(messageText(entry))),
  )
  const sharedBodyPart = currentBodyParts.find((part) =>
    previousBodyParts.has(part),
  )
  if (currentBodyParts.length > 0 && !sharedBodyPart) {
    return null
  }
  const priorSide = previousEpisode.reduce(
    (side, entry) => getExplicitSide(messageText(entry)) ?? side,
    null,
  )
  const currentSide = getExplicitSide(message)
  const sideChanged =
    currentBodyParts.length > 0 &&
    sharedBodyPart &&
    priorSide &&
    currentSide &&
    priorSide !== currentSide &&
    !CORRECTION_PATTERN.test(message)
  const previousEpisodeResolved = previousEpisode.some((entry) =>
    hasExplicitSymptomResolution(messageText(entry)),
  )
  const recurrentTransition =
    RECURRENT_SYMPTOM_PATTERN.test(message) ||
    NEW_ONSET_PATTERN.test(message)
  const possibleTransition =
    recurrentTransition ||
    sideChanged ||
    (previousEpisodeResolved &&
      currentBodyParts.length > 0 &&
      sharedBodyPart &&
      SYMPTOM_PATTERN.test(message))
  const latestAssistantQuestion = [...entries]
    .reverse()
    .find((entry) => entry?.role === 'assistant')
  const answersOnsetQuestion =
    NEW_ONSET_PATTERN.test(message) &&
    !RECURRENT_SYMPTOM_PATTERN.test(message) &&
    latestAssistantQuestion &&
    getTopics(messageText(latestAssistantQuestion)).includes('time_course')
  if (
    !possibleTransition ||
    answersOnsetQuestion ||
    (!SYMPTOM_PATTERN.test(message) &&
      !/\b(?:it|they|that)\b/i.test(message))
  ) {
    return null
  }
  if (previousEpisodeResolved && recurrentTransition) {
    return null
  }

  const bodyPart = sharedBodyPart ?? [...previousBodyParts][0]
  if (previousEpisodeResolved) {
    const area = bodyPart ? `your ${bodyPart}` : 'the earlier symptom'
    return `Did the earlier symptoms involving ${area} fully resolve before this new report, or have they been continuous?`
  }
  if (sideChanged) {
    return `Are you correcting the earlier side to ${currentSide}, or is this a separate problem in the ${currentSide} ${bodyPart}?`
  }
  const area = bodyPart ? `your ${bodyPart}` : 'the earlier symptom'
  return `Is this a new episode involving ${area}, or the same problem continuing from before?`
}

export function buildClinicalInterviewState(history = []) {
  const messages = Array.isArray(history) ? history : []
  const complaintStart = findComplaintStart(messages)
  if (complaintStart < 0) {
    return {
      originalComplaint: '',
      clinicalComplaint: false,
      bodyParts: [],
      reportedSymptoms: [],
      resolvedSymptoms: [],
      confirmedAnswers: [],
      confirmedNegativeSymptoms: [],
      unknownInformation: [],
      unansweredQuestions: [],
      questionsAsked: [],
      answeredTopics: [],
      answersByTopic: {},
      latestAnswersByTopic: {},
      corrections: [],
      questionCount: 0,
      active: false,
      askedQuestions: [],
      activeWarningSymptoms: [],
    }
  }

  const interviewMessages = messages.slice(complaintStart)
  const firstUserMessage = interviewMessages.find(
    (entry) => entry?.role === 'user',
  )
  const originalComplaint = firstUserMessage
    ? messageText(firstUserMessage)
    : ''
  const bodyParts = new Set()
  const reportedSymptoms = []
  const resolvedSymptoms = []
  const confirmedAnswers = []
  const confirmedNegativeSymptoms = new Set()
  const unknownInformationByTopic = new Map()
  const unansweredQuestions = []
  const questionsAsked = []
  const answeredTopics = new Set()
  const answersByTopic = new Map()
  const latestAnswersByTopic = new Map()
  const corrections = []
  const recordUnknown = (question, detail, topics) => {
    const unresolvedTopics =
      topics.length > 0 ? topics.filter((topic) => !answersByTopic.has(topic)) : [question]
    for (const topic of unresolvedTopics) {
      unknownInformationByTopic.set(topic, {
        question,
        detail,
        topics: topics.length > 0 ? [topic] : [],
      })
    }
  }
  let awaitingQuestions = []
  let lastAssistantAsked = false

  for (const entry of interviewMessages) {
    const text = messageText(entry)
    if (entry?.role === 'assistant') {
      const questions = extractQuestions(text)
      questionsAsked.push(...questions)
      awaitingQuestions = questions
      lastAssistantAsked = questions.length > 0
      continue
    }
    if (entry?.role !== 'user') {
      continue
    }

    for (const bodyPart of getBodyParts(text)) {
      bodyParts.add(bodyPart)
    }
    if (hasExplicitSymptomResolution(text)) {
      resolvedSymptoms.push(text)
      const resolvedTopics = getResolvedSymptomTopics(text)
      if (resolvedTopics.length === 0) {
        reportedSymptoms.length = 0
      } else {
        for (let index = reportedSymptoms.length - 1; index >= 0; index -= 1) {
          if (
            resolvedTopics.some((topic) =>
              RESOLVED_SYMPTOM_TOPICS.find(([name]) => name === topic)[1].test(
                reportedSymptoms[index],
              ),
            )
          ) {
            reportedSymptoms.splice(index, 1)
          }
        }
      }
      const remainingClause = text
        .split(/\b(?:but|however|although)\b/i)
        .slice(1)
        .find(
          (clause) =>
            SYMPTOM_PATTERN.test(clause) &&
            !hasExplicitSymptomDenial(clause),
        )
      if (remainingClause) {
        reportedSymptoms.push(remainingClause.trim())
      }
    } else {
      for (const clause of text.split(/\b(?:but|however|although)\b/i)) {
        if (
          SYMPTOM_PATTERN.test(clause) &&
          !hasExplicitSymptomDenial(clause)
        ) {
          reportedSymptoms.push(clause.trim())
        }
      }
    }
    const explicitNegativeTopics = extractExplicitNegativeTopics(text)
    for (const topic of explicitNegativeTopics) {
      confirmedNegativeSymptoms.add(topic)
    }

    const answeredQuestionTopics = new Set(
      awaitingQuestions.flatMap((question) => getTopics(question)),
    )
    if (awaitingQuestions.length > 0) {
      for (const question of awaitingQuestions) {
        const topics = getTopics(question)
        const interpretation = interpretAnswer(text, question)
        confirmedAnswers.push({
          question,
          answer: text,
          topics,
          interpretation: interpretation.value,
        })

        if (interpretation.value === 'unknown') {
          recordUnknown(question, text, topics)
          continue
        }

        for (const topic of topics) {
          const value = getResolvedSymptomTopics(text).includes(topic)
            ? 'resolved'
            : interpretation.value
          const previousAnswer = answersByTopic.get(topic)
          if (
            previousAnswer !== undefined &&
            previousAnswer !== value
          ) {
            corrections.push({
              topic,
              previous: previousAnswer,
              corrected: value,
              detail: text,
            })
          } else if (CORRECTION_PATTERN.test(text)) {
            corrections.push({
              topic,
              previous: previousAnswer,
              corrected: value,
              detail: text,
            })
          }
          answeredTopics.add(topic)
          answersByTopic.set(topic, value)
          unknownInformationByTopic.delete(topic)
          latestAnswersByTopic.set(topic, {
            question,
            answer: text,
            value,
          })

          if (
            SYMPTOM_TOPICS.has(topic) &&
            /\b(?:do you have|have you noticed|any|is there|are there)\b/i.test(
              question,
            )
          ) {
            if (value === 'no') {
              confirmedNegativeSymptoms.add(topic)
            } else if (value === 'yes' || value === 'resolved') {
              confirmedNegativeSymptoms.delete(topic)
            }
          }
        }
      }
      awaitingQuestions = []
    }

    if (
      !UNCERTAIN_ANSWER_PATTERN.test(text) &&
      !text.trim().endsWith('?')
    ) {
      for (const topic of getTopics(text)) {
        if (answeredQuestionTopics.has(topic)) {
          continue
        }
        if (topic === 'joint_locking') {
          continue
        }
        const explicitNegative = explicitNegativeTopics.includes(topic)
        const answer = explicitNegative
          ? 'no'
          : getResolvedSymptomTopics(text).includes(topic)
            ? 'resolved'
            : interpretAnswer(text).value
        if (answer === 'unknown') {
          continue
        }
        const previousAnswer = answersByTopic.get(topic)
        if (previousAnswer !== undefined && previousAnswer !== answer) {
          corrections.push({
            topic,
            previous: previousAnswer,
            corrected: answer,
            detail: text,
          })
        }
        answeredTopics.add(topic)
        answersByTopic.set(topic, answer)
        unknownInformationByTopic.delete(topic)
        latestAnswersByTopic.set(topic, {
          question: '',
          answer: text,
          value: answer,
        })
        if (SYMPTOM_TOPICS.has(topic)) {
          if (explicitNegative) {
            confirmedNegativeSymptoms.add(topic)
          } else if (answer === 'yes' || answer === 'reported') {
            confirmedNegativeSymptoms.delete(topic)
          }
        }
      }

      if (DIRECT_FUNCTIONAL_REPORT_PATTERN.test(text)) {
        for (const topic of getTopics(text)) {
          if (!answeredQuestionTopics.has(topic)) {
            answeredTopics.add(topic)
            const value = interpretAnswer(text).value
            answersByTopic.set(topic, value)
            unknownInformationByTopic.delete(topic)
            latestAnswersByTopic.set(topic, {
              question: '',
              answer: text,
              value,
            })
          }
        }
      }
    }
  }

  for (const question of awaitingQuestions) {
    unansweredQuestions.push({
      question,
      topics: getTopics(question),
    })
  }

  return {
    originalComplaint,
    clinicalComplaint: SYMPTOM_PATTERN.test(originalComplaint),
    bodyParts: [...bodyParts],
    reportedSymptoms,
    resolvedSymptoms,
    confirmedAnswers,
    confirmedNegativeSymptoms: [...confirmedNegativeSymptoms],
    unknownInformation: [...unknownInformationByTopic.values()],
    unansweredQuestions,
    questionsAsked,
    answeredTopics: [...answeredTopics],
    answersByTopic: Object.fromEntries(answersByTopic),
    latestAnswersByTopic: Object.fromEntries(latestAnswersByTopic),
    corrections,
    questionCount: questionsAsked.length,
    active: lastAssistantAsked,
    askedQuestions: questionsAsked,
    activeWarningSymptoms: getActiveOllamaWarningSymptoms(messages),
  }
}

export function formatClinicalInterviewContext(state) {
  if (!state?.originalComplaint) {
    return ''
  }

  const excerpt = (value) =>
    typeof value === 'string' && value.length > 240
      ? `${value.slice(0, 237)}...`
      : value
  const formatList = (items, maximumItems = 8) =>
    items.length > 0
      ? items.slice(-maximumItems).map(excerpt).join('; ')
      : 'none stated'
  const answers = state.confirmedAnswers.slice(-8).map(
    ({ question, answer }) => `Q: ${excerpt(question)} A: ${excerpt(answer)}`,
  )
  const unanswered = [
    ...state.unansweredQuestions.map(({ question }) => question),
    ...state.unknownInformation.map(({ question, detail }) =>
      `${question} (patient unsure: ${detail})`,
    ),
  ]
  const topicAnswers = Object.entries(state.latestAnswersByTopic ?? {}).map(
    ([topic, { answer, value }]) =>
      `${topic}: ${value}${answer ? ` (${excerpt(answer)})` : ''}`,
  )

  return [
    '[Application-maintained clinical interview summary; derived from the transcript, not a new patient statement.]',
    `Original complaint: ${excerpt(state.originalComplaint)}`,
    `Body part(s) involved: ${formatList(state.bodyParts, 24)}`,
    `Current patient-reported symptoms: ${formatList(state.reportedSymptoms, 12)}`,
    `Previously reported symptoms explicitly resolved: ${formatList(state.resolvedSymptoms, 12)}`,
    `Answers to date: ${formatList(answers)}`,
    `Latest confirmed values and details by topic: ${formatList(topicAnswers, 24)}`,
    `Confirmed negative symptoms: ${formatList(state.confirmedNegativeSymptoms, 24)}`,
    `Unknown or unanswered details: ${formatList(unanswered, 24)}`,
    `Questions already asked: ${formatList(state.questionsAsked)}`,
    `Patient corrections (latest values override earlier answers): ${formatList(state.corrections.map(({ detail }) => detail), 12)}`,
    'Do not infer negative symptoms from missing information. Use corrected values as current; do not describe superseded values or explicitly resolved symptoms as current unless later reported again.',
  ].join('\n')
}

function getOllamaSeverityValue(answer, fallbackValue) {
  const severityMatch = (text) =>
    typeof text === 'string'
      ? text.match(/\b(\d+(?:\.\d+)?)\s*(?:\/\s*10|out\s+of\s+10)\b/i)
      : null
  const correctionClause = getCorrectionClause(answer)
  const match = severityMatch(correctionClause) ?? severityMatch(answer)
  const parsedValue = match
    ? Number(match[1])
    : /^\d+(?:\.\d+)?$/.test(String(fallbackValue ?? '').trim())
      ? Number(fallbackValue)
      : Number.NaN
  return Number.isFinite(parsedValue) && parsedValue >= 0 && parsedValue <= 10
    ? `${parsedValue}/10`
    : 'reported'
}

function getOllamaMovementLimitation(answer) {
  if (typeof answer !== 'string') {
    return null
  }

  const movement =
    '(?:walk(?:ing)?|bear weight|put weight|stand(?:ing)?|bend(?:ing)?|straighten(?:ing)?|raise|raising|lift(?:ing)?|turn(?:ing)?|rotate|rotating|move|moving|flex(?:ing)?|extend(?:ing)?)'
  const match = new RegExp(
    String.raw`\b(?:difficult|difficulty|hard|trouble|unable|cannot|can't|limited|not able)\b(?:\s+(?:to|with|in))?\s+${movement}\b|\b${movement}\b.{0,24}\b(?:difficult|hard|trouble|limited|painful)\b`,
    'i',
  ).exec(answer)

  if (!match || /\b(?:not|no|never)\s*$/i.test(answer.slice(0, match.index))) {
    return null
  }

  return match[0].toLowerCase().replace(/\s+/g, ' ')
}

function getOllamaMovementValue(answer) {
  if (typeof answer !== 'string') {
    return null
  }

  const movement =
    '(?:walk(?:ing)?|bear weight|put weight|stand(?:ing)?|bend(?:ing)?|straighten(?:ing)?|raise|raising|lift(?:ing)?|turn(?:ing)?|rotate|rotating|move|moving|flex(?:ing)?|extend(?:ing)?)'
  const valueFromText = (text) => {
    const normalPattern = new RegExp(
      String.raw`\b(?:can|am able to|able to)\s+${movement}\b.{0,40}\b(?:normally|without difficulty|without pain|as usual|full range)\b|\b(?:normal(?:ly)?|without difficulty|without pain|full range of motion)\b.{0,40}\b${movement}\b`,
      'i',
    )
    if (normalPattern.test(text)) {
      return 'normal'
    }

    const limitation = getOllamaMovementLimitation(text)
    if (limitation) {
      return limitation
    }

    const abilityMatch = new RegExp(
      String.raw`\b(?:can|am able to|able to)\s+(${movement})\b`,
      'i',
    ).exec(text)
    return abilityMatch ? `able to ${abilityMatch[1].toLowerCase()}` : null
  }

  const correctionClause = getCorrectionClause(answer)
  const text = correctionClause || answer
  const contrastClauses = text.split(/\b(?:but|however|although)\b/i)
  for (let index = contrastClauses.length - 1; index > 0; index -= 1) {
    const clause = contrastClauses[index]
    if (!UNCERTAIN_ANSWER_PATTERN.test(clause)) {
      const value = valueFromText(clause)
      if (value) {
        return value
      }
    }
  }

  return (
    valueFromText(text) ??
    (text === answer ? null : valueFromText(answer))
  )
}

function hasExplicitOllamaTopicValue(topic, answer) {
  if (topic === 'severity') {
    return getOllamaSeverityValue(answer, '') !== 'reported'
  }
  if (topic === 'side') {
    return Boolean(getExplicitSide(answer))
  }
  if (topic === 'range_of_motion') {
    return Boolean(getOllamaMovementValue(answer))
  }
  if (topic === 'time_course') {
    return getOllamaTimeCourseValue(answer, '') !== 'reported'
  }
  return false
}

function getOllamaTimeCourseValue(answer, fallbackValue) {
  const timeCourseMatch = (text) =>
    typeof text === 'string'
      ? text.match(
          /\b(?:today|yesterday|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:minutes?|hours?|days?|weeks?|months?|years?))\b/i,
        )
      : null
  const correctionClause = getCorrectionClause(answer)
  const match =
    timeCourseMatch(correctionClause) ?? timeCourseMatch(answer)
  if (match) {
    return match[0].toLowerCase()
  }

  const normalizedValue =
    typeof fallbackValue === 'string' ? fallbackValue.trim().toLowerCase() : ''
  return ['yesterday', 'today', 'few minutes'].includes(normalizedValue)
    ? normalizedValue
    : 'reported'
}

function isOllamaTopicUncertain(topic, answer, question) {
  if (typeof answer !== 'string') {
    return false
  }
  const uncertaintyPattern = new RegExp(
    UNCERTAIN_ANSWER_PATTERN.source,
    'gi',
  )
  const matches = [...answer.matchAll(uncertaintyPattern)]
  const latestUncertainty = matches.at(-1)
  if (!latestUncertainty) {
    return false
  }

  const correctionClause = getCorrectionClause(answer)
  const correctionStart = correctionClause
    ? answer.lastIndexOf(correctionClause)
    : -1
  if (
    correctionStart > latestUncertainty.index &&
    !UNCERTAIN_ANSWER_PATTERN.test(correctionClause) &&
    isOllamaCorrectionForTopic({ topic, detail: correctionClause })
  ) {
    return false
  }

  const uncertainSuffix = answer.slice(latestUncertainty.index)
  const laterContrastClauses = uncertainSuffix
    .split(/\b(?:but|however|although)\b/i)
    .slice(1)
  if (
    laterContrastClauses.some(
      (clause) =>
        !UNCERTAIN_ANSWER_PATTERN.test(clause) &&
        hasExplicitOllamaTopicValue(topic, clause),
    )
  ) {
    return false
  }

  const uncertainTopics = getTopics(answer.slice(latestUncertainty.index))
  return uncertainTopics.length > 0
    ? uncertainTopics.includes(topic)
    : getTopics(question).includes(topic)
}

function getOllamaTopicValue(topic, answer, value, question = '') {
  const normalizedValue =
    typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (isOllamaTopicUncertain(topic, answer, question)) {
    return 'unknown'
  }

  if (topic === 'severity') {
    const severity = getOllamaSeverityValue(answer, value)
    return severity === 'reported' && normalizedValue === 'unknown'
      ? 'unknown'
      : severity
  }
  if (topic === 'side') {
    return (
      getExplicitSide(getCorrectionClause(answer)) ??
      getExplicitSide(answer) ??
      (['left', 'right', 'both'].includes(normalizedValue)
        ? normalizedValue
        : 'unknown')
    )
  }
  if (topic === 'range_of_motion') {
    const movement = getOllamaMovementValue(answer)
    return movement ??
      (normalizedValue === 'unknown'
        ? 'unknown'
        : ['yes', 'no'].includes(normalizedValue)
          ? normalizedValue
          : 'reported')
  }
  if (topic === 'time_course') {
    const timeCourse = getOllamaTimeCourseValue(answer, value)
    return timeCourse === 'reported' && normalizedValue === 'unknown'
      ? 'unknown'
      : timeCourse
  }
  if (['left', 'right', 'both'].includes(normalizedValue)) {
    return 'reported'
  }

  return normalizedValue || 'reported'
}

function getCorrectionClause(detail) {
  if (typeof detail !== 'string') {
    return ''
  }
  const markers = [
    /\bactually\b/gi,
    /\bcorrection\b/gi,
    /\bi meant\b/gi,
    /\bi mean\b/gi,
    /\bsorry\b/gi,
  ]
  const positions = markers.flatMap((pattern) =>
    [...detail.matchAll(pattern)].map((match) => match.index),
  )
  const lastPosition = Math.max(...positions)
  return Number.isFinite(lastPosition) ? detail.slice(lastPosition) : ''
}

function isOllamaCorrectionForTopic(correction) {
  const clause = getCorrectionClause(correction?.detail)
  if (!clause) {
    return false
  }
  if (getTopics(clause).includes(correction.topic)) {
    return true
  }
  if (correction.topic === 'side') {
    return Boolean(getExplicitSide(clause))
  }
  if (correction.topic === 'severity') {
    return getOllamaSeverityValue(clause, '') !== 'reported'
  }
  if (correction.topic === 'range_of_motion') {
    return Boolean(getOllamaMovementLimitation(clause))
  }
  if (correction.topic === 'time_course') {
    return /\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|yesterday|today|tomorrow|\d+\s*(?:minutes?|hours?|days?|weeks?|months?))\b/i.test(
      clause,
    )
  }
  return false
}

function getOllamaTopicAnswers(state) {
  const topicAnswers = new Map()
  for (const { question, answer, topics = [], interpretation } of state.confirmedAnswers) {
    const answerTopics = new Set([...topics, ...getTopics(answer)])
    for (const topic of answerTopics) {
      topicAnswers.set(topic, {
        topic,
        answer,
        question,
        value: getOllamaTopicValue(topic, answer, interpretation, question),
      })
    }
  }

  for (const [topic, entry] of Object.entries(state.latestAnswersByTopic ?? {})) {
    const cameFromQuestionAnswer = state.confirmedAnswers.some(
      (confirmedAnswer) =>
        confirmedAnswer.answer === entry.answer &&
        confirmedAnswer.topics?.includes(topic),
    )
    if (!cameFromQuestionAnswer) {
      topicAnswers.set(topic, {
        topic,
        ...entry,
        value: getOllamaTopicValue(topic, entry.answer, entry.value, entry.question),
      })
    }
  }

  return [...topicAnswers.values()]
}

export function formatOllamaClinicalInterviewContext(
  state,
  currentMessage = '',
  conversationHistory = [],
) {
  if (!state?.originalComplaint) {
    return ''
  }

  const excerpt = (value) =>
    typeof value === 'string' && value.length > 240
      ? `${value.slice(0, 237)}...`
      : value
  const currentText =
    typeof currentMessage === 'string' ? currentMessage.trim() : ''
  const historyMessages = Array.isArray(conversationHistory)
    ? conversationHistory.filter(
        (entry) =>
          (entry?.role === 'assistant' || entry?.role === 'user') &&
          typeof entry.message_content === 'string',
      )
    : []
  const questionsInHistory = new Set(
    historyMessages
      .filter(({ role }) => role === 'assistant')
      .map(({ message_content }) => message_content.trim()),
  )
  const answersInHistory = new Set()
  for (let index = 0; index < historyMessages.length - 1; index += 1) {
    const question = historyMessages[index]
    const answer = historyMessages[index + 1]
    if (question.role === 'assistant' && answer.role === 'user') {
      answersInHistory.add(
        JSON.stringify([
          question.message_content.trim(),
          answer.message_content.trim(),
        ]),
      )
    }
  }
  const recordedAnswers = state.confirmedAnswers.slice(-8)
  const rawAnswers = new Set()
  const formatPatientText = (value) => {
    if (typeof value !== 'string' || !value.trim()) {
      return ''
    }
    const text = value.trim()
    if (currentText && text === currentText) {
      return 'current patient message above'
    }
    if (rawAnswers.has(text)) {
      return 'same patient statement as above'
    }
    rawAnswers.add(text)
    return text
  }

  const originalComplaint =
    currentText && state.originalComplaint.trim() === currentText
      ? 'current patient message above'
      : excerpt(state.originalComplaint)
  if (
    originalComplaint === excerpt(state.originalComplaint) &&
    state.originalComplaint.length <= 240
  ) {
    rawAnswers.add(state.originalComplaint.trim())
  }

  const answers = recordedAnswers
    .filter(({ question, answer }) => {
      const questionText =
        typeof question === 'string' ? question.trim() : ''
      const answerText = typeof answer === 'string' ? answer.trim() : ''
      const answerPair = JSON.stringify([questionText, answerText])
      return (
        !answersInHistory.has(answerPair) &&
        !(
          currentText &&
          answerText === currentText &&
          questionsInHistory.has(questionText)
        )
      )
    })
    .map(({ question, answer }) => {
      const answerText =
        currentText && answer?.trim() === currentText
          ? 'current patient message above'
          : answer
      if (
        typeof answerText === 'string' &&
        answerText !== 'current patient message above'
      ) {
        rawAnswers.add(answerText.trim())
      }
      return `Q: ${excerpt(question)} A: ${answerText}`
    })

  const currentSymptoms = state.reportedSymptoms.slice(-12).map((symptom) =>
    state.originalComplaint.length <= 240 &&
    state.originalComplaint.trim() === symptom.trim()
      ? 'same as original complaint'
      : formatPatientText(symptom),
  )
  const warningSymptoms = state.activeWarningSymptoms ?? []
  const resolvedSymptoms = state.resolvedSymptoms
    .slice(-12)
    .map(formatPatientText)

  const topicAnswers = getOllamaTopicAnswers(state)
  const latestByTopic = new Map(
    topicAnswers.map(({ topic, value }) => [topic, value]),
  )
  const latestCorrections = new Map()
  for (const correction of state.corrections.slice(-12)) {
    if (isOllamaCorrectionForTopic(correction)) {
      latestCorrections.set(correction.topic, correction)
    }
  }
  const latestValues = topicAnswers.map(({ topic, value }) => {
    const correction = latestCorrections.get(topic)
    return correction && correction.previous !== undefined
      ? `${topic}: ${value} (corrected from ${correction.previous})`
      : `${topic}: ${value}`
  })
  for (const [topic, correction] of latestCorrections) {
    if (!latestByTopic.has(topic)) {
      latestValues.push(`${topic}: ${correction.corrected}`)
    }
  }

  const answerQuestions = new Set(
    recordedAnswers.map(({ question }) => question.trim()),
  )
  const pendingQuestions = state.unansweredQuestions
    .slice(-8)
    .map(({ question }) => question.trim())
  const pendingQuestionSet = new Set(pendingQuestions)
  const previousQuestions = [
    ...new Set(
      state.questionsAsked
        .slice(-8)
        .map((question) => question.trim())
        .filter(
          (question) =>
            !pendingQuestionSet.has(question) &&
            !answerQuestions.has(question) &&
            !questionsInHistory.has(question),
        ),
    ),
  ]

  const knownTopics = new Set(
    topicAnswers
      .filter(({ value }) => value !== 'unknown' && value !== 'reported')
      .map(({ topic }) => topic),
  )
  const unknowns = state.unknownInformation.slice(-24).flatMap(
    ({ question, detail, topics = [] }) => {
      const unresolvedTopics = topics.filter((topic) => !knownTopics.has(topic))
      if (topics.length > 0 && unresolvedTopics.length === 0) {
        return []
      }
      const topicLabel =
        unresolvedTopics.length > 0 ? unresolvedTopics.join(', ') : question
      const answerIsCurrent = currentText && detail?.trim() === currentText
      const answerIsRecorded = recordedAnswers.some(
        (answer) => answer.answer?.trim() === detail?.trim(),
      )
      const detailLabel =
        answerIsCurrent
          ? 'response in current patient message'
          : answerIsRecorded
            ? 'response in answers above'
            : detail
              ? formatPatientText(detail)
              : 'not known'
      const questionLabel = answerQuestions.has(question.trim())
        ? ''
        : `; question: ${excerpt(question)}`
      return [`${topicLabel}: unknown (${detailLabel})${questionLabel}`]
    },
  )

  const correctionDetails = []
  for (const correction of latestCorrections.values()) {
    const detail = correction.detail?.trim()
    if (!detail || (currentText && detail === currentText)) {
      continue
    }
    if (rawAnswers.has(detail)) {
      correctionDetails.push(`${correction.topic}: detail in answer above`)
    } else {
      rawAnswers.add(detail)
      correctionDetails.push(`${correction.topic}: ${detail}`)
    }
  }

  const additionalDetails = []
  for (const { answer } of topicAnswers) {
    if (
      answer?.trim() &&
      !(currentText && answer.trim() === currentText) &&
      !rawAnswers.has(answer.trim())
    ) {
      rawAnswers.add(answer.trim())
      additionalDetails.push(answer.trim())
    }
  }

  const sections = [
    '[Application-maintained interview summary; transcript-derived, not a new patient statement.]',
    `Original complaint: ${originalComplaint}`,
    state.bodyParts.length > 0
      ? `Body part(s): ${state.bodyParts.slice(-24).join('; ')}`
      : '',
    currentSymptoms.length > 0
      ? `Current symptoms: ${currentSymptoms.join('; ')}`
      : '',
    warningSymptoms.length > 0
      ? `Active warning signs: ${warningSymptoms.join('; ')}`
      : '',
    resolvedSymptoms.length > 0
      ? `Resolved symptoms: ${resolvedSymptoms.join('; ')}`
      : '',
    answers.length > 0 ? `Answers to date: ${answers.join('; ')}` : '',
    latestValues.length > 0
      ? `Latest confirmed values: ${latestValues.join('; ')}`
      : '',
    state.confirmedNegativeSymptoms.length > 0
      ? `Confirmed negative symptoms: ${state.confirmedNegativeSymptoms.join('; ')}`
      : '',
    unknowns.length > 0 ? `Unknown details: ${unknowns.join('; ')}` : '',
    pendingQuestions.length > 0
      ? `Pending question(s): ${pendingQuestions.join('; ')}`
      : '',
    previousQuestions.length > 0
      ? `Questions already asked: ${previousQuestions
          .slice(-8)
          .map(excerpt)
          .join('; ')}`
      : '',
    correctionDetails.length > 0
      ? `Correction details: ${correctionDetails.join('; ')}`
      : '',
    additionalDetails.length > 0
      ? `Additional patient details: ${additionalDetails.join('; ')}`
      : '',
  ]

  return sections.filter(Boolean).join('\n')
}

export function buildClinicalRetrievalQuery(message, state) {
  if (!state?.active) {
    return typeof message === 'string' ? message.trim() : ''
  }
  const pieces = []
  if (typeof state?.originalComplaint === 'string' && state.originalComplaint.trim()) {
    pieces.push(state.originalComplaint.trim())
  }
  if (Array.isArray(state?.bodyParts) && state.bodyParts.length > 0) {
    pieces.push(`Affected area: ${state.bodyParts.join(', ')}`)
  }
  if (typeof message === 'string' && message.trim()) {
    pieces.push(message.trim())
  }
  if (Array.isArray(state?.confirmedAnswers) && state.confirmedAnswers.length > 0) {
    const answers = state.confirmedAnswers
      .slice(-6)
      .map(({ answer }) => answer)
      .filter(Boolean)
    if (answers.length > 0) {
      pieces.push(`Patient answers: ${answers.join('; ')}`)
    }
  }
  return pieces.join('\n')
}

export function hasEnoughClinicalInformation(state) {
  if (!state?.originalComplaint || !Array.isArray(state.answeredTopics)) {
    return false
  }

  const topics = new Set(state.answeredTopics)
  const hasEpisodeIdentity =
    state.bodyParts?.length > 0 || topics.has('location') || topics.has('side')
  const hasTimeContext =
    topics.has('time_course') || /(?:since|yesterday|today|started|weeks?|months?|days?)/i.test(
      state.originalComplaint,
    )
  const hasImpact =
    topics.has('severity') ||
    topics.has('mobility') ||
    topics.has('range_of_motion') ||
    topics.has('weakness')
  const hasMechanismOrAssociatedFinding =
    topics.has('injury') ||
    topics.has('swelling') ||
    topics.has('stiffness') ||
    topics.has('aggravating_factors') ||
    topics.has('numbness') ||
    topics.has('joint_locking') ||
    /\b(?:after|worse|when|while|reaching|stairs|walking|bending|exercise|injury|fall|twist)\b/i.test(
      state.originalComplaint,
    ) ||
    state.confirmedAnswers?.some(({ answer }) =>
      /\b(?:worse|when|while|reaching|stairs|walking|bending|exercise|injury|fall|twist)\b/i.test(
        answer,
      ),
    )

  return (
    hasEpisodeIdentity &&
    hasTimeContext &&
    hasImpact &&
    hasMechanismOrAssociatedFinding
  )
}

export function shouldForceClinicalAssessment(message, state) {
  if (!state?.originalComplaint) {
    return false
  }
  if (state.active && isInterviewFeedbackMessage(message)) {
    return true
  }
  if (state.active && state.questionCount >= MAX_ROUTINE_QUESTIONS) {
    return true
  }
  return hasEnoughClinicalInformation(state)
}

export function removeAnsweredClinicalQuestions(reply, interviewState) {
  if (typeof reply !== 'string' || !interviewState?.answeredTopics?.length) {
    return { reply, removedQuestions: [] }
  }

  const answeredTopics = new Set(interviewState.answeredTopics)
  const sentences = reply.match(/[^.!?\n]+[.!?]?|\n+/g) ?? []
  const removedQuestions = []
  const acceptedSentences = sentences.filter((sentence) => {
    const trimmed = sentence.trim()
    if (!isQuestionSentence(trimmed)) {
      return true
    }
    const repeatedTopics = getTopics(trimmed).filter((topic) =>
      answeredTopics.has(topic),
    )
    if (repeatedTopics.length === 0) {
      return true
    }
    removedQuestions.push({ question: trimmed, topics: repeatedTopics })
    return false
  })

  return {
    reply: acceptedSentences.join('').replace(/\s{2,}/g, ' ').trim(),
    removedQuestions,
  }
}

function stripQuestionListMarker(text) {
  return text.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, '')
}

function isFollowUpQuestion(text) {
  const question = stripQuestionListMarker(text)
  if (question.endsWith('?')) {
    return true
  }
  if (
    /^(?:tell me|please tell me|could you share|please share)\b/i.test(question)
  ) {
    return true
  }
  return (
    isQuestionSentence(question) &&
    !/^(?:what i understand|what to do next|how this fits)\b/i.test(question)
  )
}

function splitFollowUpQuestion(text) {
  const question = stripQuestionListMarker(text)
  const clauses = question.split(
    /[,;]\s*(?=(?:(?:and|or)\s+)?(?:can|could|do|does|did|is|are|was|were|have|has|will|would|should|what|when|where|which|who|why|how)\b)|\s+(?:and|or)\s+(?=(?:can|could|do|does|did|is|are|was|were|have|has|will|would|should|what|when|where|which|who|why|how)\b)/i,
  )

  return clauses
    .map((clause) =>
      clause
        .trim()
        .replace(/^(?:and|or)\s+/i, '')
        .replace(/[?.!]+$/, '')
        .trim(),
    )
    .filter(Boolean)
    .map((clause) => `${clause}?`)
}

function normalizeQuestion(question) {
  return stripQuestionListMarker(question)
    .toLowerCase()
    .replace(/[^\w\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function getUrgentGuidanceInResponse(reply) {
  return /\b(?:seek|go to|call|contact)\b.{0,60}\b(?:emergency care|emergency department|urgent medical care|emergency services|112)\b/i.test(
    reply,
  )
}

function getFallbackClinicalQuestion(state) {
  const knownText = [
    state.originalComplaint,
    ...(state.reportedSymptoms ?? []),
    ...(state.confirmedAnswers ?? []).map(({ answer }) => answer),
  ].join('\n')
  const knownTopics = new Set([
    ...(state.answeredTopics ?? []),
    ...getTopics(knownText),
    ...(state.unknownInformation ?? []).flatMap(({ topics = [] }) => topics),
  ])
  const askedQuestions = new Set(
    (state.questionsAsked ?? []).map(normalizeQuestion),
  )
  const bodyParts = new Set(state.bodyParts ?? [])
  const candidates = []

  if (
    /\b(?:lock(?:ed|ing)?|stuck|catch(?:ing)?)\b/i.test(knownText) &&
    !knownTopics.has('joint_locking')
  ) {
    candidates.push('Does it physically get stuck so you cannot fully move it?')
  }

  if (
    /\b(?:back|spine|neck)\b.{0,60}\b(?:radiat\w*|shoot\w*|travel\w*|spread\w*)\b|\b(?:radiat\w*|shoot\w*|travel\w*|spread\w*)\b.{0,60}\b(?:back|spine|neck)\b/i.test(
      knownText,
    ) &&
    !knownTopics.has('numbness')
  ) {
    candidates.push('Do you have numbness or tingling in the affected area?')
  }

  if (
    /\b(?:injur\w*|fall|fell|twist\w*|impact|accident|trauma)\b/i.test(
      knownText,
    ) &&
    ['hip', 'knee', 'ankle', 'foot', 'leg'].some((part) =>
      bodyParts.has(part),
    ) &&
    !knownTopics.has('mobility')
  ) {
    candidates.push('Can you bear weight on that leg?')
  }

  if (bodyParts.size === 0 && !knownTopics.has('location')) {
    candidates.push('Which body area is affected?')
  }
  if (!knownTopics.has('time_course')) {
    candidates.push('When did this start?')
  }
  if (!knownTopics.has('severity')) {
    candidates.push('How severe is the pain, from 0 to 10?')
  }
  if (
    ['hip', 'knee', 'ankle', 'foot', 'leg'].some((part) =>
      bodyParts.has(part),
    ) &&
    !knownTopics.has('mobility')
  ) {
    candidates.push('Can you walk normally?')
  }
  if (bodyParts.size > 0 && !knownTopics.has('side')) {
    candidates.push('Which side is affected?')
  }
  if (
    /\b(?:injur\w*|fall|fell|twist\w*|impact|accident|trauma)\b/i.test(
      knownText,
    ) &&
    !knownTopics.has('swelling')
  ) {
    candidates.push('Have you noticed any swelling?')
  }

  return candidates.find(
    (question) => !askedQuestions.has(normalizeQuestion(question)),
  )
}

function getQuestionPriority(question) {
  const topics = getTopics(question)
  if (topics.length === 0) {
    return FOLLOW_UP_TOPIC_PRIORITY.length
  }
  return Math.min(
    ...topics.map((topic) => {
      const priority = FOLLOW_UP_TOPIC_PRIORITY.indexOf(topic)
      return priority < 0 ? FOLLOW_UP_TOPIC_PRIORITY.length : priority
    }),
  )
}

export function enforceClinicalFollowUpPolicy(
  reply,
  interviewState,
  { assessmentDue = false, urgent = false } = {},
) {
  if (
    typeof reply !== 'string' ||
    !interviewState?.originalComplaint ||
    urgent
  ) {
    return { reply, selectedQuestion: null }
  }

  const urgentGuidance = getUrgentGuidanceInResponse(reply)
  if (urgentGuidance && !assessmentDue) {
    return { reply, selectedQuestion: null }
  }

  const segments = reply.match(/[^.!?\n]+[.!?]?|\n+/g) ?? []
  const statements = []
  const questions = []

  for (const segment of segments) {
    if (!isFollowUpQuestion(segment)) {
      statements.push(segment)
      continue
    }

    for (const question of splitFollowUpQuestion(segment)) {
      questions.push(question)
    }
  }

  const statementText = statements.join('').replace(/\n{3,}/g, '\n\n').trim()
  if (assessmentDue) {
    return {
      reply: statementText || createCautiousClinicalAssessment('', interviewState),
      selectedQuestion: null,
    }
  }

  const addressedTopics = new Set([
    ...(interviewState.answeredTopics ?? []),
    ...(interviewState.unknownInformation ?? []).flatMap(
      ({ topics = [] }) => topics,
    ),
  ])
  const previouslyAsked = new Set(
    (interviewState.questionsAsked ?? []).map(normalizeQuestion),
  )
  const eligibleQuestions = questions
    .map((question) => ({
      question,
      topics: getTopics(question),
      normalized: normalizeQuestion(question),
    }))
    .filter(
      ({ topics, normalized }) =>
        normalized &&
        !previouslyAsked.has(normalized) &&
        !topics.some((topic) => addressedTopics.has(topic)),
    )
    .sort(
      (left, right) =>
        getQuestionPriority(left.question) - getQuestionPriority(right.question),
    )

  const selectedQuestion =
    eligibleQuestions[0]?.question ?? getFallbackClinicalQuestion(interviewState)
  if (!selectedQuestion) {
    return {
      reply: statementText || createCautiousClinicalAssessment('', interviewState),
      selectedQuestion: null,
    }
  }

  return {
    reply: [statementText, selectedQuestion].filter(Boolean).join('\n\n'),
    selectedQuestion,
  }
}

export function splitCompletedClinicalSentences(text) {
  const sentences = []
  let sentenceStart = 0

  for (let index = 0; index < text.length; index += 1) {
    if (!'.!?'.includes(text[index])) {
      continue
    }

    const nextCharacter = text[index + 1]
    if (nextCharacter && !/\s/.test(nextCharacter)) {
      continue
    }

    let sentenceEnd = index + 1
    while (sentenceEnd < text.length && /\s/.test(text[sentenceEnd])) {
      sentenceEnd += 1
    }
    sentences.push(text.slice(sentenceStart, sentenceEnd))
    sentenceStart = sentenceEnd
    index = sentenceEnd - 1
  }

  return {
    sentences,
    remainder: text.slice(sentenceStart),
  }
}

function isNegatedMatch(text, match) {
  return NEGATION_NEAR_TOPIC_PATTERN.test(
    text.slice(Math.max(0, match.index - 32), match.index),
  )
}

function removeQuotedClinicalText(text) {
  return text
    .replace(/“[^”]*”|"[^"]*"|‘[^’]*’/g, ' ')
    .replace(/(^|[\s([{])'[^'\r\n]+'(?=$|[\s)\]},.!?])/g, '$1 ')
}

function isHypotheticalClinicalStatement(statement) {
  return /\b(?:hypothetically|for example|e\.g\.|suppose|imagine|what if|if i had|if someone|if a person|in general)\b/i.test(
    statement,
  ) || /\bif\s+(?:i|you|it|they|he|she)\s+(?:were|was|had|felt)\b/i.test(
    statement,
  ) || /^\s*(?:can|could|would|should|does|do|is|are)\s+(?:a|an|the|someone|anyone|people|this condition)\b/i.test(statement)
}

function isExplicitResolution(statement) {
  return /\b(?:back to normal|normal now|feels? normal|looks? normal|all better|symptoms? (?:have |has )?(?:resolved|gone|cleared)|(?:numbness|weakness|swelling|pain) (?:has |is )?(?:resolved|gone|cleared)|no longer (?:have|feel|experience)|not experiencing (?:it|them|the symptoms))\b/i.test(
    statement,
  )
}

function isExplicitlyDeniedSignal(statement, match) {
  const before = statement.slice(Math.max(0, match.index - 70), match.index)
  const after = statement.slice(match.index + match[0].length, match.index + match[0].length + 55)
  if (/\bnot only\b/i.test(before)) {
    return false
  }

  return (
    /\b(?:no|not|never|without|deny|denies|denied|absence of|negative for|free of|don't|doesn't|didn't|haven't|hasn't|isn't|aren't|wasn't|weren't|no longer|not anymore|normal|intact)\b(?:[\s\S]{0,45})$/i.test(
      before,
    ) ||
    /^\s*(?:(?:but|however)\s+)?(?:now\s+)?(?:(?:is|are|was|were|has|have|it's|they're)\s+)?(?:not|no longer|absent|gone|resolved|normal|fine|okay|back to normal|not present|not happening|not mine|not me)\b/i.test(
      after,
    ) ||
    /^\s*(?:,\s*)?(?:but|however)\s+(?:now\s+)?(?:(?:it|they|that)\s+)?(?:(?:is|are|was|were|has|have|it's|they're)\s+)?(?:not|no longer|gone|resolved|normal|fine|okay)\b/i.test(
      after,
    ) ||
    /^\s*(?:was|is)\s+(?:wrong|incorrect|not true|a mistake)\b/i.test(after)
  )
}

function isHistoricalClinicalStatement(statement) {
  return (
    /\b(?:last year|years ago|months ago|in the past|previously|used to|as a child)\b/i.test(
      statement,
    ) &&
    !/\b(?:now|currently|still|today|new|sudden(?:ly)?|worsening|getting worse|progressive(?:ly)?|returned|came back|again)\b/i.test(
      statement,
    )
  )
}

function getUrgentBodyParts(statement) {
  const bodyParts = getBodyParts(statement)
  if (
    bodyParts.includes('back') &&
    !/\b(?:back|spine|lumbar)\b.{0,35}\b(?:pain|ache(?:s|d|ing)?|hurt|sore|stiff|injur\w*|fall|fell|weak|numb)\b|\b(?:pain|ache(?:s|d|ing)?|hurt|sore|stiff|injur\w*|fall|fell|weak|numb)\b.{0,35}\b(?:back|spine|lumbar)\b/i.test(
      statement,
    )
  ) {
    return bodyParts.filter((bodyPart) => bodyPart !== 'back')
  }
  return bodyParts
}

function getUrgentSignalLocation(statement, index, fallback) {
  const locations = []
  const relevantBodyParts = new Set(getUrgentBodyParts(statement))
  for (const [bodyPart, pattern] of BODY_PART_PATTERNS) {
    if (!relevantBodyParts.has(bodyPart)) {
      continue
    }
    const matches = statement.matchAll(new RegExp(pattern.source, 'gi'))
    for (const match of matches) {
      locations.push({
        bodyPart,
        distance: Math.abs(match.index - index),
      })
    }
  }
  locations.sort((left, right) => left.distance - right.distance)
  if (locations[0] && locations[0].distance <= 55) {
    return locations[0].bodyPart
  }
  const jointMatch = statement.match(/\bjoint\b/i)
  if (jointMatch && Math.abs(jointMatch.index - index) <= 55) {
    return 'joint'
  }
  return fallback || 'unspecified'
}

function collectUrgentClinicalSignals(message, history) {
  const entries = Array.isArray(history) ? [...history] : []
  const lastUserMessage = [...entries]
    .reverse()
    .find((entry) => entry?.role === 'user')
  if (
    typeof message === 'string' &&
    message.trim() &&
    messageText(lastUserMessage).trim() !== message.trim()
  ) {
    entries.push({ role: 'user', message_content: message })
  }
  if (entries.length === 0 && typeof message === 'string' && message.trim()) {
    entries.push({ role: 'user', message_content: message })
  }
  const userEntries = entries.filter((entry) => entry?.role === 'user')
  const complaintStart = findComplaintStart(userEntries)
  const relevantUserEntries =
    complaintStart >= 0 ? userEntries.slice(complaintStart) : userEntries
  const conversationStart = entries.indexOf(relevantUserEntries[0])
  const relevantEntries =
    conversationStart >= 0 ? entries.slice(conversationStart) : entries
  const signals = new Map()
  let latestBodyPart = ''
  let latestAssistantQuestion = ''
  const setSignal = (signal, location, value) => {
    if (!signals.has(signal)) {
      signals.set(signal, new Map())
    }
    signals.get(signal).set(location, value)
  }

  for (const entry of relevantEntries) {
    const rawText = messageText(entry)
    if (entry?.role === 'assistant') {
      latestAssistantQuestion = rawText
      continue
    }
    if (entry?.role !== 'user') {
      continue
    }
    const text = removeQuotedClinicalText(rawText)
    const sentences = text.match(/[^.!?;\n]+/g) ?? []
    const statements = sentences.flatMap((sentence) =>
      sentence.split(/\b(?:but|however|although|except)\b/i),
    )
    for (const sentence of statements) {
      if (isHypotheticalClinicalStatement(sentence)) {
        continue
      }

      const bodyParts = getUrgentBodyParts(sentence)
      const bodyPart = bodyParts.at(-1)
      if (bodyPart) {
        latestBodyPart = bodyPart
      }
      const location =
        bodyPart || (/\bjoint\b/i.test(sentence) ? 'joint' : latestBodyPart) || 'unspecified'
      if (isExplicitResolution(sentence)) {
        for (const signal of RESOLVED_URGENT_SIGNALS) {
          setSignal(signal, location, false)
        }
      }
      const events = []
      for (const [signal, pattern] of URGENT_SIGNAL_PATTERNS) {
        const matches = sentence.matchAll(new RegExp(pattern.source, 'gi'))
        for (const match of matches) {
          events.push({
            signal,
            match,
            index: match.index,
          })
        }
      }

      events.sort((left, right) => left.index - right.index)
      for (const { signal, match } of events) {
        const location = getUrgentSignalLocation(
          sentence,
          match.index,
          latestBodyPart,
        )
        if (
          isUncertainUrgentMention(sentence, signal, match) &&
          !['fractureDislocation', 'deformity', 'openWound'].includes(signal)
        ) {
          continue
        }
        const value = isExplicitlyDeniedSignal(sentence, match)
          ? false
          : isHistoricalClinicalStatement(sentence)
            ? false
            : true
        if (signal === 'canBearWeight' && value) {
          setSignal('unableWeight', location, false)
        } else if (signal === 'canUseLimb' && value) {
          setSignal('unableUseLimb', location, false)
        } else {
          setSignal(signal, location, value)
        }
      }

      const shortAnswer = sentence
        .trim()
        .match(/^(yes|yeah|yep|correct|no|nope|not really)[.! ]*$/i)
      if (shortAnswer && latestAssistantQuestion) {
        const answerIsYes = /^(?:yes|yeah|yep|correct)\b/i.test(shortAnswer[1])
        const answerIsNo = /^(?:no|nope|not really)\b/i.test(shortAnswer[1])
        const weightBearingQuestion =
          /\b(?:can|could|are)\s+you\s+(?:still\s+)?(?:able to\s+)?(?:bear weight|put weight|walk|stand|take steps)\b/i.test(
            latestAssistantQuestion,
          )
        if (weightBearingQuestion && (answerIsYes || answerIsNo)) {
          setSignal('unableWeight', location, answerIsNo)
        } else {
          const questionSignals = URGENT_SIGNAL_PATTERNS.filter(
            ([, pattern]) => pattern.test(latestAssistantQuestion),
          ).map(([signal]) => signal)
          if (
            (answerIsYes || answerIsNo) &&
            questionSignals.length === 1 &&
            !/\bor\b/i.test(latestAssistantQuestion)
          ) {
            setSignal(
              questionSignals[0],
              location,
              answerIsYes,
            )
          }
        }
      }
    }
    latestAssistantQuestion = ''
  }

  return signals
}

function getActiveOllamaWarningSymptoms(history) {
  const signals = collectUrgentClinicalSignals('', history)
  const uncertainSignals = getUncertainOllamaWarningSignals(history)
  return [...signals.entries()].flatMap(([signal, locations]) => {
    const label = OLLAMA_WARNING_SIGNAL_LABELS[signal]
    if (!label) {
      return []
    }

    const activeLocations = [...locations.entries()]
      .filter(
        ([location, active]) =>
          active &&
          !uncertainSignals.has(`${signal}:${location}`),
      )
      .map(([location]) => location)
    if (activeLocations.length === 0) {
      return []
    }

    const locationLabel =
      activeLocations.length <= 3
        ? activeLocations.join(', ')
        : `${activeLocations.slice(0, 3).join(', ')} and other areas`
    return [`${label} (${locationLabel})`]
  })
}

function getUncertainOllamaWarningSignals(history) {
  const entries = Array.isArray(history) ? history : []
  const userEntries = entries.filter((entry) => entry?.role === 'user')
  const complaintStart = findComplaintStart(userEntries)
  const relevantUserEntries =
    complaintStart >= 0 ? userEntries.slice(complaintStart) : userEntries
  const conversationStart = entries.indexOf(relevantUserEntries[0])
  const relevantEntries =
    conversationStart >= 0 ? entries.slice(conversationStart) : entries
  const uncertainSignals = new Set()
  const warningSignals = new Set(['coldLimb', 'discoloredLimb'])
  let latestBodyPart = ''

  for (const entry of relevantEntries) {
    if (entry?.role !== 'user') {
      continue
    }

    const text = removeQuotedClinicalText(messageText(entry))
    const sentences = text.match(/[^.!?;\n]+/g) ?? []
    const statements = sentences.flatMap((sentence) =>
      sentence.split(/\b(?:but|however|although|except)\b/i),
    )
    for (const statement of statements) {
      if (isHypotheticalClinicalStatement(statement)) {
        continue
      }

      const bodyParts = getUrgentBodyParts(statement)
      const bodyPart = bodyParts.at(-1)
      if (bodyPart) {
        latestBodyPart = bodyPart
      }

      const location =
        bodyPart ||
        (/\bjoint\b/i.test(statement) ? 'joint' : latestBodyPart) ||
        'unspecified'
      if (isExplicitResolution(statement)) {
        for (const signal of warningSignals) {
          uncertainSignals.delete(`${signal}:${location}`)
        }
      }

      for (const signal of warningSignals) {
        const pattern = URGENT_SIGNAL_PATTERNS.find(
          ([name]) => name === signal,
        )?.[1]
        if (!pattern) {
          continue
        }

        const matches = statement.matchAll(new RegExp(pattern.source, 'gi'))
        for (const match of matches) {
          const signalLocation = getUrgentSignalLocation(
            statement,
            match.index,
            latestBodyPart,
          )
          const key = `${signal}:${signalLocation}`
          if (
            isExplicitlyDeniedSignal(statement, match) ||
            isHistoricalClinicalStatement(statement)
          ) {
            uncertainSignals.delete(key)
          } else if (isUncertainOllamaWarningMention(statement, match)) {
            uncertainSignals.add(key)
          } else {
            uncertainSignals.delete(key)
          }
        }
      }
    }
  }

  return uncertainSignals
}

function isUncertainOllamaWarningMention(statement, match) {
  const resetPattern = /\b(?:actually|correction|i meant|i mean|sorry)\b/gi
  const resetPositions = [...statement.matchAll(resetPattern)].map(
    (reset) => reset.index + reset[0].length,
  )
  const contextStart = Math.max(
    0,
    ...resetPositions.filter((position) => position < match.index),
  )
  const before = statement.slice(
    Math.max(contextStart, match.index - 80),
    match.index,
  )
  const after = statement.slice(
    match.index + match[0].length,
    match.index + match[0].length + 45,
  )
  return (
    /\b(?:maybe|possibly|perhaps|might|may|could|if|i think|i suspect|not sure|unsure|don't know|do not know|can't tell|cannot tell)\b[\s\S]{0,80}$/i.test(
      before,
    ) ||
    /^\s*(?:,\s*)?(?:maybe|possibly|perhaps|i think|i suspect|not sure|unsure|don't know|do not know|can't tell|cannot tell)\b/i.test(
      after,
    )
  )
}

function isUncertainUrgentMention(statement, signal, match) {
  if (!['weakness', 'sensoryChange', 'hot', 'swollen', 'fever'].includes(signal)) {
    return false
  }
  const preceding = statement.slice(Math.max(0, match.index - 45), match.index)
  return /\b(?:not sure|unsure|don't know|do not know|can't tell|cannot tell|maybe|possibly)\b[\s\S]{0,35}$/i.test(
    preceding,
  )
}

function hasUrgentSignal(signals, signal) {
  return [...(signals.get(signal)?.values() ?? [])].some(Boolean)
}

function hasLocatedUrgentSignal(signals, signal) {
  return [...(signals.get(signal)?.entries() ?? [])].some(
    ([location, present]) => present && location !== 'unspecified',
  )
}

function hasCoLocatedUrgentSignals(signals, leftSignal, rightSignal) {
  const left = signals.get(leftSignal)
  const right = signals.get(rightSignal)
  if (!left || !right) {
    return false
  }
  for (const [location, present] of left) {
    if (!present) {
      continue
    }
    if (
      right.get(location) === true ||
      right.get('unspecified') === true ||
      (location === 'unspecified' &&
        [...right.values()].some(Boolean))
    ) {
      return true
    }
  }
  return false
}

export function getUrgentClinicalAssessment(message, history = []) {
  if (typeof message !== 'string' || !message.trim()) {
    return null
  }

  const signals = collectUrgentClinicalSignals(message, history)
  const hotSwollenJoint = hasCoLocatedUrgentSignals(signals, 'hot', 'swollen')
  const feverOrUnwell =
    hasUrgentSignal(signals, 'fever') || hasUrgentSignal(signals, 'unwell')
  const severeJointPain =
    hasCoLocatedUrgentSignals(signals, 'hot', 'severePain') ||
    hasCoLocatedUrgentSignals(signals, 'swollen', 'severePain')
  const backEmergency =
    hasUrgentSignal(signals, 'backPain') &&
    (hasUrgentSignal(signals, 'bladderBowel') ||
      hasUrgentSignal(signals, 'saddleNumbness') ||
      hasUrgentSignal(signals, 'progressiveLegWeakness'))
  const circulationEmergency =
    hasLocatedUrgentSignal(signals, 'coldLimb') ||
    hasLocatedUrgentSignal(signals, 'discoloredLimb')
  const suddenNeurologicalLoss =
    hasUrgentSignal(signals, 'suddenLoss') &&
    (hasUrgentSignal(signals, 'weakness') ||
      hasUrgentSignal(signals, 'sensoryChange'))
  const acuteNeurologicalChange =
    hasUrgentSignal(signals, 'acuteChange') &&
    (hasUrgentSignal(signals, 'weakness') ||
      hasUrgentSignal(signals, 'sensoryChange'))
  const injuryWithSevereFunctionLoss =
    hasCoLocatedUrgentSignals(signals, 'injury', 'deformity') ||
    hasCoLocatedUrgentSignals(signals, 'injury', 'openWound') ||
    (hasCoLocatedUrgentSignals(signals, 'injury', 'severePain') &&
      hasCoLocatedUrgentSignals(signals, 'injury', 'unableUseLimb'))

  if (
    backEmergency ||
    circulationEmergency ||
    suddenNeurologicalLoss ||
    hasUrgentSignal(signals, 'severeInjury') ||
    injuryWithSevereFunctionLoss ||
    (hotSwollenJoint && (feverOrUnwell || severeJointPain)) ||
    hasUrgentSignal(signals, 'openWound')
  ) {
    const reason = backEmergency
      ? 'New back pain with bladder or bowel changes, saddle-area numbness, or progressive leg weakness can signal serious nerve compression.'
      : circulationEmergency
        ? 'A cold or unusually discoloured limb can signal a circulation or nerve problem.'
        : suddenNeurologicalLoss
          ? 'Sudden loss of limb strength or sensation can be a time-sensitive warning sign.'
          : hasUrgentSignal(signals, 'severeInjury')
            ? 'A severe injury can involve damage that needs immediate medical assessment.'
          : injuryWithSevereFunctionLoss
            ? 'A severe injury with deformity, an open wound, or inability to use the limb needs immediate assessment.'
            : hotSwollenJoint
              ? 'A hot, swollen joint with fever, feeling very unwell, or severe pain can signal a time-sensitive problem.'
              : 'An open wound or exposed bone after an injury needs immediate medical assessment.'
    return `${reason} Please seek urgent medical care now at the nearest emergency department, or call your local emergency number if symptoms are severe or travel is unsafe. Do not wait for another chatbot question. This is not a confirmed diagnosis.`
  }

  const unableAfterInjury = hasCoLocatedUrgentSignals(
    signals,
    'injury',
    'unableWeight',
  )
  const possibleFracture =
    hasUrgentSignal(signals, 'fractureDislocation') ||
    hasUrgentSignal(signals, 'deformity')
  const severeInjuryPain = hasCoLocatedUrgentSignals(
    signals,
    'injury',
    'severePain',
  )
  if (
    unableAfterInjury ||
    possibleFracture ||
    severeInjuryPain ||
    acuteNeurologicalChange
  ) {
    const reason = unableAfterInjury
      ? 'New inability to bear weight or walk after an injury can occur with a significant injury, including a fracture.'
      : possibleFracture
        ? 'The reported deformity or possible fracture/dislocation needs an in-person assessment.'
        : severeInjuryPain
          ? 'Severe pain after an injury can indicate a significant injury that cannot be assessed safely in chat.'
          : 'New or worsening limb weakness or altered sensation needs prompt medical assessment.'
    return `${reason} Please seek urgent same-day medical care; go to an emergency department sooner if symptoms are severe or worsening. Do not wait for another chatbot question. No diagnosis can be confirmed here.`
  }

  return null
}

export function createCautiousClinicalAssessment(acknowledgement = '', state = null) {
  const bodyParts =
    Array.isArray(state?.bodyParts) && state.bodyParts.length > 0
      ? state.bodyParts.join(' and ')
      : 'the affected musculoskeletal area'
  const knownText = [
    ...((state?.reportedSymptoms?.length ?? 0) > 0
      ? [state.originalComplaint]
      : []),
    ...(state?.reportedSymptoms ?? []),
    ...(state?.confirmedAnswers ?? []).map(({ answer }) => answer),
  ]
    .filter(Boolean)
    .join(' ')
  const symptomsResolved =
    (state?.reportedSymptoms?.length ?? 0) === 0 &&
    (state?.resolvedSymptoms?.length ?? 0) > 0
  const sideWasCorrected = state?.corrections?.some(
    ({ topic }) => topic === 'side',
  )
  const reports =
    Array.isArray(state?.reportedSymptoms) && state.reportedSymptoms.length > 0
      ? state.reportedSymptoms
          .slice(-3)
          .map((report) =>
            sideWasCorrected
              ? report
                  .replace(/\b(?:left|right|both)\b/gi, '')
                  .replace(/\s{2,}/g, ' ')
                  .replace(/\s+([,.])/g, '$1')
                  .trim()
              : report,
          )
          .join('; ')
      : symptomsResolved
        ? `no current symptoms reported; previously, ${state.resolvedSymptoms.slice(-2).join('; ')}`
      : state?.originalComplaint || 'the reported orthopedic complaint'
  const currentSide = state?.answersByTopic?.side
  const correction = currentSide
    ? ` The latest confirmed side is ${currentSide}.`
    : ''
  const sufficient = hasEnoughClinicalInformation(state)
  const injuryReported =
    state?.answersByTopic?.injury !== 'no' &&
    /\b(?:injur\w*|fall|fell|twist\w*|impact|accident|trauma)\b/i.test(
      knownText,
    )
  const activityLinked =
    /\b(?:worse when|worse with|pain(?:ful)? when|pain(?:ful)? with|after|while|during)\b.{0,35}\b(?:reach\w*|lift\w*|walk\w*|run\w*|bend\w*|twist\w*|stairs|exercise|activity|overhead)\b/i.test(
      knownText,
    )
  const movementLimited =
    /\b(?:stiff\w*|difficult to (?:move|bend|straighten|raise|lift)|limited (?:movement|motion)|cannot fully move)\b/i.test(
      knownText,
    )
  const radiating =
    /\b(?:radiat\w*|shoot\w*|travel(?:s|ing)? down|spread\w* to)\b/i.test(
      knownText,
    )

  let assessment
  if (symptomsResolved) {
    assessment =
      'You report that the previously described symptoms have resolved. I cannot treat them as currently present or identify their cause from this chat.'
  } else if (!sufficient) {
    assessment =
      'The details available so far do not support identifying a most likely cause. I cannot narrow this to a specific condition without more information or an examination.'
  } else if (injuryReported) {
    assessment =
      'A soft-tissue injury is one possibility because you reported symptoms after an injury. A fracture or other injury cannot be ruled out from chat alone.'
  } else if (radiating && (state?.bodyParts ?? []).some((part) => ['back', 'neck'].includes(part))) {
    assessment =
      'Nerve irritation is one possibility because you reported pain traveling from the back or neck. This does not establish the cause or which structure is involved.'
  } else if (activityLinked) {
    assessment =
      'Muscle or tendon irritation is one possibility because you reported symptoms linked with movement or activity. This does not identify a specific injured structure.'
  } else if (movementLimited) {
    assessment =
      'Joint or nearby soft-tissue irritation could fit the stiffness or movement difficulty you reported, but the available details do not identify a specific cause.'
  } else {
    assessment =
      'The reported details are not specific enough to identify a most likely cause without guessing.'
  }

  const unknowns = [
    ...(state?.unknownInformation ?? []).map(({ question, detail }) =>
      `${question.replace(/[?!.]+$/g, '')} (you were unsure: ${detail})`,
    ),
    ...(state?.unansweredQuestions ?? []).map(({ question }) =>
      question.replace(/[?!.]+$/g, ''),
    ),
  ]
  const uncertainty =
    unknowns.length > 0
      ? `Important unknowns: ${unknowns.slice(-4).join('; ')}. These are not assumed to be absent.`
      : 'Details not discussed in this chat are not assumed to be absent.'

  return `${acknowledgement}Current reports: ${reports} involving ${bodyParts}.${correction} Preliminary assessment: ${assessment} ${uncertainty} What to do next: use relative rest, avoid movements that clearly worsen symptoms, and seek in-person medical assessment for ongoing, worsening, or limiting pain. Seek urgent medical care for a severe injury, open wound or deformity, inability to bear weight after an injury, a hot swollen joint with fever, new weakness or numbness, or back symptoms with groin numbness or loss of bladder or bowel control.`
}

export function getForcedClinicalAssessment(message, interviewState) {
  if (!interviewState?.active) {
    return null
  }

  const feedback = isInterviewFeedbackMessage(message)
  if (!feedback && interviewState.questionCount < MAX_ROUTINE_QUESTIONS) {
    return null
  }

  const lockingNeedsClarification =
    !feedback &&
    /\b(?:lock(?:ed|ing)?|stuck|catch(?:ing)?)\b/i.test(message) &&
    !interviewState.answeredTopics.includes('joint_locking')
  if (lockingNeedsClarification) {
    return null
  }

  const acknowledgement = feedback
    ? 'I hear you, and I will stop the routine questions. '
    : ''

  return createCautiousClinicalAssessment(acknowledgement, interviewState)
}
