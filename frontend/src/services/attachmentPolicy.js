export const MAX_ATTACHMENT_COUNT = 4
export const MAX_ATTACHMENT_FILE_BYTES = 4 * 1024 * 1024
export const MAX_ATTACHMENT_TOTAL_BYTES = 12 * 1024 * 1024

const supportedExtensions = new Set([
  '.pdf',
  '.docx',
  '.txt',
  '.jpg',
  '.jpeg',
  '.png',
])

export function getAttachmentKind(filename = '') {
  const extension = filename.split('.').at(-1)?.toLowerCase()
  if (['jpg', 'jpeg', 'png'].includes(extension)) {
    return 'image'
  }
  if (['pdf', 'docx', 'txt'].includes(extension)) {
    return 'document'
  }
  return null
}

export function validateAttachmentSelection(existingFiles, newFiles) {
  const files = [...existingFiles, ...newFiles]
  if (files.length > MAX_ATTACHMENT_COUNT) {
    return 'You can attach up to four files at a time.'
  }

  for (const file of newFiles) {
    const extension = file.name.split('.').at(-1)?.toLowerCase()
    if (!supportedExtensions.has(`.${extension}`)) {
      return 'Use PDF, DOCX, TXT, JPG, JPEG, or PNG files.'
    }
    if (file.size === 0) {
      return `${file.name} is empty. Choose a non-empty file.`
    }
    if (file.size > MAX_ATTACHMENT_FILE_BYTES) {
      return 'Each attachment must be 4 MB or smaller.'
    }
  }

  if (files.reduce((total, file) => total + file.size, 0) > MAX_ATTACHMENT_TOTAL_BYTES) {
    return 'Attachments must total 12 MB or less.'
  }

  return ''
}

export function formatFileSize(size) {
  if (size < 1024 * 1024) {
    return `${Math.max(1, Math.round(size / 1024))} KB`
  }
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}
