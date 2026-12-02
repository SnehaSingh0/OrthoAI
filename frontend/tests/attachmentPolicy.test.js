import assert from 'node:assert/strict'
import test from 'node:test'
import {
  formatFileSize,
  getAttachmentKind,
  validateAttachmentSelection,
} from '../src/services/attachmentPolicy.js'

function file(name, size) {
  return { name, size }
}

test('classifies supported file types and formats sizes', () => {
  assert.equal(getAttachmentKind('report.DOCX'), 'document')
  assert.equal(getAttachmentKind('knee.jpeg'), 'image')
  assert.equal(getAttachmentKind('image.exe'), null)
  assert.equal(formatFileSize(0), '1 KB')
  assert.equal(formatFileSize(1024 * 1024), '1.0 MB')
})

test('validates attachment format, count, individual size, and combined size', () => {
  assert.equal(validateAttachmentSelection([], [file('visit.pdf', 100)]), '')
  assert.match(
    validateAttachmentSelection([], [file('malware.exe', 100)]),
    /Use PDF/,
  )
  assert.match(
    validateAttachmentSelection([], [file('empty.txt', 0)]),
    /is empty/,
  )
  assert.match(
    validateAttachmentSelection([], [file('large.txt', 4 * 1024 * 1024 + 1)]),
    /4 MB/,
  )
  assert.match(
    validateAttachmentSelection(
      Array.from({ length: 4 }, (_, index) => file(`${index}.txt`, 10)),
      [file('fifth.txt', 10)],
    ),
    /up to four/,
  )
  assert.match(
    validateAttachmentSelection(
      Array.from({ length: 3 }, (_, index) =>
        file(`existing-${index}.jpg`, 4 * 1024 * 1024),
      ),
      [file('new.jpg', 1)],
    ),
    /12 MB/,
  )
})
