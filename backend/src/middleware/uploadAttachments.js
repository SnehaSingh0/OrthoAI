import multer from 'multer'
import path from 'node:path'
import {
  MAX_ATTACHMENT_COUNT,
  MAX_ATTACHMENT_FILE_BYTES,
} from '../services/attachments/attachmentLimits.js'

const supportedExtensions = new Set([
  '.pdf',
  '.docx',
  '.txt',
  '.jpg',
  '.jpeg',
  '.png',
])

function getSafeFilename(originalname) {
  const filename = path.basename(
    typeof originalname === 'string' ? originalname.replace(/\\/g, '/') : '',
  )
  return filename
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '')
    .trim()
    .slice(0, 180)
}

function createMultipartParser() {
  return multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: MAX_ATTACHMENT_FILE_BYTES,
      files: MAX_ATTACHMENT_COUNT,
      fields: 3,
      fieldSize: 64 * 1024,
      fieldNameSize: 100,
      parts: MAX_ATTACHMENT_COUNT + 3,
    },
    fileFilter(_request, file, callback) {
      const extension = path
        .extname(getSafeFilename(file.originalname))
        .toLowerCase()
      if (!supportedExtensions.has(extension)) {
        const error = new Error('Unsupported attachment type.')
        error.code = 'UNSUPPORTED_ATTACHMENT_TYPE'
        callback(error)
        return
      }

      callback(null, true)
    },
  }).array('attachments', MAX_ATTACHMENT_COUNT)
}

export function createUploadAttachmentsMiddleware({
  multipartParser = createMultipartParser(),
} = {}) {
  return function uploadAttachments(request, response, next) {
    multipartParser(request, response, (error) => {
      if (!error) {
        next()
        return
      }

      const isLimitError =
        error instanceof multer.MulterError &&
        ['LIMIT_FILE_SIZE', 'LIMIT_FILE_COUNT', 'LIMIT_PART_COUNT'].includes(
          error.code,
        )
      const unsupportedType = error.code === 'UNSUPPORTED_ATTACHMENT_TYPE'

      response.status(isLimitError ? 413 : 400).json({
        error: unsupportedType
          ? 'Use PDF, DOCX, TXT, JPG, JPEG, or PNG attachments.'
          : isLimitError
            ? 'Attachments exceed the allowed file count or size.'
            : 'Attachments could not be uploaded. Please check the files and try again.',
      })
    })
  }
}

export const uploadAttachments = createUploadAttachmentsMiddleware()
