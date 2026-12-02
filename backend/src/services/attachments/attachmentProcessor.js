import { TextDecoder } from 'node:util'
import { inflateRawSync } from 'node:zlib'
import { PDFParse } from 'pdf-parse'
import mammoth from 'mammoth'
import path from 'node:path'
import {
  MAX_ATTACHMENT_COUNT,
  MAX_ATTACHMENT_FILE_BYTES,
  MAX_ATTACHMENT_TOTAL_BYTES,
} from './attachmentLimits.js'

const MAX_DOCX_EXPANDED_BYTES = 20 * 1024 * 1024
const MAX_IMAGE_PIXELS = 20_000_000
const MAX_PDF_PAGES = 30
const MAX_TEXT_PER_ATTACHMENT = 20_000
const MAX_TOTAL_TEXT = 60_000
const TEXT_TRUNCATION_MARKER = '\n[Text shortened to fit safe processing limits.]'

const attachmentTypes = {
  '.pdf': { kind: 'document', mimeType: 'application/pdf' },
  '.docx': {
    kind: 'document',
    mimeType:
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  },
  '.txt': { kind: 'document', mimeType: 'text/plain' },
  '.jpg': { kind: 'image', mimeType: 'image/jpeg' },
  '.jpeg': { kind: 'image', mimeType: 'image/jpeg' },
  '.png': { kind: 'image', mimeType: 'image/png' },
}

export class AttachmentProcessingError extends Error {
  constructor(message, code, options) {
    super(message, options)
    this.name = 'AttachmentProcessingError'
    this.code = code
  }
}

function safeFilename(originalname) {
  const filename = path.basename(
    typeof originalname === 'string' ? originalname.replace(/\\/g, '/') : '',
  )
  return filename
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '')
    .trim()
    .slice(0, 180)
}

function invalidDocument(message = 'This file is invalid or unreadable.') {
  return new AttachmentProcessingError(message, 'INVALID_ATTACHMENT')
}

function findEndOfCentralDirectory(buffer) {
  const minimumOffset = Math.max(0, buffer.length - 65_557)
  for (let offset = buffer.length - 22; offset >= minimumOffset; offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) {
      return offset
    }
  }
  return -1
}

function validateDocxArchive(
  buffer,
  maxExpandedBytes = MAX_DOCX_EXPANDED_BYTES,
) {
  const endOffset = findEndOfCentralDirectory(buffer)
  if (endOffset < 0 || endOffset + 22 > buffer.length) {
    throw invalidDocument('This DOCX file is invalid or unreadable.')
  }

  const diskNumber = buffer.readUInt16LE(endOffset + 4)
  const centralDirectoryDisk = buffer.readUInt16LE(endOffset + 6)
  const entriesOnDisk = buffer.readUInt16LE(endOffset + 8)
  const entryCount = buffer.readUInt16LE(endOffset + 10)
  const directorySize = buffer.readUInt32LE(endOffset + 12)
  const directoryOffset = buffer.readUInt32LE(endOffset + 16)

  if (
    diskNumber !== 0 ||
    centralDirectoryDisk !== 0 ||
    entriesOnDisk !== entryCount ||
    entryCount === 0 ||
    entryCount > 1000 ||
    directoryOffset + directorySize > endOffset
  ) {
    throw invalidDocument('This DOCX file is invalid or unreadable.')
  }

  let offset = directoryOffset
  let expandedSize = 0
  let hasDocumentXml = false
  let hasContentTypes = false
  const names = new Set()

  for (let index = 0; index < entryCount; index += 1) {
    if (
      offset + 46 > buffer.length ||
      buffer.readUInt32LE(offset) !== 0x02014b50
    ) {
      throw invalidDocument('This DOCX file is invalid or unreadable.')
    }

    const flags = buffer.readUInt16LE(offset + 8)
    const compressionMethod = buffer.readUInt16LE(offset + 10)
    const compressedSize = buffer.readUInt32LE(offset + 20)
    const declaredUncompressedSize = buffer.readUInt32LE(offset + 24)
    const filenameLength = buffer.readUInt16LE(offset + 28)
    const extraLength = buffer.readUInt16LE(offset + 30)
    const commentLength = buffer.readUInt16LE(offset + 32)
    const localHeaderOffset = buffer.readUInt32LE(offset + 42)
    const recordEnd =
      offset + 46 + filenameLength + extraLength + commentLength

    if (
      recordEnd > directoryOffset + directorySize ||
      (flags & 1) !== 0 ||
      ![0, 8].includes(compressionMethod) ||
      compressedSize === 0xffffffff ||
      declaredUncompressedSize === 0xffffffff ||
      localHeaderOffset + 30 > directoryOffset
    ) {
      throw invalidDocument('This DOCX file is invalid or unreadable.')
    }
    if (declaredUncompressedSize > maxExpandedBytes - expandedSize) {
      throw new AttachmentProcessingError(
        'This DOCX file expands beyond the safe processing limit.',
        'ATTACHMENT_TOO_LARGE',
      )
    }

    const filename = buffer
      .subarray(offset + 46, offset + 46 + filenameLength)
      .toString('utf8')
    if (names.has(filename) || filename.includes('\0')) {
      throw invalidDocument('This DOCX file is invalid or unreadable.')
    }
    names.add(filename)

    const localFilenameLength = buffer.readUInt16LE(localHeaderOffset + 26)
    const localExtraLength = buffer.readUInt16LE(localHeaderOffset + 28)
    const localDataStart =
      localHeaderOffset + 30 + localFilenameLength + localExtraLength
    if (
      buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50 ||
      localDataStart + compressedSize > directoryOffset
    ) {
      throw invalidDocument('This DOCX file is invalid or unreadable.')
    }

    hasDocumentXml ||= filename === 'word/document.xml'
    hasContentTypes ||= filename === '[Content_Types].xml'
    let actualUncompressedSize
    try {
      const compressedData = buffer.subarray(
        localDataStart,
        localDataStart + compressedSize,
      )
      const uncompressedData =
        compressionMethod === 0
          ? compressedData
          : inflateRawSync(compressedData, {
              maxOutputLength: maxExpandedBytes - expandedSize + 1,
            })
      actualUncompressedSize = uncompressedData.length
    } catch (error) {
      if (error?.code === 'ERR_BUFFER_TOO_LARGE') {
        throw new AttachmentProcessingError(
          'This DOCX file expands beyond the safe processing limit.',
          'ATTACHMENT_TOO_LARGE',
        )
      }
      throw invalidDocument('This DOCX file is invalid or unreadable.')
    }

    if (actualUncompressedSize !== declaredUncompressedSize) {
      throw invalidDocument('This DOCX file is invalid or unreadable.')
    }
    expandedSize += actualUncompressedSize
    if (expandedSize > maxExpandedBytes) {
      throw new AttachmentProcessingError(
        'This DOCX file expands beyond the safe processing limit.',
        'ATTACHMENT_TOO_LARGE',
      )
    }
    offset = recordEnd
  }

  if (
    offset !== directoryOffset + directorySize ||
    !hasDocumentXml ||
    !hasContentTypes
  ) {
    throw invalidDocument('This DOCX file is invalid or unreadable.')
  }
  return expandedSize
}

function validateSignature(
  buffer,
  extension,
  maxDocxExpandedBytes = MAX_DOCX_EXPANDED_BYTES,
) {
  if (extension === '.pdf' && buffer.subarray(0, 5).toString() !== '%PDF-') {
    throw invalidDocument('This PDF file is invalid or unreadable.')
  }

  if (extension === '.png') {
    validatePng(buffer)
  }

  if (['.jpg', '.jpeg'].includes(extension)) {
    validateJpeg(buffer)
  }

  if (extension === '.docx') {
    return validateDocxArchive(buffer, maxDocxExpandedBytes)
  }
  return 0
}

function pngCrc32(buffer) {
  let crc = 0xffffffff
  for (const byte of buffer) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

function validatePng(buffer) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  if (!buffer.subarray(0, 8).equals(signature)) {
    throw invalidDocument('This image file is invalid or unreadable.')
  }

  let offset = 8
  let width = 0
  let height = 0
  let hasImageData = false
  let hasEnd = false

  while (offset + 12 <= buffer.length) {
    const chunkLength = buffer.readUInt32BE(offset)
    const chunkEnd = offset + 12 + chunkLength
    if (chunkEnd > buffer.length) {
      throw invalidDocument('This image file is invalid or unreadable.')
    }

    const chunkType = buffer.toString('ascii', offset + 4, offset + 8)
    const crcInput = buffer.subarray(offset + 4, offset + 8 + chunkLength)
    const expectedCrc = buffer.readUInt32BE(offset + 8 + chunkLength)
    if (pngCrc32(crcInput) !== expectedCrc) {
      throw invalidDocument('This image file is invalid or unreadable.')
    }

    if (offset === 8) {
      if (chunkType !== 'IHDR' || chunkLength !== 13) {
        throw invalidDocument('This image file is invalid or unreadable.')
      }
      width = buffer.readUInt32BE(offset + 8)
      height = buffer.readUInt32BE(offset + 12)
      if (
        width === 0 ||
        height === 0 ||
        width * height > MAX_IMAGE_PIXELS
      ) {
        throw new AttachmentProcessingError(
          'This image exceeds the safe image size limit.',
          'ATTACHMENT_TOO_LARGE',
        )
      }
    } else if (chunkType === 'IHDR') {
      throw invalidDocument('This image file is invalid or unreadable.')
    }

    if (chunkType === 'IDAT' && chunkLength > 0) {
      hasImageData = true
    }
    if (chunkType === 'IEND') {
      if (chunkLength !== 0 || chunkEnd !== buffer.length) {
        throw invalidDocument('This image file is invalid or unreadable.')
      }
      hasEnd = true
      break
    }
    offset = chunkEnd
  }

  if (!width || !height || !hasImageData || !hasEnd) {
    throw invalidDocument('This image file is invalid or unreadable.')
  }
}

function validateJpeg(buffer) {
  if (
    buffer.length < 16 ||
    buffer[0] !== 0xff ||
    buffer[1] !== 0xd8 ||
    buffer.at(-2) !== 0xff ||
    buffer.at(-1) !== 0xd9
  ) {
    throw invalidDocument('This image file is invalid or unreadable.')
  }

  let offset = 2
  let hasDimensions = false
  let hasImageData = false
  const frameMarkers = new Set([
    0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce,
    0xcf,
  ])

  while (offset < buffer.length - 2) {
    if (buffer[offset] !== 0xff) {
      throw invalidDocument('This image file is invalid or unreadable.')
    }
    while (buffer[offset] === 0xff) {
      offset += 1
    }
    const marker = buffer[offset]
    offset += 1

    if (marker === 0xd9 || marker === 0xda) {
      if (marker === 0xda) {
        if (offset + 2 > buffer.length) {
          throw invalidDocument('This image file is invalid or unreadable.')
        }
        const scanLength = buffer.readUInt16BE(offset)
        const scanEnd = offset + scanLength
        if (scanLength < 6 || scanEnd >= buffer.length - 2) {
          throw invalidDocument('This image file is invalid or unreadable.')
        }
        hasImageData = true
      }
      break
    }

    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue
    }
    if (offset + 2 > buffer.length) {
      throw invalidDocument('This image file is invalid or unreadable.')
    }

    const segmentLength = buffer.readUInt16BE(offset)
    if (segmentLength < 2 || offset + segmentLength > buffer.length) {
      throw invalidDocument('This image file is invalid or unreadable.')
    }
    if (frameMarkers.has(marker)) {
      if (segmentLength < 8) {
        throw invalidDocument('This image file is invalid or unreadable.')
      }
      const height = buffer.readUInt16BE(offset + 3)
      const width = buffer.readUInt16BE(offset + 5)
      if (
        width === 0 ||
        height === 0 ||
        width * height > MAX_IMAGE_PIXELS
      ) {
        throw new AttachmentProcessingError(
          'This image exceeds the safe image size limit.',
          'ATTACHMENT_TOO_LARGE',
        )
      }
      hasDimensions = true
    }
    offset += segmentLength
  }

  if (!hasDimensions || !hasImageData) {
    throw invalidDocument('This image file is invalid or unreadable.')
  }
}

function decodeText(buffer) {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer)
    if (text.includes('\0')) {
      throw new Error('Binary content is not valid text.')
    }
    return text.replace(/\r\n?/g, '\n').trim()
  } catch (error) {
    throw new AttachmentProcessingError(
      'This text file is not valid UTF-8 text.',
      'INVALID_ATTACHMENT',
      { cause: error },
    )
  }
}

function clampText(text, availableCharacters) {
  const normalized = text.trim()
  const limit = Math.min(MAX_TEXT_PER_ATTACHMENT, availableCharacters)
  if (normalized.length <= limit) {
    return { text: normalized, truncated: false }
  }

  const contentLimit = Math.max(0, limit - TEXT_TRUNCATION_MARKER.length)
  return {
    text: `${normalized.slice(0, contentLimit).trimEnd()}${TEXT_TRUNCATION_MARKER}`,
    truncated: true,
  }
}

async function extractPdfText(buffer, PdfParse) {
  let parser
  try {
    parser = new PdfParse({ data: buffer })
    const result = await parser.getText({ first: MAX_PDF_PAGES })
    const text = Array.isArray(result?.pages)
      ? result.pages
          .map((page) => {
            const pageText =
              typeof page?.text === 'string' ? page.text.trim() : ''
            return pageText ? `Page ${page.num}:\n${pageText}` : ''
          })
          .filter(Boolean)
          .join('\n\n')
      : ''

    if (!text.trim()) {
      throw new AttachmentProcessingError(
        'This PDF contains no readable text. Scanned PDFs are not supported.',
        'PDF_NO_EXTRACTABLE_TEXT',
      )
    }
    const omittedPageCount =
      Number.isInteger(result.total) && result.total > result.pages.length
    return omittedPageCount
      ? `${text}\n\n[Only the first ${MAX_PDF_PAGES} pages were extracted.]`
      : text
  } catch (error) {
    if (error instanceof AttachmentProcessingError) {
      throw error
    }
    const details = `${error?.name ?? ''} ${error?.message ?? ''}`
    if (/password|encrypt/i.test(details)) {
      throw new AttachmentProcessingError(
        'Password-protected PDFs are not supported.',
        'PDF_PASSWORD_PROTECTED',
      )
    }
    throw new AttachmentProcessingError(
      'This PDF is unreadable or damaged.',
      'INVALID_ATTACHMENT',
      { cause: error },
    )
  } finally {
    if (parser) {
      await parser.destroy()
    }
  }
}

export function createAttachmentProcessor({
  PdfParseClass = PDFParse,
  extractDocxText = async (buffer) =>
    (await mammoth.extractRawText({ buffer })).value,
} = {}) {
  return async function processAttachments(files = []) {
    if (!Array.isArray(files) || files.length > MAX_ATTACHMENT_COUNT) {
      throw new AttachmentProcessingError(
        'You can attach up to four files at a time.',
        'ATTACHMENT_COUNT_EXCEEDED',
      )
    }

    const totalBytes = files.reduce(
      (total, file) =>
        total + (Buffer.isBuffer(file?.buffer) ? file.buffer.length : 0),
      0,
    )
    if (totalBytes > MAX_ATTACHMENT_TOTAL_BYTES) {
      throw new AttachmentProcessingError(
        'Attachments exceed the total size limit.',
        'ATTACHMENT_TOO_LARGE',
      )
    }

    const processed = []
    let remainingTextCharacters = MAX_TOTAL_TEXT
    let remainingDocxExpandedBytes = MAX_DOCX_EXPANDED_BYTES

    for (const file of files) {
      const filename = safeFilename(file?.originalname)
      const extension = path.extname(filename).toLowerCase()
      const type = attachmentTypes[extension]
      const buffer = file?.buffer

      if (
        !filename ||
        !type ||
        !Buffer.isBuffer(buffer) ||
        buffer.length === 0
      ) {
        throw invalidDocument()
      }
      if (buffer.length > MAX_ATTACHMENT_FILE_BYTES) {
        throw new AttachmentProcessingError(
          'Each attachment must be 4 MB or smaller.',
          'ATTACHMENT_TOO_LARGE',
        )
      }

      const expandedDocxBytes = validateSignature(
        buffer,
        extension,
        remainingDocxExpandedBytes,
      )
      remainingDocxExpandedBytes -= expandedDocxBytes

      if (type.kind === 'image') {
        processed.push({
          kind: 'image',
          filename,
          mimeType: type.mimeType,
          buffer,
        })
        continue
      }

      let extractedText
      if (extension === '.pdf') {
        extractedText = await extractPdfText(buffer, PdfParseClass)
      } else if (extension === '.docx') {
        try {
          extractedText = await extractDocxText(buffer)
        } catch (error) {
          throw new AttachmentProcessingError(
            'This DOCX file is unreadable or damaged.',
            'INVALID_ATTACHMENT',
            { cause: error },
          )
        }
      } else {
        extractedText = decodeText(buffer)
      }

      if (typeof extractedText !== 'string' || !extractedText.trim()) {
        throw new AttachmentProcessingError(
          'This document contains no readable text.',
          'EMPTY_ATTACHMENT',
        )
      }

      const boundedText = clampText(extractedText, remainingTextCharacters)
      remainingTextCharacters = Math.max(
        0,
        remainingTextCharacters - boundedText.text.length,
      )
      processed.push({
        kind: 'document',
        filename,
        mimeType: type.mimeType,
        text: boundedText.text,
        truncated: boundedText.truncated,
      })
    }

    return processed
  }
}

export const processAttachments = createAttachmentProcessor()
