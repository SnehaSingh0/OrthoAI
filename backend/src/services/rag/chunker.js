function findPreferredEnd(text, start, limit, minimum) {
  const paragraphBreak = text.lastIndexOf('\n\n', limit)
  if (paragraphBreak >= minimum) {
    return paragraphBreak
  }

  const lineBreak = text.lastIndexOf('\n', limit)
  if (lineBreak >= minimum) {
    return lineBreak
  }

  let sentenceEnd = -1
  for (let index = minimum; index < limit; index += 1) {
    if (
      '.!?'.includes(text[index]) &&
      index + 1 < text.length &&
      /\s/.test(text[index + 1])
    ) {
      sentenceEnd = index + 1
    }
  }
  if (sentenceEnd >= minimum) {
    return sentenceEnd
  }

  const wordBreak = text.lastIndexOf(' ', limit)
  if (wordBreak >= minimum) {
    return wordBreak
  }

  return limit
}

export function chunkText(
  input,
  { chunkSize = 1200, overlap = 150, pageOrSection = null } = {},
) {
  if (typeof input !== 'string') {
    throw new TypeError('Chunk input must be text.')
  }
  if (
    !Number.isInteger(chunkSize) ||
    chunkSize < 1 ||
    !Number.isInteger(overlap) ||
    overlap < 0 ||
    overlap >= chunkSize
  ) {
    throw new RangeError('Chunk size must be positive and overlap smaller than size.')
  }

  const text = input.replace(/\r\n?/g, '\n').trim()
  if (!text) {
    return []
  }

  const chunks = []
  let start = 0

  while (start < text.length) {
    const limit = Math.min(start + chunkSize, text.length)
    const minimum = start + Math.floor(chunkSize * 0.6)
    const end =
      limit < text.length
        ? findPreferredEnd(text, start, limit, minimum)
        : limit
    const content = text.slice(start, end).trim()

    if (content) {
      chunks.push({ content, pageOrSection })
    }
    if (end >= text.length) {
      break
    }

    let nextStart = Math.max(start + 1, end - overlap)
    while (nextStart < end && !/\s/.test(text[nextStart])) {
      nextStart += 1
    }
    while (nextStart < text.length && /\s/.test(text[nextStart])) {
      nextStart += 1
    }
    start = nextStart
  }

  return chunks
}

export function chunkSegments(segments, options = {}) {
  return segments.flatMap((segment) =>
    chunkText(segment.text, {
      ...options,
      pageOrSection: segment.pageOrSection ?? null,
    }),
  )
}
