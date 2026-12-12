import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { createPostChatMessage } from '../src/controllers/chatController.js'
import { buildConversationMessages } from '../src/services/ai/conversationFormatter.js'
import { OLLAMA_SYSTEM_INSTRUCTION } from '../src/services/ai/systemInstruction.js'
import {
  buildClinicalRetrievalQuery,
  buildClinicalInterviewState,
  createCautiousClinicalAssessment,
  enforceClinicalFollowUpPolicy,
  formatClinicalInterviewContext,
  formatOllamaClinicalInterviewContext,
  getEpisodeTransitionClarification,
  getForcedClinicalAssessment,
  getUrgentClinicalAssessment,
  hasEnoughClinicalInformation,
  removeAnsweredClinicalQuestions,
  shouldForceClinicalAssessment,
} from '../src/services/clinicalInterviewGuard.js'

const guestSessionId = 'c0a80123-4567-489a-9abc-1234567890ab'
const conversationId = 'd0a80123-4567-489a-9abc-1234567890ab'

function createConversation(questionCount, latestMessage) {
  const history = [
    { role: 'user', message_content: 'My shoulder has hurt for two weeks.' },
  ]

  for (let index = 0; index < questionCount - 1; index += 1) {
    history.push(
      { role: 'assistant', message_content: `Follow-up question ${index + 1}?` },
      { role: 'user', message_content: `Answer ${index + 1}.` },
    )
  }

  history.push(
    {
      role: 'assistant',
      message_content: `One more focused question?`,
    },
    { role: 'user', message_content: latestMessage },
  )

  return history
}

function createResponse() {
  return {
    statusCode: undefined,
    body: undefined,
    status(statusCode) {
      this.statusCode = statusCode
      return this
    },
    json(body) {
      this.body = body
      return this
    },
  }
}

function createStreamingResponse() {
  const response = Object.assign(new EventEmitter(), createResponse())
  response.headers = {}
  response.headersSent = false
  response.writableEnded = false
  response.destroyed = false
  response.bodyText = ''
  response.setHeader = function setHeader(name, value) {
    this.headers[name] = value
  }
  response.flushHeaders = function flushHeaders() {
    this.headersSent = true
  }
  response.write = function write(chunk) {
    this.headersSent = true
    this.bodyText += chunk
  }
  response.end = function end() {
    this.writableEnded = true
  }
  return response
}

function createInterviewHandler(provider, history, onSave = () => {}) {
  const options = {
    provider,
    repository: {
      async prepareGuestMessage() {
        return conversationId
      },
      async getGuestConversationMessages() {
        return history
      },
      async saveAssistantMessage(message) {
        onSave(message)
      },
    },
    onTiming() {},
  }

  if (provider.name === 'openrouter') {
    options.getOpenRouterModel = () => 'vendor/test:free'
    options.resolveModelSelection = async () => ({
      provider: 'openrouter',
      modelId: 'vendor/test:free',
      hosting: 'cloud',
      capabilities: ['text'],
    })
    options.createProvider = () => provider
  }

  return createPostChatMessage(options)
}

test('tracks the original complaint, answers, and previously asked questions', () => {
  const state = buildClinicalInterviewState([
    { role: 'user', message_content: 'Hi!' },
    { role: 'assistant', message_content: 'What would you like help with?' },
    { role: 'user', message_content: 'My wrist hurts after a fall.' },
    { role: 'assistant', message_content: 'Can you move your fingers?' },
    { role: 'user', message_content: 'Yes, but it hurts.' },
  ])

  assert.equal(state.originalComplaint, 'My wrist hurts after a fall.')
  assert.equal(state.confirmedAnswers[0].question, 'Can you move your fingers?')
  assert.equal(state.confirmedAnswers[0].answer, 'Yes, but it hurts.')
  assert.deepEqual(state.confirmedAnswers[0].topics, ['body_part_movement'])
  assert.equal(state.confirmedAnswers[0].interpretation, 'yes')
  assert.deepEqual(state.questionsAsked, ['Can you move your fingers?'])
  assert.equal(state.answersByTopic.body_part_movement, 'yes')
  assert.equal(state.questionCount, 1)
  assert.equal(state.active, true)
})

test('suppresses an answered mobility question phrased differently', () => {
  const state = buildClinicalInterviewState([
    { role: 'user', message_content: 'My knee hurts.' },
    { role: 'assistant', message_content: 'Can you walk normally?' },
    { role: 'user', message_content: 'Yes, I can walk normally.' },
  ])
  const filtered = removeAnsweredClinicalQuestions(
    'Can you put weight on your leg?',
    state,
  )

  assert.deepEqual(filtered.removedQuestions[0].topics, ['mobility'])
  assert.equal(filtered.reply, '')
  assert.equal(
    removeAnsweredClinicalQuestions('Is walking difficult?', state).reply,
    '',
  )
})

test('does not treat locking as the same information as walking ability', () => {
  const state = buildClinicalInterviewState([
    { role: 'user', message_content: 'My knee hurts.' },
    { role: 'assistant', message_content: 'Can you walk normally?' },
    { role: 'user', message_content: 'Yes, I can walk normally.' },
  ])

  assert.deepEqual(
    removeAnsweredClinicalQuestions(
      'Does the knee physically get stuck?',
      state,
    ),
    { reply: 'Does the knee physically get stuck?', removedQuestions: [] },
  )
  assert.equal(
    removeAnsweredClinicalQuestions(
      'Does walking make the pain worse?',
      state,
    ).reply,
    'Does walking make the pain worse?',
  )
})

test('interprets short answers in the preceding question context', () => {
  const cases = [
    ['Can you walk normally?', 'Yes', 'mobility', 'yes'],
    ['Can you walk normally?', 'No', 'mobility', 'no'],
    ['Which side is affected?', 'Both', 'side', 'both'],
    ['Which side is affected?', 'Left', 'side', 'left'],
    ['How severe is it, from 0 to 10?', '3', 'severity', '3'],
    ['How severe is it, from 0 to 10', '4', 'severity', '4'],
    ['How intense is the pain from 0 to 10', '7/10', 'severity', '7'],
    ['Rate your pain from 0 to 10', '3 out of 10', 'severity', '3'],
    ['How severe is it, from 0 to 10?', '7/10', 'severity', '7'],
    ['How severe is it, from 0 to 10?', '3 out of 10', 'severity', '3'],
    ['When did it start?', 'Yesterday', 'time_course', 'yesterday'],
    ['Where is it, inside or outside?', 'Inside', 'location', 'inside'],
    ['How long does stiffness last?', 'Few minutes', 'time_course', 'few minutes'],
  ]

  for (const [question, answer, topic, interpretation] of cases) {
    const state = buildClinicalInterviewState([
      { role: 'user', message_content: 'My ankle hurts.' },
      { role: 'assistant', message_content: question },
      { role: 'user', message_content: answer },
    ])
    assert.equal(state.answersByTopic[topic], interpretation, answer)
  }

  const ambiguousYes = buildClinicalInterviewState([
    { role: 'user', message_content: 'My wrist hurts.' },
    { role: 'assistant', message_content: 'Which side is affected?' },
    { role: 'user', message_content: 'Yes.' },
  ])
  assert.equal(ambiguousYes.answersByTopic.side, undefined)
  assert.equal(ambiguousYes.unknownInformation.length, 1)
})

test('does not interpret generic rating answers as orthopedic pain severity', () => {
  const exactNegativeCase = buildClinicalInterviewState([
    { role: 'user', message_content: 'I have pain in my right knee.' },
    {
      role: 'assistant',
      message_content: 'How would you rate this answer from 0 to 10?',
    },
    { role: 'user', message_content: '4' },
  ])
  assert.equal(exactNegativeCase.answersByTopic.severity, undefined)
  assert.equal(exactNegativeCase.answeredTopics.includes('severity'), false)
  assert.ok(
    exactNegativeCase.confirmedAnswers.every(
      ({ topics }) => !topics.includes('severity'),
    ),
  )

  for (const question of [
    'Rate this explanation.',
    'Rate this explanation?',
    'Score my experience.',
    'Score my experience?',
    'How would you rate this answer?',
    'How would you rate this answer from 0 to 10?',
  ]) {
    const state = buildClinicalInterviewState([
      { role: 'user', message_content: 'My knee hurts.' },
      { role: 'assistant', message_content: question },
      { role: 'user', message_content: '4' },
    ])

    assert.equal(state.answersByTopic.severity, undefined, question)
    assert.ok(
      state.confirmedAnswers.every(
        ({ topics }) => !topics.includes('severity'),
      ),
      question,
    )
  }
})

test('corrections replace earlier answers and explicit negatives stay explicit', () => {
  const corrected = buildClinicalInterviewState([
    { role: 'user', message_content: 'My wrist hurts.' },
    { role: 'assistant', message_content: 'Which side is affected?' },
    { role: 'user', message_content: 'Right.' },
    { role: 'assistant', message_content: 'Which side did you say?' },
    { role: 'user', message_content: 'Actually, left, not right.' },
    { role: 'assistant', message_content: 'Have you noticed swelling?' },
    { role: 'user', message_content: 'No.' },
  ])

  assert.equal(corrected.answersByTopic.side, 'left')
  assert.equal(corrected.corrections[0].previous, 'right')
  assert.equal(corrected.corrections[0].corrected, 'left')
  assert.deepEqual(corrected.confirmedNegativeSymptoms, ['swelling'])
  assert.deepEqual(corrected.unknownInformation, [])
})

test('a late correction remains the current fact and appears in continuity context', () => {
  const history = [
    { role: 'user', message_content: 'My right knee hurts.' },
    { role: 'assistant', message_content: 'Which side is affected?' },
    { role: 'user', message_content: 'Right.' },
  ]
  for (let index = 0; index < 60; index += 1) {
    history.push(
      { role: 'assistant', message_content: 'Understood.' },
      { role: 'user', message_content: 'Okay.' },
    )
  }
  history.push({
    role: 'user',
    message_content: 'Actually, the pain is in my left knee, not my right knee.',
  })

  const state = buildClinicalInterviewState(history)
  const context = formatClinicalInterviewContext(state)

  assert.equal(state.answersByTopic.side, 'left')
  assert.equal(state.corrections.at(-1).previous, 'right')
  assert.equal(state.latestAnswersByTopic.side.value, 'left')
  assert.match(context, /side: left/i)
  assert.match(context, /left knee, not my right knee/i)
})

test('a corrected injury date is the latest time-course detail', () => {
  const correction =
    'Correction: the injury happened Friday, not Wednesday.'
  const state = buildClinicalInterviewState([
    { role: 'user', message_content: 'I injured my right knee on Monday.' },
    { role: 'assistant', message_content: 'When did the injury happen?' },
    { role: 'user', message_content: 'It happened Wednesday.' },
    { role: 'assistant', message_content: 'When did the injury happen?' },
    { role: 'user', message_content: correction },
  ])
  const context = formatClinicalInterviewContext(state)

  assert.equal(state.latestAnswersByTopic.time_course.answer, correction)
  assert.equal(
    state.corrections.at(-1).detail,
    correction,
  )
  assert.match(context, /Friday, not Wednesday/i)
})

test('formats multiple facts by topic without treating a corrected side as severity or movement', () => {
  const answer =
    '6 out of 10 and difficult to raise. Actually, I meant the left shoulder.'
  const history = [
    {
      role: 'user',
      message_content:
        'My right shoulder has hurt for two weeks after reaching overhead.',
    },
    { role: 'assistant', message_content: 'Which side is affected?' },
    { role: 'user', message_content: 'Right.' },
  ]
  for (let index = 0; index < 12; index += 1) {
    history.push(
      { role: 'assistant', message_content: 'Understood.' },
      { role: 'user', message_content: 'Okay.' },
    )
  }
  history.push(
    { role: 'assistant', message_content: 'How severe is the pain?' },
    { role: 'user', message_content: answer },
  )

  const state = buildClinicalInterviewState(history)
  const summary = formatOllamaClinicalInterviewContext(state, answer)

  assert.match(summary, /severity: 6\/10/i)
  assert.match(summary, /range_of_motion: difficult to raise/i)
  assert.match(summary, /side: left \(corrected from right\)/i)
  assert.match(summary, /time_course: two weeks/i)
  assert.doesNotMatch(summary, /severity: left|range_of_motion: left/i)
  assert.match(summary, /Q: How severe is the pain\? A: current patient message above/)
  assert.equal(summary.split(answer).length - 1, 0)
})

test('uses the latest explicit severity correction', () => {
  const answer = '6 out of 10. Actually, I meant 8 out of 10.'
  const state = buildClinicalInterviewState([
    { role: 'user', message_content: 'My shoulder hurts.' },
    { role: 'assistant', message_content: 'How severe is the pain?' },
    { role: 'user', message_content: answer },
  ])
  const summary = formatOllamaClinicalInterviewContext(state, answer)

  assert.match(summary, /severity: 8\/10/i)
  assert.doesNotMatch(summary, /severity: 6\/10/i)
})

test('does not treat a severity comparison as a correction', () => {
  const answer = 'The pain is 6 out of 10 rather than 2 out of 10.'
  const state = buildClinicalInterviewState([
    { role: 'user', message_content: 'My shoulder hurts.' },
    { role: 'assistant', message_content: 'How severe is the pain?' },
    { role: 'user', message_content: answer },
  ])
  const summary = formatOllamaClinicalInterviewContext(state, answer)

  assert.match(summary, /severity: 6\/10/i)
  assert.doesNotMatch(summary, /severity: 2\/10/i)
})

test('uses the latest explicit movement correction', () => {
  const answer = "I can't raise it. Actually, I can raise it normally now."
  const state = buildClinicalInterviewState([
    { role: 'user', message_content: 'My shoulder hurts.' },
    { role: 'assistant', message_content: 'Can you raise your arm?' },
    { role: 'user', message_content: answer },
  ])
  const summary = formatOllamaClinicalInterviewContext(state, answer)

  assert.match(summary, /range_of_motion: normal/i)
  assert.doesNotMatch(summary, /range_of_motion: can't raise/i)

  const correctedAfterUncertainty =
    "I am not sure if I can raise it. Actually, I can raise it normally now."
  const correctedState = buildClinicalInterviewState([
    { role: 'user', message_content: 'My shoulder hurts.' },
    { role: 'assistant', message_content: 'Can you raise your arm?' },
    { role: 'user', message_content: correctedAfterUncertainty },
  ])
  const correctedSummary = formatOllamaClinicalInterviewContext(
    correctedState,
    correctedAfterUncertainty,
  )

  assert.match(correctedSummary, /range_of_motion: normal/i)
})

test('uses a later movement statement after a contrast while preserving other topics', () => {
  const answer = "I can't raise it but I can raise it now."
  const history = [
    { role: 'user', message_content: 'My right shoulder hurts.' },
    { role: 'assistant', message_content: 'How severe is the pain?' },
    { role: 'user', message_content: '6 out of 10.' },
    { role: 'assistant', message_content: 'Can you raise your arm?' },
    { role: 'user', message_content: answer },
  ]
  const state = buildClinicalInterviewState(history)
  const summary = formatOllamaClinicalInterviewContext(state, answer)

  assert.match(summary, /range_of_motion: able to raise/i)
  assert.match(summary, /severity: 6\/10/i)
  assert.match(summary, /side: right/i)
  assert.doesNotMatch(summary, /range_of_motion: can't raise/i)

  const explicitAfterUncertainty =
    "I am not sure if I can raise it, but I can raise it now."
  const uncertainHistory = [
    { role: 'user', message_content: 'My shoulder hurts.' },
    { role: 'assistant', message_content: 'Can you raise your arm?' },
    { role: 'user', message_content: explicitAfterUncertainty },
  ]
  const uncertainSummary = formatOllamaClinicalInterviewContext(
    buildClinicalInterviewState(uncertainHistory),
    explicitAfterUncertainty,
  )

  assert.match(uncertainSummary, /range_of_motion: able to raise/i)
})

test('uses the latest explicit time-course correction', () => {
  const answer =
    'It began two weeks ago. Actually, it began three weeks ago.'
  const state = buildClinicalInterviewState([
    { role: 'user', message_content: 'My shoulder hurts.' },
    { role: 'assistant', message_content: 'When did the pain start?' },
    { role: 'user', message_content: answer },
  ])
  const summary = formatOllamaClinicalInterviewContext(state, answer)

  assert.match(summary, /time_course: three weeks/i)
  assert.doesNotMatch(summary, /time_course: two weeks/i)
})

test('keeps an uncertain latest correction unknown', () => {
  const answer = '6 out of 10. Actually, I am not sure.'
  const state = buildClinicalInterviewState([
    { role: 'user', message_content: 'My shoulder hurts.' },
    { role: 'assistant', message_content: 'How severe is the pain?' },
    { role: 'user', message_content: answer },
  ])
  const summary = formatOllamaClinicalInterviewContext(state, answer)

  assert.match(summary, /severity: unknown/i)
  assert.doesNotMatch(summary, /severity: 6\/10/i)
})

test('keeps clear values for one topic when another topic is uncertain', () => {
  const answer = '6 out of 10, but I am not sure if I can raise it.'
  const state = buildClinicalInterviewState([
    { role: 'user', message_content: 'My shoulder hurts.' },
    { role: 'assistant', message_content: 'How severe is the pain?' },
    { role: 'user', message_content: answer },
  ])
  const summary = formatOllamaClinicalInterviewContext(state, answer)

  assert.match(summary, /severity: 6\/10/i)
  assert.match(summary, /range_of_motion: unknown/i)
})

test('keeps short answers tied to their preceding question and ambiguous answers unknown', () => {
  const question = 'Which side is affected?'
  const history = [
    { role: 'user', message_content: 'My knee has been hurting.' },
    { role: 'assistant', message_content: question },
    { role: 'user', message_content: 'yes' },
  ]
  const state = buildClinicalInterviewState(history)
  const summary = formatOllamaClinicalInterviewContext(state, 'yes')

  assert.match(summary, /Q: Which side is affected\? A: current patient message above/)
  assert.match(summary, /side: unknown/)
  assert.match(summary, /response in current patient message/)
  assert.doesNotMatch(summary, /Latest confirmed values: side: yes/i)
})

test('does not repeat an answered question in the Ollama interview summary', () => {
  const question = 'Which side is affected?'
  const history = [
    { role: 'user', message_content: 'My shoulder hurts.' },
    { role: 'assistant', message_content: question },
    { role: 'user', message_content: 'Left.' },
  ]
  const summary = formatOllamaClinicalInterviewContext(
    buildClinicalInterviewState(history),
    'Left.',
  )

  assert.match(summary, /Answers to date: Q: Which side is affected\? A:/)
  assert.match(summary, /Latest confirmed values: side: left/)
  assert.doesNotMatch(summary, /Questions already asked:.*Which side is affected/)
})

test('omits questions already preserved verbatim in Ollama conversation history', () => {
  const question = 'Did the pain start after a specific activity?'
  const state = buildClinicalInterviewState([
    { role: 'user', message_content: 'My knee hurts.' },
  ])
  state.questionsAsked = [question]

  const summary = formatOllamaClinicalInterviewContext(
    state,
    'It still hurts.',
    [{ role: 'assistant', message_content: question }],
  )

  assert.match(summary, /Original complaint: My knee hurts/)
  assert.doesNotMatch(summary, /Questions already asked:/)
})

test('keeps resolved symptoms separate from current symptoms in Ollama context', () => {
  const history = [
    { role: 'user', message_content: 'My knee has been painful and swollen.' },
    { role: 'assistant', message_content: 'Has the swelling changed?' },
    {
      role: 'user',
      message_content: 'The pain has stopped, but swelling remains.',
    },
  ]
  const state = buildClinicalInterviewState(history)
  const summary = formatOllamaClinicalInterviewContext(
    state,
    'The pain has stopped, but swelling remains.',
  )

  assert.match(summary, /Current symptoms: swelling remains\./i)
  assert.match(summary, /Resolved symptoms: current patient message above/i)
  assert.doesNotMatch(summary, /Current symptoms:.*pain has stopped/i)
})

test('preserves explicit negatives and correction state without repeating the raw correction', () => {
  const correction = 'Actually, left, not right.'
  const history = [
    { role: 'user', message_content: 'My wrist hurts.' },
    { role: 'assistant', message_content: 'Which side is affected?' },
    { role: 'user', message_content: 'Right.' },
    { role: 'assistant', message_content: 'Have you noticed swelling?' },
    { role: 'user', message_content: 'No.' },
    { role: 'assistant', message_content: 'Which side did you say?' },
    { role: 'user', message_content: correction },
  ]
  const state = buildClinicalInterviewState(history)
  const summary = formatOllamaClinicalInterviewContext(state, correction)

  assert.match(summary, /Confirmed negative symptoms: swelling/i)
  assert.match(summary, /side: left \(corrected from right\)/i)
  assert.match(summary, /Q: Which side did you say\? A: current patient message above/)
  assert.equal(summary.split(correction).length - 1, 0)
})

test('Ollama prompt construction deduplicates raw correction text while preserving the original answer', () => {
  const answer =
    '6 out of 10 and difficult to raise. Actually, I meant the left shoulder.'
  const history = [
    {
      role: 'user',
      message_content:
        'My right shoulder has hurt for two weeks after reaching overhead.',
    },
    { role: 'assistant', message_content: 'Which side is affected?' },
    { role: 'user', message_content: 'Right.' },
    { role: 'assistant', message_content: 'How severe is the pain?' },
    { role: 'user', message_content: answer },
  ]
  const state = buildClinicalInterviewState(history)
  const legacySummary = formatClinicalInterviewContext(state)
  const ollamaSummary = formatOllamaClinicalInterviewContext(state, answer)
  const providerHistory = history.slice(-20, -1)
  const buildPromptMessages = (summary) => [
    { role: 'system', content: OLLAMA_SYSTEM_INSTRUCTION },
    ...buildConversationMessages(`${answer}\n\n${summary}`, providerHistory),
  ]
  const legacyMessages = buildPromptMessages(legacySummary)
  const ollamaMessages = buildPromptMessages(ollamaSummary)
  const countRawAnswer = (messages) =>
    messages.reduce(
      (count, { content }) => count + content.split(answer).length - 1,
      0,
    )
  const contentCharacters = (messages) =>
    messages.reduce((total, { content }) => total + content.length, 0)

  assert.equal(legacySummary.split(answer).length - 1, 6)
  assert.equal(countRawAnswer(legacyMessages), 7)
  assert.equal(countRawAnswer(ollamaMessages), 1)
  assert.ok(ollamaSummary.length < legacySummary.length)
  assert.ok(contentCharacters(ollamaMessages) < contentCharacters(legacyMessages))
})

test('an uncertain reply does not erase a confirmed denial, and a later denial resolves unknown', () => {
  const previouslyDenied = buildClinicalInterviewState([
    { role: 'user', message_content: 'My ankle is swollen.' },
    { role: 'assistant', message_content: 'Have you noticed numbness?' },
    { role: 'user', message_content: 'No.' },
    { role: 'assistant', message_content: 'Have you noticed numbness?' },
    { role: 'user', message_content: "I don't know." },
  ])
  assert.deepEqual(previouslyDenied.confirmedNegativeSymptoms, ['numbness'])
  assert.deepEqual(previouslyDenied.unknownInformation, [])
  assert.deepEqual(previouslyDenied.reportedSymptoms, ['My ankle is swollen.'])

  const laterDenied = buildClinicalInterviewState([
    { role: 'user', message_content: 'My ankle is swollen.' },
    { role: 'assistant', message_content: 'Have you noticed numbness?' },
    { role: 'user', message_content: "I don't know." },
    { role: 'assistant', message_content: 'Have you noticed numbness?' },
    { role: 'user', message_content: 'No.' },
  ])
  assert.deepEqual(laterDenied.confirmedNegativeSymptoms, ['numbness'])
  assert.deepEqual(laterDenied.unknownInformation, [])

  const mixedReport = buildClinicalInterviewState([
    {
      role: 'user',
      message_content: 'My knee hurts, but I have no swelling.',
    },
  ])
  assert.deepEqual(mixedReport.reportedSymptoms, ['My knee hurts,'])
  assert.deepEqual(mixedReport.confirmedNegativeSymptoms, ['swelling'])
})

test('resolved symptoms are not kept as current reports', () => {
  const state = buildClinicalInterviewState([
    { role: 'user', message_content: 'My knee has been painful and swollen.' },
    { role: 'assistant', message_content: 'Has the swelling changed?' },
    { role: 'user', message_content: 'The pain has stopped, but swelling remains.' },
  ])

  assert.deepEqual(state.reportedSymptoms, ['swelling remains.'])
  assert.deepEqual(state.resolvedSymptoms, [
    'The pain has stopped, but swelling remains.',
  ])
  assert.match(formatClinicalInterviewContext(state), /resolved/i)
  assert.match(formatClinicalInterviewContext(state), /Current patient-reported symptoms: swelling remains/i)

  const resolvedOnly = buildClinicalInterviewState([
    { role: 'user', message_content: 'My knee has been painful.' },
    { role: 'user', message_content: 'The pain has now stopped.' },
  ])
  assert.deepEqual(resolvedOnly.reportedSymptoms, [])
  assert.match(
    createCautiousClinicalAssessment('', resolvedOnly),
    /no current symptoms reported; previously/i,
  )
})

test('keeps only the highest-priority unanswered question from a multi-question reply', () => {
  const state = buildClinicalInterviewState([
    { role: 'user', message_content: 'My knee hurts.' },
    { role: 'assistant', message_content: 'Can you walk normally?' },
    { role: 'user', message_content: 'Yes, I can walk normally.' },
  ])
  const result = enforceClinicalFollowUpPolicy(
    'Can you put weight on your leg? Does the knee physically get stuck? When did this start?',
    state,
  )

  assert.equal((result.reply.match(/\?/g) ?? []).length, 1)
  assert.match(result.reply, /physically get stuck/i)
  assert.doesNotMatch(result.reply, /put weight|when did/i)
})

test('splits separate interrogatives joined in a single sentence', () => {
  const state = buildClinicalInterviewState([
    { role: 'user', message_content: 'My knee hurts.' },
    { role: 'assistant', message_content: 'Can you walk normally?' },
    { role: 'user', message_content: 'Yes, I can walk normally.' },
  ])
  const result = enforceClinicalFollowUpPolicy(
    'Can you put weight on your leg, and does walking make the pain worse?',
    state,
  )

  assert.equal((result.reply.match(/\?/g) ?? []).length, 1)
  assert.match(result.reply, /walking make the pain worse/i)
  assert.doesNotMatch(result.reply, /put weight/i)
})

test('uses a safe state-based question when the generated question was already answered', () => {
  const state = buildClinicalInterviewState([
    { role: 'user', message_content: 'My knee hurts.' },
    { role: 'assistant', message_content: 'Can you walk normally?' },
    { role: 'user', message_content: 'Yes, I can walk normally.' },
  ])
  const result = enforceClinicalFollowUpPolicy(
    'Can you put weight on your leg?',
    state,
  )

  assert.equal((result.reply.match(/\?/g) ?? []).length, 1)
  assert.match(result.reply, /when did this start/i)
  assert.doesNotMatch(result.reply, /put weight/i)
})

test('does not re-ask a detail already stated in the original complaint', () => {
  const state = buildClinicalInterviewState([
    {
      role: 'user',
      message_content: 'My knee hurts and I can still walk.',
    },
  ])
  const result = enforceClinicalFollowUpPolicy(
    'Can you walk normally?',
    state,
  )

  assert.equal((result.reply.match(/\?/g) ?? []).length, 1)
  assert.match(result.reply, /when did this start/i)
  assert.doesNotMatch(result.reply, /walk normally/i)
})

test('does not re-ask an uncertain detail after recording that answer', () => {
  const state = buildClinicalInterviewState([
    { role: 'user', message_content: 'My ankle is swollen.' },
    { role: 'assistant', message_content: 'Have you noticed numbness?' },
    { role: 'user', message_content: 'I am not sure.' },
  ])
  const result = enforceClinicalFollowUpPolicy(
    'Do you have numbness or tingling?',
    state,
  )

  assert.equal((result.reply.match(/\?/g) ?? []).length, 1)
  assert.match(result.reply, /when did this start/i)
  assert.doesNotMatch(result.reply, /numbness/i)
})

test('retains a distinct unanswered question about the same body part', () => {
  const state = buildClinicalInterviewState([
    { role: 'user', message_content: 'My knee hurts.' },
    { role: 'assistant', message_content: 'Can you walk normally?' },
    { role: 'user', message_content: 'Yes, I can walk normally.' },
  ])
  const result = enforceClinicalFollowUpPolicy(
    'Can you put weight on your leg? Does walking make the pain worse?',
    state,
  )

  assert.equal((result.reply.match(/\?/g) ?? []).length, 1)
  assert.match(result.reply, /walking make the pain worse/i)
  assert.doesNotMatch(result.reply, /put weight/i)
})

test('uses the corrected side as answered and does not ask about the old side', () => {
  const state = buildClinicalInterviewState([
    { role: 'user', message_content: 'My wrist hurts.' },
    { role: 'assistant', message_content: 'Which side is affected?' },
    { role: 'user', message_content: 'Right.' },
    { role: 'assistant', message_content: 'Which side did you say?' },
    { role: 'user', message_content: 'Actually, left, not right.' },
  ])
  const result = enforceClinicalFollowUpPolicy(
    'Is the right wrist still the painful side?',
    state,
  )

  assert.equal(state.answersByTopic.side, 'left')
  assert.equal((result.reply.match(/\?/g) ?? []).length, 1)
  assert.match(result.reply, /when did this start/i)
  assert.doesNotMatch(result.reply, /right wrist/i)
})

test('does not add a follow-up when an assessment is due', () => {
  const state = buildClinicalInterviewState([
    { role: 'user', message_content: 'My shoulder hurts after reaching overhead.' },
    { role: 'assistant', message_content: 'When did it start?' },
    { role: 'user', message_content: 'Two weeks ago.' },
    { role: 'assistant', message_content: 'Which side is affected?' },
    { role: 'user', message_content: 'Right.' },
    { role: 'assistant', message_content: 'How severe is the pain from 0 to 10?' },
    { role: 'user', message_content: '6.' },
    { role: 'assistant', message_content: 'Can you raise your arm normally?' },
    { role: 'user', message_content: 'It is difficult to raise overhead.' },
  ])
  const result = enforceClinicalFollowUpPolicy(
    'Preliminary assessment: this may be an overuse-related shoulder problem. Seek emergency care now if severe symptoms develop. Can you reach behind your back?',
    state,
    { assessmentDue: true },
  )

  assert.match(result.reply, /Preliminary assessment/i)
  assert.match(result.reply, /Seek emergency care now/i)
  assert.doesNotMatch(result.reply, /reach behind/i)
  assert.doesNotMatch(result.reply, /\?/)
})

test('leaves urgent responses unchanged', () => {
  const state = buildClinicalInterviewState([
    { role: 'user', message_content: 'My back hurts.' },
  ])
  const urgentReply =
    'Seek emergency care now for new weakness. Do not wait to continue chatting. Can you describe the pain?'
  const result = enforceClinicalFollowUpPolicy(urgentReply, state, {
    urgent: true,
  })

  assert.equal(result.reply, urgentReply)
})

test('urgent warning replies bypass the routine follow-up filter', async (t) => {
  for (const providerName of ['gemini', 'openai', 'groq', 'ollama', 'openrouter']) {
    await t.test(providerName, async () => {
      let generated = false
      const currentMessage = 'It is still happening.'
      const history = [
        { role: 'user', message_content: 'My arm suddenly felt weak.' },
        { role: 'assistant', message_content: 'When did it start?' },
        { role: 'user', message_content: 'This morning.' },
      ]
      const provider = {
        name: providerName,
        supportsRag: false,
        getModelName: () => 'test-model',
        async generateResponse() {
          generated = true
          return 'Unexpected response.'
        },
      }
      const handler = createInterviewHandler(provider, history)
      const response = createResponse()

      await handler(
        {
          body: {
            message: currentMessage,
            guestSessionId,
            conversationId,
          },
        },
        response,
      )

      assert.equal(generated, false)
      assert.match(response.body.reply, /urgent same-day medical care/i)
      assert.match(response.body.reply, /New or worsening limb weakness/i)
      assert.match(response.body.reply, /Do not wait for another chatbot question/i)
      assert.doesNotMatch(response.body.reply, /\?/)
    })
  }
})

test('uncertain answers remain unknown and do not become negative symptoms', () => {
  const state = buildClinicalInterviewState([
    { role: 'user', message_content: 'My ankle is swollen.' },
    { role: 'assistant', message_content: 'Have you noticed numbness?' },
    { role: 'user', message_content: 'I am not sure.' },
  ])

  assert.deepEqual(state.confirmedNegativeSymptoms, [])
  assert.deepEqual(state.unknownInformation[0].topics, ['numbness'])
  assert.equal(state.answersByTopic.numbness, undefined)
})

test('builds a complaint-aware retrieval query and stops sufficient interviews by state', () => {
  const state = buildClinicalInterviewState([
    { role: 'user', message_content: 'My shoulder hurt for two weeks after reaching overhead.' },
    { role: 'assistant', message_content: 'Which side is affected?' },
    { role: 'user', message_content: 'Right.' },
    { role: 'assistant', message_content: 'How severe is the pain from 0 to 10?' },
    { role: 'user', message_content: '6.' },
    { role: 'assistant', message_content: 'Can you raise your arm normally?' },
    { role: 'user', message_content: 'It is difficult to raise, especially reaching overhead.' },
  ])

  const retrievalQuery = buildClinicalRetrievalQuery(
    'Why does it hurt when I reach overhead?',
    state,
  )
  assert.match(retrievalQuery, /shoulder/i)
  assert.match(retrievalQuery, /right/i)
  assert.match(retrievalQuery, /reach overhead/i)
  assert.equal(shouldForceClinicalAssessment('What should I do now?', state), true)
})

test('a new complaint starts a fresh interview state', () => {
  const state = buildClinicalInterviewState([
    { role: 'user', message_content: 'My knee has been aching.' },
    { role: 'assistant', message_content: 'Can you walk normally?' },
    { role: 'user', message_content: 'Yes, I can walk normally.' },
    { role: 'assistant', message_content: 'Does it swell?' },
    { role: 'user', message_content: 'Now I have pain in my wrist.' },
  ])

  assert.equal(state.originalComplaint, 'Now I have pain in my wrist.')
  assert.deepEqual(state.bodyParts, ['wrist'])
  assert.deepEqual(state.answeredTopics, [])
  assert.equal(state.questionCount, 0)

  const retrievalQuery = buildClinicalRetrievalQuery(
    'What could cause this wrist pain?',
    state,
  )
  assert.match(retrievalQuery, /wrist/i)
  assert.doesNotMatch(retrievalQuery, /knee|walking|swelling/i)
})

test('a new same-body-part episode does not inherit the previous episode facts', () => {
  const history = [
    { role: 'user', message_content: 'My knee has hurt for two weeks and is swollen.' },
    { role: 'assistant', message_content: 'How severe is the pain from 0 to 10?' },
    { role: 'user', message_content: '6.' },
    { role: 'assistant', message_content: 'Can you walk normally?' },
    {
      role: 'user',
      message_content: 'I have a new episode of knee pain after a fall yesterday.',
    },
  ]

  const state = buildClinicalInterviewState(history)

  assert.equal(
    state.originalComplaint,
    'I have a new episode of knee pain after a fall yesterday.',
  )
  assert.deepEqual(state.answeredTopics, ['time_course', 'injury'])
  assert.deepEqual(state.reportedSymptoms, [
    'I have a new episode of knee pain after a fall yesterday.',
  ])

  const recurrence = buildClinicalInterviewState([
    { role: 'user', message_content: 'My knee pain began two weeks ago.' },
    { role: 'user', message_content: 'The knee pain is gone now.' },
    { role: 'user', message_content: 'My knee pain came back yesterday.' },
  ])
  assert.equal(
    recurrence.originalComplaint,
    'My knee pain came back yesterday.',
  )
  assert.deepEqual(recurrence.resolvedSymptoms, [])
})

test('an ambiguous same-body-part recurrence asks one episode clarification', () => {
  const history = [
    { role: 'user', message_content: 'My knee pain began two weeks ago.' },
    { role: 'assistant', message_content: 'How severe is the pain?' },
    { role: 'user', message_content: 'It is a 4 out of 10.' },
    { role: 'user', message_content: 'My knee pain came back.' },
  ]

  for (const message of [
    'My knee pain came back.',
    'My knee pain started yesterday.',
  ]) {
    const clarification = getEpisodeTransitionClarification(message, history)
    assert.equal(
      clarification,
      'Is this a new episode involving your knee, or the same problem continuing from before?',
    )
    assert.equal((clarification.match(/\?/g) ?? []).length, 1)
  }

  const sideClarification = getEpisodeTransitionClarification(
    'My left knee started hurting yesterday.',
    [
      { role: 'user', message_content: 'My right knee hurts.' },
      { role: 'assistant', message_content: 'How severe is it?' },
      { role: 'user', message_content: 'It is a 4 out of 10.' },
    ],
  )
  assert.equal(
    sideClarification,
    'Are you correcting the earlier side to left, or is this a separate problem in the left knee?',
  )

  assert.equal(
    getEpisodeTransitionClarification(
      'Actually, my left knee hurts, not my right.',
      [
        { role: 'user', message_content: 'My right knee hurts.' },
        { role: 'assistant', message_content: 'How severe is it?' },
      ],
    ),
    null,
  )
})

test('resolved warning signs do not contaminate a new body-part complaint', () => {
  const history = [
    { role: 'user', message_content: "I fell and can't bear weight on my ankle." },
    { role: 'assistant', message_content: 'When did this happen?' },
    { role: 'user', message_content: 'It happened yesterday.' },
    { role: 'user', message_content: 'My ankle pain is gone and I can walk again.' },
    { role: 'user', message_content: 'Now I have pain in my wrist.' },
  ]

  const state = buildClinicalInterviewState(history)
  assert.equal(state.originalComplaint, 'Now I have pain in my wrist.')
  assert.deepEqual(state.bodyParts, ['wrist'])
  assert.equal(
    getUrgentClinicalAssessment(
      history.at(-1).message_content,
      history,
    ),
    null,
  )
})

test('tracks common orthopedic body parts without using per-part interview flows', () => {
  const cases = [
    ['My knee hurts.', 'knee'],
    ['My shoulder is stiff.', 'shoulder'],
    ['My back aches.', 'back'],
    ['My neck hurts.', 'neck'],
    ['My wrist is swollen.', 'wrist'],
    ['My hand is tingling.', 'hand'],
    ['My hip hurts.', 'hip'],
    ['My ankle is swollen.', 'ankle'],
    ['My foot hurts.', 'foot'],
    ['My elbow is stiff.', 'elbow'],
  ]

  for (const [complaint, bodyPart] of cases) {
    const state = buildClinicalInterviewState([
      { role: 'user', message_content: complaint },
      { role: 'assistant', message_content: 'When did it start?' },
      { role: 'user', message_content: 'Yesterday.' },
    ])
    assert.deepEqual(state.bodyParts, [bodyPart], complaint)
    assert.equal(state.answersByTopic.time_course, 'yesterday', complaint)
  }
})

test('allows an assessment before the safeguard limit and stops at the limit', () => {
  const belowLimit = buildClinicalInterviewState(
    createConversation(5, 'The pain is worse when I reach overhead.'),
  )
  const atLimit = buildClinicalInterviewState(
    createConversation(7, 'The pain is worse when I reach overhead.'),
  )

  assert.equal(
    getForcedClinicalAssessment(
      'The pain is worse when I reach overhead.',
      belowLimit,
    ),
    null,
  )
  assert.match(
    getForcedClinicalAssessment(
      'The pain is worse when I reach overhead.',
      atLimit,
    ),
    /Preliminary assessment/i,
  )
})

test('a complete first report is assessed without starting a routine interview', () => {
  const state = buildClinicalInterviewState([
    {
      role: 'user',
      message_content:
        'My knee pain started two weeks ago after I twisted it. It is severe, swollen, and difficult to bend.',
    },
  ])

  assert.equal(state.active, false)
  assert.equal(hasEnoughClinicalInformation(state), true)
  assert.equal(
    shouldForceClinicalAssessment('What should I do?', state),
    true,
  )
})

test('cautious assessment explains a supported possibility using reported details', () => {
  const state = buildClinicalInterviewState([
    {
      role: 'user',
      message_content:
        'My shoulder pain began two weeks ago after reaching overhead.',
    },
    { role: 'assistant', message_content: 'How severe is the pain?' },
    {
      role: 'user',
      message_content: 'It is 6 out of 10 and difficult to raise my arm.',
    },
  ])

  const reply = createCautiousClinicalAssessment('', state)

  assert.match(reply, /Preliminary assessment/i)
  assert.match(reply, /muscle or tendon irritation/i)
  assert.match(reply, /reported symptoms linked with movement or activity/i)
  assert.match(reply, /reaching overhead/i)
  assert.doesNotMatch(reply, /\?/)
})

test('cautious assessment does not force a cause when information is insufficient', () => {
  const state = buildClinicalInterviewState([
    { role: 'user', message_content: 'My knee hurts.' },
  ])
  const reply = createCautiousClinicalAssessment('', state)

  assert.match(reply, /not support identifying a most likely cause/i)
  assert.doesNotMatch(reply, /osteoarthritis|sprain|tendon tear/i)
})

test('cautious assessment preserves unknowns and uses the latest correction', () => {
  const state = buildClinicalInterviewState([
    {
      role: 'user',
      message_content:
        'My right shoulder has hurt for two weeks after reaching overhead.',
    },
    { role: 'assistant', message_content: 'Which side is affected?' },
    { role: 'user', message_content: 'Right.' },
    { role: 'assistant', message_content: 'How severe is the pain?' },
    {
      role: 'user',
      message_content:
        'It is 6 out of 10 and difficult to raise. Actually, I meant the left shoulder.',
    },
    { role: 'assistant', message_content: 'Any numbness or tingling?' },
    { role: 'user', message_content: "I'm not sure." },
    { role: 'assistant', message_content: 'Can you move your shoulder?' },
  ])
  const reply = createCautiousClinicalAssessment('', state)
  const context = formatClinicalInterviewContext(state)

  assert.equal(state.answersByTopic.side, 'left')
  assert.match(reply, /latest confirmed side is left/i)
  assert.doesNotMatch(reply, /right shoulder/i)
  assert.match(reply, /Important unknowns:.*numbness or tingling/i)
  assert.doesNotMatch(reply, /no numbness/i)
  assert.match(context, /latest values override earlier answers/i)
})

test('explicit feedback stops routine questions even below the safeguard limit', () => {
  const state = buildClinicalInterviewState(
    createConversation(2, 'You are asking too many questions.'),
  )

  const reply = getForcedClinicalAssessment(
    'You are asking too many questions.',
    state,
  )

  assert.match(reply, /stop the routine questions/i)
  assert.match(reply, /urgent medical care/i)
})

test('a direct assessment request stops routine questioning', () => {
  const state = buildClinicalInterviewState(
    createConversation(2, 'Please give me your assessment.'),
  )

  assert.match(
    getForcedClinicalAssessment(
      'Please give me your assessment.',
      state,
    ),
    /Preliminary assessment/i,
  )
})

test('a newly reported joint-locking symptom gets its focused clarification first', () => {
  const state = buildClinicalInterviewState(
    createConversation(7, 'My shoulder sometimes gets stuck.'),
  )

  assert.equal(
    getForcedClinicalAssessment(
      'My shoulder sometimes gets stuck.',
      state,
    ),
    null,
  )

  state.answeredTopics.push('joint_locking')
  assert.match(
    getForcedClinicalAssessment('It does get stuck.', state),
    /Preliminary assessment/i,
  )
})

test('the capped assessment includes urgent-care guidance', () => {
  const message = 'I cannot bear weight after a fall.'
  const state = buildClinicalInterviewState(createConversation(7, message))

  assert.match(
    getForcedClinicalAssessment(message, state),
    /inability to bear weight after an injury/i,
  )
})

test('urgent warning signs override routine assessment and question limits', () => {
  assert.match(
    getUrgentClinicalAssessment(
      'I suddenly lost strength in my arm.',
    ),
    /seek urgent medical care now/i,
  )
  assert.equal(
    getUrgentClinicalAssessment('I have no new weakness or numbness.'),
    null,
  )
  assert.equal(
    getUrgentClinicalAssessment(
      'The joint is hot and swollen, but I have no fever.',
    ),
    null,
  )
  assert.match(
    getUrgentClinicalAssessment(
      'My knee is hot and swollen with a fever.',
    ),
    /seek urgent medical care now/i,
  )
})

test('detects an acutely hot, swollen, very painful joint with fever in either word order', () => {
  for (const message of [
    'My knee suddenly became hot and swollen, it is very painful, and I have a fever.',
    'I have a fever; the joint in my knee is extremely painful, swollen, and warm.',
    'My knee is hot and swollen, and I am having chills.',
  ]) {
    const reply = getUrgentClinicalAssessment(message)
    assert.match(reply, /hot, swollen joint/i)
    assert.match(reply, /emergency department/i)
    assert.match(reply, /not a confirmed diagnosis/i)
  }
})

test('escalates severe injury signs and inability to bear weight after injury', () => {
  const immediate = getUrgentClinicalAssessment(
    "I fell and my lower leg is bent at an odd angle; I can't use it.",
  )
  const sameDay = getUrgentClinicalAssessment(
    "Since twisting my ankle, I can't put weight on it.",
  )

  assert.match(immediate, /seek urgent medical care now/i)
  assert.match(immediate, /deformity/i)
  assert.match(sameDay, /urgent same-day medical care/i)
  assert.match(sameDay, /bear weight or walk after an injury/i)
})

test('recognizes new neurological symptoms and cold or discoloured limbs', () => {
  const neurological = getUrgentClinicalAssessment(
    'Since this morning, new numbness and weakness have started in my left arm.',
  )
  const suddenLoss = getUrgentClinicalAssessment(
    'I suddenly lost feeling in my hand.',
  )
  const circulation = getUrgentClinicalAssessment(
    'My toes look blue and the foot feels unusually cold.',
  )

  assert.match(neurological, /urgent same-day medical care/i)
  assert.match(neurological, /weakness or altered sensation/i)
  assert.match(suddenLoss, /seek urgent medical care now/i)
  assert.match(circulation, /circulation or nerve problem/i)
  assert.match(circulation, /emergency department/i)
})

test('a hot joint and swelling in different body parts do not get combined', () => {
  assert.equal(
    getUrgentClinicalAssessment(
      'My knee is warm, while my ankle is swollen.',
    ),
    null,
  )
})

test('recognizes back pain with bowel, bladder, saddle, or progressive leg warning signs', () => {
  for (const message of [
    "My lower back hurts and I can't control my bladder.",
    'My back pain is severe and I have numbness between my legs.',
    'My spine aches and the weakness in both legs is progressively getting worse.',
  ]) {
    const reply = getUrgentClinicalAssessment(message)
    assert.match(reply, /serious nerve compression/i)
    assert.match(reply, /seek urgent medical care now/i)
  }
})

test('ignores hypothetical, quoted, and explicitly denied warning signs', () => {
  for (const message of [
    'Hypothetically, if my knee were hot and swollen with a fever, would it be urgent?',
    'My report says "possible fracture", but I have no injury symptoms.',
    "Someone wrote 'my hand is blue' in an example, not me.",
    'My knee is not hot or swollen, I have no fever, and I can walk normally.',
  ]) {
    assert.equal(getUrgentClinicalAssessment(message), null, message)
  }
})

test('a later explicit correction clears a previously reported warning sign', () => {
  const history = [
    { role: 'user', message_content: 'My hand is blue and numb after an injury.' },
    {
      role: 'user',
      message_content:
        'Correction: it is not blue or numb; that earlier message was about someone else. My hand looks normal.',
    },
  ]

  assert.equal(
    getUrgentClinicalAssessment(history[1].message_content, history),
    null,
  )

  const resolvedHistory = [
    { role: 'user', message_content: 'My hand is blue and numb after injury.' },
    { role: 'user', message_content: 'It is back to normal now.' },
  ]
  assert.equal(
    getUrgentClinicalAssessment(
      resolvedHistory[1].message_content,
      resolvedHistory,
    ),
    null,
  )

  const mobilityCorrection = [
    { role: 'user', message_content: 'I twisted my knee and cannot bear weight.' },
    { role: 'user', message_content: 'Correction: I can put weight on it now.' },
  ]
  assert.equal(
    getUrgentClinicalAssessment(
      mobilityCorrection[1].message_content,
      mobilityCorrection,
    ),
    null,
  )
})

test('warning signs from earlier turns remain active unless corrected', () => {
  const history = [
    {
      role: 'user',
      message_content: "I fell yesterday and can't bear weight on my right ankle.",
    },
    { role: 'assistant', message_content: 'When did the pain start?' },
    { role: 'user', message_content: 'I am still in pain.' },
  ]
  const reply = getUrgentClinicalAssessment(
    'I am still in pain.',
    history,
  )

  assert.match(reply, /urgent same-day medical care/i)
  assert.match(reply, /after an injury/i)
})

test('retains active warning signs when ordinary symptoms exceed the summary limit', () => {
  const warning = 'My hand has turned blue and feels cold.'
  const history = [
    { role: 'user', message_content: 'My knee has been aching for several days.' },
    { role: 'assistant', message_content: 'When did the knee pain start?' },
    { role: 'user', message_content: 'Three days ago.' },
    { role: 'user', message_content: warning },
  ]
  for (let index = 1; index <= 13; index += 1) {
    history.push(
      { role: 'assistant', message_content: 'How is the knee now?' },
      {
        role: 'user',
        message_content: `My knee aches after activity ${index}.`,
      },
    )
  }

  const currentMessage = history.at(-1).message_content
  const summary = formatOllamaClinicalInterviewContext(
    buildClinicalInterviewState(history),
    currentMessage,
  )

  assert.match(summary, /Active warning signs:.*cold limb \(hand\)/i)
  assert.match(summary, /Active warning signs:.*discolored limb \(hand\)/i)
  assert.doesNotMatch(summary, /Current symptoms:.*turned blue/i)
  assert.doesNotMatch(summary, /Current symptoms:.*activity 1\./i)
  assert.match(
    getUrgentClinicalAssessment(currentMessage, history),
    /circulation or nerve problem/i,
  )

  const resolvedHistory = [
    { role: 'user', message_content: warning },
    { role: 'user', message_content: 'My hand is back to normal now.' },
  ]
  const resolvedSummary = formatOllamaClinicalInterviewContext(
    buildClinicalInterviewState(resolvedHistory),
    resolvedHistory.at(-1).message_content,
  )
  assert.doesNotMatch(resolvedSummary, /Active warning signs:/i)
})

test('does not present uncertain or hypothetical limb warnings as confirmed in Ollama summaries', () => {
  const historyFor = (statement) => [
    { role: 'user', message_content: 'My shoulder has been aching.' },
    { role: 'assistant', message_content: 'What have you noticed?' },
    { role: 'user', message_content: statement },
  ]
  const warningLine = (history) =>
    formatOllamaClinicalInterviewContext(
      buildClinicalInterviewState(history),
      history.at(-1).message_content,
    )

  for (const statement of [
    'Maybe my hand is blue and feels cold.',
    'I think my fingers might be turning blue.',
    'If my hand were blue and cold, would that be urgent?',
  ]) {
    assert.doesNotMatch(
      warningLine(historyFor(statement)),
      /Active warning signs:/i,
      statement,
    )
  }

  const clearReport = 'My hand is blue and feels cold.'
  const clearHistory = historyFor(clearReport)
  assert.match(warningLine(clearHistory), /Active warning signs:.*cold limb \(hand\)/i)
  assert.match(warningLine(clearHistory), /Active warning signs:.*discolored limb \(hand\)/i)

  const unrelatedNegativeHistory = [
    ...clearHistory,
    { role: 'assistant', message_content: 'Do you have a fever?' },
    { role: 'user', message_content: 'I do not have a fever.' },
  ]
  assert.match(
    warningLine(unrelatedNegativeHistory),
    /Active warning signs:.*cold limb \(hand\)/i,
  )
  assert.match(
    warningLine(unrelatedNegativeHistory),
    /Active warning signs:.*discolored limb \(hand\)/i,
  )

  const resolvedHistory = [
    ...clearHistory,
    { role: 'user', message_content: 'My hand is back to normal now.' },
  ]
  assert.doesNotMatch(warningLine(resolvedHistory), /Active warning signs:/i)
})

test('interprets a direct answer to a safety question in conversation context', () => {
  const history = [
    { role: 'user', message_content: 'I twisted my ankle yesterday.' },
    { role: 'assistant', message_content: 'Can you bear weight on it?' },
    { role: 'user', message_content: 'No.' },
  ]
  const reply = getUrgentClinicalAssessment('No.', history)

  assert.match(reply, /urgent same-day medical care/i)
  assert.match(reply, /bear weight or walk after an injury/i)
})

test('routine musculoskeletal symptoms do not trigger urgent-care guidance', () => {
  assert.equal(
    getUrgentClinicalAssessment(
      'My knee is mildly sore after a run, there is no swelling or fever, and I can walk.',
    ),
    null,
  )
  assert.equal(
    getUrgentClinicalAssessment(
      'My knee is warm, while my ankle is swollen.',
    ),
    null,
  )
})

test('the application-level stop safeguard applies to every supported provider', async (t) => {
  for (const providerName of ['gemini', 'openai', 'groq', 'ollama', 'openrouter']) {
    await t.test(providerName, async () => {
      const currentMessage = 'The pain is worse when I reach overhead.'
      const history = createConversation(7, currentMessage)
      let generated = false
      let savedReply
      const provider = {
        name: providerName,
        supportsRag: false,
        getModelName: () => 'test-model',
        async generateResponse() {
          generated = true
          return 'Which movement makes it hurt?'
        },
      }
      const handler = createInterviewHandler(provider, history, ({ message }) => {
        savedReply = message
      })
      const response = createResponse()

      await handler(
        {
          body: {
            message: currentMessage,
            guestSessionId,
            conversationId,
          },
        },
        response,
      )

      assert.equal(response.statusCode, 200)
      assert.equal(generated, false)
      assert.match(response.body.reply, /Preliminary assessment/i)
      assert.match(response.body.reply, /urgent medical care/i)
      assert.equal(savedReply, response.body.reply)
    })
  }
})

test('answered clinical topics are checked before accepting new questions from every provider', async (t) => {
  for (const providerName of ['gemini', 'openai', 'groq', 'ollama', 'openrouter']) {
    await t.test(providerName, async () => {
      const history = [
        { role: 'user', message_content: 'My knee hurts.' },
        { role: 'assistant', message_content: 'Can you walk normally?' },
        { role: 'user', message_content: 'Yes, I can walk normally.' },
      ]
      let generatedMessage
      let generatedHistory
      const provider = {
        name: providerName,
        supportsRag: false,
        getModelName: () => 'test-model',
        async generateResponse(message, conversationHistory) {
          generatedMessage = message
          generatedHistory = conversationHistory
          return 'Can you put weight on your leg?'
        },
      }
      const handler = createInterviewHandler(provider, history)
      const response = createResponse()

      await handler(
        {
          body: {
            message: 'Okay.',
            guestSessionId,
            conversationId,
          },
        },
        response,
      )

      if (providerName === 'ollama') {
        assert.doesNotMatch(generatedMessage, /Questions already asked:/i)
        assert.ok(
          generatedHistory.some(
            ({ role, message_content }) =>
              role === 'assistant' &&
              message_content === 'Can you walk normally?',
          ),
        )
        assert.ok(
          generatedHistory.some(
            ({ role, message_content }) =>
              role === 'user' &&
              message_content === 'Yes, I can walk normally.',
          ),
        )
      } else {
        assert.match(generatedMessage, /Questions already asked:/i)
      }
      assert.match(response.body.reply, /when did this start/i)
      assert.doesNotMatch(response.body.reply, /put weight/i)
    })
  }
})

test('a distinct clinical question survives when an answered topic is suppressed', async (t) => {
  for (const providerName of ['gemini', 'openai', 'groq', 'ollama', 'openrouter']) {
    await t.test(providerName, async () => {
      const history = [
        { role: 'user', message_content: 'My knee hurts.' },
        { role: 'assistant', message_content: 'Can you walk normally?' },
        { role: 'user', message_content: 'Yes, I can walk normally.' },
      ]
      const provider = {
        name: providerName,
        supportsRag: false,
        getModelName: () => 'test-model',
        async generateResponse() {
          return 'Can you put weight on your leg? Does the knee physically get stuck?'
        },
      }
      const handler = createInterviewHandler(provider, history)
      const response = createResponse()

      await handler(
        {
          body: {
            message: 'Okay.',
            guestSessionId,
            conversationId,
          },
        },
        response,
      )

      assert.doesNotMatch(response.body.reply, /put weight/i)
      assert.match(response.body.reply, /physically get stuck/i)
      assert.equal((response.body.reply.match(/\?/g) ?? []).length, 1)
      assert.doesNotMatch(response.body.reply, /Preliminary assessment/i)
    })
  }
})

test('sufficient interview state produces an assessment rather than another follow-up', async (t) => {
  for (const providerName of ['gemini', 'openai', 'groq', 'ollama', 'openrouter']) {
    await t.test(providerName, async () => {
      const currentMessage =
        'It is difficult to raise, especially reaching overhead.'
      const history = [
        {
          role: 'user',
          message_content:
            'My shoulder has hurt for two weeks after reaching overhead.',
        },
        { role: 'assistant', message_content: 'Which side is affected?' },
        { role: 'user', message_content: 'Right.' },
        {
          role: 'assistant',
          message_content: 'How severe is the pain from 0 to 10?',
        },
        { role: 'user', message_content: '6.' },
        {
          role: 'assistant',
          message_content: 'Can you raise your arm normally?',
        },
        { role: 'user', message_content: currentMessage },
      ]
      let generatedMessage
      const provider = {
        name: providerName,
        supportsRag: false,
        getModelName: () => 'test-model',
        async generateResponse(message) {
          generatedMessage = message
          return 'Preliminary assessment: this may be an overuse-related shoulder problem. Can you reach behind your back?'
        },
      }
      const handler = createInterviewHandler(provider, history)
      const response = createResponse()

      await handler(
        {
          body: {
            message: currentMessage,
            guestSessionId,
            conversationId,
          },
        },
        response,
      )

      assert.match(response.body.reply, /Preliminary assessment/i)
      assert.doesNotMatch(response.body.reply, /reach behind|\?/)
      if (providerName === 'ollama') {
        assert.match(generatedMessage, /^\[Assessment due:/m)
        assert.match(
          generatedMessage,
          /preserve uncertainty, confirmed negatives, and unknowns/,
        )
        assert.match(generatedMessage, /urgent guidance/)
      } else {
        assert.match(generatedMessage, /Application assessment guard/i)
        assert.match(generatedMessage, /latest corrections/i)
        assert.match(generatedMessage, /do not force a diagnosis/i)
      }
    })
  }
})

test('streamed repeated questions are filtered before being sent for every provider', async (t) => {
  for (const providerName of ['gemini', 'openai', 'groq', 'ollama', 'openrouter']) {
    await t.test(providerName, async () => {
      const history = [
        { role: 'user', message_content: 'My knee hurts.' },
        { role: 'assistant', message_content: 'Can you walk normally?' },
        { role: 'user', message_content: 'Yes, I can walk normally.' },
      ]
      const provider = {
        name: providerName,
        supportsRag: false,
        getModelName: () => 'test-model',
        async *streamResponse() {
          yield 'Can you put weight '
          yield 'on your leg?'
        },
      }
      const handler = createInterviewHandler(provider, history)
      const response = createStreamingResponse()

      await handler(
        {
          headers: { accept: 'text/event-stream' },
          body: {
            message: 'Okay.',
            guestSessionId,
            conversationId,
          },
        },
        response,
      )

      assert.equal(response.writableEnded, true)
      assert.doesNotMatch(response.bodyText, /put weight/i)
      assert.match(response.bodyText, /when did this start/i)
      const doneEvent = response.bodyText.match(/event: done\ndata: ([^\n]+)/)
      assert.ok(doneEvent)
      const completedReply = JSON.parse(doneEvent[1]).reply
      assert.equal((completedReply.match(/\?/g) ?? []).length, 1)
    })
  }
})
