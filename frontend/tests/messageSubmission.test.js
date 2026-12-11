import assert from 'node:assert/strict'
import test from 'node:test'
import {
  acquireSubmissionLock,
  releaseSubmissionLock,
  sendMessageWithAcceptance,
} from '../src/services/messageSubmission.js'

test('allows only one request while a submission is in flight', async () => {
  const lock = { current: false }
  let resolveFirstRequest
  let requestCount = 0

  const submit = () => {
    if (!acquireSubmissionLock(lock)) {
      return Promise.resolve(false)
    }

    requestCount += 1
    return new Promise((resolve) => {
      resolveFirstRequest = resolve
    }).finally(() => releaseSubmissionLock(lock))
  }

  const firstRequest = submit()
  const duplicateRequest = submit()

  assert.equal(requestCount, 1)
  assert.equal(await duplicateRequest, false)
  resolveFirstRequest(true)
  assert.equal(await firstRequest, true)
  assert.equal(lock.current, false)
})

test('clears a draft when the server accepts it, before response generation finishes', async () => {
  let acceptSubmission
  let finishRequest
  let draft = 'My knee hurts.'
  let acceptanceCount = 0
  const attachments = ['knee-image.png']

  const submission = sendMessageWithAcceptance({
    message: draft,
    attachments,
    onSendMessage(_message, _attachments, markAccepted) {
      acceptSubmission = markAccepted
      return new Promise((resolve) => {
        finishRequest = resolve
      })
    },
    onAccepted() {
      acceptanceCount += 1
      draft = ''
    },
  })

  assert.equal(draft, 'My knee hurts.')
  acceptSubmission()
  acceptSubmission()
  assert.equal(draft, '')
  assert.equal(acceptanceCount, 1)

  finishRequest(true)
  assert.equal(await submission, true)
  assert.equal(acceptanceCount, 1)
})

test('preserves the draft when submission fails before server acceptance', async () => {
  let draft = 'My ankle hurts.'
  let accepted = false
  const result = await sendMessageWithAcceptance({
    message: draft,
    attachments: [],
    async onSendMessage() {
      return false
    },
    onAccepted() {
      accepted = true
      draft = ''
    },
  })

  assert.equal(result, false)
  assert.equal(accepted, false)
  assert.equal(draft, 'My ankle hurts.')
})

test('clears the draft after a successful non-streaming response', async () => {
  let draft = 'What is a sprain?'
  const result = await sendMessageWithAcceptance({
    message: draft,
    attachments: [],
    async onSendMessage() {
      return true
    },
    onAccepted() {
      draft = ''
    },
  })

  assert.equal(result, true)
  assert.equal(draft, '')
})
