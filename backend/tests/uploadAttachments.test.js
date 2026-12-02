import assert from 'node:assert/strict'
import express from 'express'
import test from 'node:test'
import { uploadAttachments } from '../src/middleware/uploadAttachments.js'

async function withServer(app, operation) {
  const server = app.listen(0, '127.0.0.1')
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.once('listening', resolve)
  })

  try {
    await operation(`http://127.0.0.1:${server.address().port}`)
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
    })
  }
}

function createUploadApp() {
  const app = express()
  app.post('/api/chat', uploadAttachments, (request, response) => {
    response.json({
      message: request.body.message,
      filenames: request.files.map((file) => file.originalname),
      inMemory: request.files.every((file) => Buffer.isBuffer(file.buffer)),
    })
  })
  return app
}

test('parses multiple supported uploads into bounded in-memory buffers', async () => {
  await withServer(createUploadApp(), async (baseUrl) => {
    const form = new FormData()
    form.append('message', 'What does this report mean?')
    form.append('attachments', new Blob(['a document']), 'visit.txt')
    form.append('attachments', new Blob(['image']), 'knee.jpg')
    const response = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      body: form,
    })

    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), {
      message: 'What does this report mean?',
      filenames: ['visit.txt', 'knee.jpg'],
      inMemory: true,
    })
  })
})

test('rejects unsupported extensions and upload limits with safe messages', async () => {
  await withServer(createUploadApp(), async (baseUrl) => {
    const unsupported = new FormData()
    unsupported.append('attachments', new Blob(['data']), 'payload.exe')
    const unsupportedResponse = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      body: unsupported,
    })
    assert.equal(unsupportedResponse.status, 400)
    assert.match((await unsupportedResponse.json()).error, /Use PDF, DOCX/)

    const tooLarge = new FormData()
    tooLarge.append(
      'attachments',
      new Blob([Buffer.alloc(4 * 1024 * 1024 + 1)]),
      'large.txt',
    )
    const tooLargeResponse = await fetch(`${baseUrl}/api/chat`, {
      method: 'POST',
      body: tooLarge,
    })
    assert.equal(tooLargeResponse.status, 413)
    assert.match(
      (await tooLargeResponse.json()).error,
      /allowed file count or size/,
    )
  })
})
