import assert from 'node:assert/strict'
import test from 'node:test'
import {
  classifyMessageIntent,
  getImmediateReply,
} from '../src/services/chatIntent.js'

test('recognizes exact greetings, casual check-ins, and brief acknowledgements', () => {
  assert.equal(classifyMessageIntent({ message: 'Hi!' }), 'greeting')
  assert.equal(classifyMessageIntent({ message: 'good morning' }), 'greeting')
  assert.equal(classifyMessageIntent({ message: 'How are you?' }), 'casual')
  assert.equal(classifyMessageIntent({ message: 'Thank you.' }), 'gratitude')
  assert.equal(classifyMessageIntent({ message: 'okay' }), 'acknowledgement')
  assert.match(getImmediateReply('greeting'), /^Hi!/)
  assert.equal(getImmediateReply('continue'), null)
})

test('keeps symptom reports and assessment follow-ups on the LLM path without retrieval', () => {
  const ongoingAssessment = [
    { role: 'user', message_content: 'My knee has been aching.' },
    { role: 'assistant', message_content: 'Which side is affected?' },
  ]

  for (const message of ['pain', 'yes', 'left side', 'it hurts']) {
    assert.equal(
      classifyMessageIntent({ message, history: ongoingAssessment }),
      'assessment',
      message,
    )
  }

  assert.equal(
    classifyMessageIntent({ message: 'I have pain in my upper arms.' }),
    'assessment',
  )
  assert.equal(
    classifyMessageIntent({ message: 'My knee has been aching since yesterday.' }),
    'assessment',
  )
  assert.equal(
    classifyMessageIntent({ message: 'My pain started yesterday.' }),
    'assessment',
  )
  assert.equal(
    classifyMessageIntent({ message: 'My shoulder is painful.' }),
    'assessment',
  )
  assert.equal(
    classifyMessageIntent({ message: 'I fell and hurt my wrist.' }),
    'assessment',
  )
  assert.equal(
    classifyMessageIntent({ message: 'After a fall, my ankle is swollen.' }),
    'assessment',
  )
  assert.equal(
    classifyMessageIntent({ message: 'I cannot bear weight after a fall.' }),
    'assessment',
  )
})

test('redirects explicit unrelated topics but not orthopedic questions', () => {
  assert.equal(
    classifyMessageIntent({ message: 'What is the capital of France?' }),
    'out_of_scope',
  )
  assert.equal(
    classifyMessageIntent({ message: 'Tell me a joke.' }),
    'out_of_scope',
  )
  assert.equal(
    classifyMessageIntent({ message: 'What causes knee pain?' }),
    'continue',
  )
  assert.equal(
    classifyMessageIntent({ message: 'What are common causes of knee pain?' }),
    'continue',
  )
  const ongoingAssessment = [
    { role: 'user', message_content: 'My knee has been aching.' },
    { role: 'assistant', message_content: 'Which side is affected?' },
  ]
  for (const question of ['Can it be a fracture?', 'Should I stop walking?']) {
    assert.equal(
      classifyMessageIntent({ message: question, history: ongoingAssessment }),
      'assessment',
      question,
    )
  }
  assert.equal(
    classifyMessageIntent({
      message: 'What causes knee pain?',
      history: ongoingAssessment,
    }),
    'continue',
  )
  assert.equal(
    classifyMessageIntent({
      message: 'Explain a meniscus tear.',
      history: ongoingAssessment,
    }),
    'continue',
  )
  assert.equal(
    classifyMessageIntent({
      message: 'Explain that again.',
      history: ongoingAssessment,
    }),
    'assessment',
  )
  assert.equal(
    classifyMessageIntent({ message: 'Should I stop walking?' }),
    'continue',
  )
})

test('attachments and ambiguous messages stay on the normal processing path', () => {
  assert.equal(
    classifyMessageIntent({ message: 'Hi', hasAttachments: true }),
    'continue',
  )
  assert.equal(
    classifyMessageIntent({ message: 'What should I do next?' }),
    'continue',
  )
})
