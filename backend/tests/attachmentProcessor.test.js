import assert from 'node:assert/strict'
import test from 'node:test'
import { deflateRawSync } from 'node:zlib'
import {
  AttachmentProcessingError,
  createAttachmentProcessor,
} from '../src/services/attachments/attachmentProcessor.js'

function crc32(buffer) {
  let crc = 0xffffffff
  for (const byte of buffer) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

function createDocx(entries) {
  const localRecords = []
  const centralRecords = []
  let localOffset = 0

  for (const [filename, source] of Object.entries(entries)) {
    const name = Buffer.from(filename)
    const original = Buffer.from(source)
    const compressed = deflateRawSync(original)
    const checksum = crc32(original)
    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0)
    localHeader.writeUInt16LE(20, 4)
    localHeader.writeUInt16LE(8, 8)
    localHeader.writeUInt32LE(checksum, 14)
    localHeader.writeUInt32LE(compressed.length, 18)
    localHeader.writeUInt32LE(original.length, 22)
    localHeader.writeUInt16LE(name.length, 26)
    localRecords.push(localHeader, name, compressed)

    const centralHeader = Buffer.alloc(46)
    centralHeader.writeUInt32LE(0x02014b50, 0)
    centralHeader.writeUInt16LE(20, 4)
    centralHeader.writeUInt16LE(20, 6)
    centralHeader.writeUInt16LE(8, 10)
    centralHeader.writeUInt32LE(checksum, 16)
    centralHeader.writeUInt32LE(compressed.length, 20)
    centralHeader.writeUInt32LE(original.length, 24)
    centralHeader.writeUInt16LE(name.length, 28)
    centralHeader.writeUInt32LE(localOffset, 42)
    centralRecords.push(centralHeader, name)
    localOffset += localHeader.length + name.length + compressed.length
  }

  const centralDirectory = Buffer.concat(centralRecords)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(entries).length, 8)
  end.writeUInt16LE(Object.keys(entries).length, 10)
  end.writeUInt32LE(centralDirectory.length, 12)
  end.writeUInt32LE(localOffset, 16)
  return Buffer.concat([...localRecords, centralDirectory, end])
}

function createPng(width = 1, height = 1) {
  function chunk(name, data) {
    const nameBuffer = Buffer.from(name)
    const length = Buffer.alloc(4)
    length.writeUInt32BE(data.length)
    const crcInput = Buffer.concat([nameBuffer, data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(crcInput))
    return Buffer.concat([length, nameBuffer, data, crc])
  }

  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 2
  const signature = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ])
  return Buffer.concat([
    signature,
    chunk('IHDR', header),
    chunk('IDAT', Buffer.from([0])),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

function createJpeg() {
  return Buffer.from([
    0xff, 0xd8,
    0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11,
    0x00,
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
    0x00, 0xff, 0xd9,
  ])
}

const minimalDocx = createDocx({
  '[Content_Types].xml':
    '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  'word/document.xml':
    '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Knee findings are unchanged.</w:t></w:r></w:p></w:body></w:document>',
})

test('extracts readable text from TXT and DOCX uploads', async () => {
  const processAttachments = createAttachmentProcessor()
  const result = await processAttachments([
    {
      originalname: 'notes.txt',
      buffer: Buffer.from('  Left knee pain started yesterday.  '),
    },
    {
      originalname: 'visit.docx',
      buffer: minimalDocx,
    },
  ])

  assert.deepEqual(
    result.map(({ kind, filename, text }) => ({ kind, filename, text })),
    [
      {
        kind: 'document',
        filename: 'notes.txt',
        text: 'Left knee pain started yesterday.',
      },
      {
        kind: 'document',
        filename: 'visit.docx',
        text: 'Knee findings are unchanged.',
      },
    ],
  )
})

test('extracts PDF text and releases the parser', async () => {
  let destroyed = false
  const processAttachments = createAttachmentProcessor({
    PdfParseClass: class {
      constructor({ data }) {
        assert.equal(data.toString(), '%PDF-1.7')
      }

      async getText() {
        return { pages: [{ num: 1, text: 'Findings: no fracture.' }] }
      }

      async destroy() {
        destroyed = true
      }
    },
  })

  const [document] = await processAttachments([
    { originalname: 'report.pdf', buffer: Buffer.from('%PDF-1.7') },
  ])

  assert.match(document.text, /Page 1:\nFindings: no fracture\./)
  assert.equal(destroyed, true)
})

test('keeps accepted image bytes in memory for the provider request', async () => {
  const png = createPng()
  const [image] = await createAttachmentProcessor()([
    { originalname: 'knee.png', buffer: png },
    { originalname: 'knee.jpg', buffer: createJpeg() },
  ])

  assert.equal(image.kind, 'image')
  assert.equal(image.mimeType, 'image/png')
  assert.equal(image.buffer, png)
})

test('rejects empty, invalidly encoded, scanned, and malformed uploads', async (t) => {
  await t.test('empty text', async () => {
    await assert.rejects(
      createAttachmentProcessor()([
        { originalname: 'empty.txt', buffer: Buffer.alloc(0) },
      ]),
      (error) =>
        error instanceof AttachmentProcessingError &&
        error.code === 'INVALID_ATTACHMENT',
    )
  })

  await t.test('invalid UTF-8', async () => {
    await assert.rejects(
      createAttachmentProcessor()([
        { originalname: 'notes.txt', buffer: Buffer.from([0xc3, 0x28]) },
      ]),
      (error) =>
        error instanceof AttachmentProcessingError &&
        error.code === 'INVALID_ATTACHMENT',
    )
  })

  await t.test('image-only PDF', async () => {
    const processor = createAttachmentProcessor({
      PdfParseClass: class {
        async getText() {
          return { pages: [{ num: 1, text: '   ' }] }
        }

        async destroy() {}
      },
    })
    await assert.rejects(
      processor([
        { originalname: 'scan.pdf', buffer: Buffer.from('%PDF-1.7') },
      ]),
      (error) => error.code === 'PDF_NO_EXTRACTABLE_TEXT',
    )
  })

  await t.test('fake PDF signature', async () => {
    await assert.rejects(
      createAttachmentProcessor()([
        { originalname: 'fake.pdf', buffer: Buffer.from('not a PDF') },
      ]),
      (error) => error.code === 'INVALID_ATTACHMENT',
    )
  })

  await t.test('malformed PNG image', async () => {
    await assert.rejects(
      createAttachmentProcessor()([
        {
          originalname: 'broken.png',
          buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        },
      ]),
      (error) => error.code === 'INVALID_ATTACHMENT',
    )
  })

  await t.test('image pixel dimensions above the safe limit', async () => {
    await assert.rejects(
      createAttachmentProcessor()([
        { originalname: 'huge.png', buffer: createPng(10_000, 5_000) },
      ]),
      (error) => error.code === 'ATTACHMENT_TOO_LARGE',
    )
  })

  await t.test('malformed DOCX archive', async () => {
    await assert.rejects(
      createAttachmentProcessor()([
        { originalname: 'broken.docx', buffer: Buffer.from('not a ZIP') },
      ]),
      (error) => error.code === 'INVALID_ATTACHMENT',
    )
  })
})

test('rejects files that exceed per-file, total, or archive expansion limits', async (t) => {
  const processAttachments = createAttachmentProcessor()

  await t.test('file size limit', async () => {
    await assert.rejects(
      processAttachments([
        {
          originalname: 'large.txt',
          buffer: Buffer.alloc(4 * 1024 * 1024 + 1, 0x61),
        },
      ]),
      (error) => error.code === 'ATTACHMENT_TOO_LARGE',
    )
  })

  await t.test('combined size limit', async () => {
    await assert.rejects(
      processAttachments(
        Array.from({ length: 4 }, (_, index) => ({
          originalname: `file-${index}.txt`,
          buffer: Buffer.alloc(3.5 * 1024 * 1024, 0x61),
        })),
      ),
      (error) => error.code === 'ATTACHMENT_TOO_LARGE',
    )
  })

  await t.test('DOCX expanded size', async () => {
    const oversizedDocx = createDocx({
      '[Content_Types].xml':
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
      'word/document.xml': '<w:document/>',
    })
    const directoryOffset = oversizedDocx.readUInt32LE(oversizedDocx.length - 6)
    let offset = directoryOffset
    while (oversizedDocx.readUInt32LE(offset) === 0x02014b50) {
      oversizedDocx.writeUInt32LE(21 * 1024 * 1024, offset + 24)
      offset +=
        46 +
        oversizedDocx.readUInt16LE(offset + 28) +
        oversizedDocx.readUInt16LE(offset + 30) +
        oversizedDocx.readUInt16LE(offset + 32)
    }
    await assert.rejects(
      processAttachments([
        { originalname: 'large.docx', buffer: oversizedDocx },
      ]),
      (error) => error.code === 'ATTACHMENT_TOO_LARGE',
    )
  })

  await t.test('DOCX expansion limit is enforced even with a false size header', async () => {
    const zipBomb = createDocx({
      '[Content_Types].xml':
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
      'word/document.xml': `<w:document>${'x'.repeat(21 * 1024 * 1024)}</w:document>`,
    })
    const directoryOffset = zipBomb.readUInt32LE(zipBomb.length - 6)
    let offset = directoryOffset
    while (zipBomb.readUInt32LE(offset) === 0x02014b50) {
      const filenameLength = zipBomb.readUInt16LE(offset + 28)
      const filename = zipBomb
        .subarray(offset + 46, offset + 46 + filenameLength)
        .toString()
      if (filename === 'word/document.xml') {
        zipBomb.writeUInt32LE(1, offset + 24)
        const localOffset = zipBomb.readUInt32LE(offset + 42)
        zipBomb.writeUInt32LE(1, localOffset + 22)
      }
      offset +=
        46 +
        filenameLength +
        zipBomb.readUInt16LE(offset + 30) +
        zipBomb.readUInt16LE(offset + 32)
    }

    await assert.rejects(
      processAttachments([
        { originalname: 'zip-bomb.docx', buffer: zipBomb },
      ]),
      (error) => error.code === 'ATTACHMENT_TOO_LARGE',
    )
  })
})
