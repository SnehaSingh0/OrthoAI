import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { PDFParse } from 'pdf-parse'

export class DocumentExtractionError extends Error {
  constructor(message, code, options) {
    super(message, options)
    this.name = 'DocumentExtractionError'
    this.code = code
  }
}

function getMarkdownTitle(text) {
  const heading = text.match(/^\s{0,3}#\s+(.+?)\s*#*\s*$/m)
  return heading?.[1]?.trim()
}

function parseMarkdownScalar(value) {
  const scalar = value.trim()
  if (!scalar) {
    return undefined
  }

  if (scalar.startsWith('"')) {
    const match = scalar.match(/^("(?:\\.|[^"\\])*")(?:\s+#.*)?$/)
    if (!match) {
      return undefined
    }
    try {
      const parsed = JSON.parse(match[1])
      return typeof parsed === 'string' ? parsed.trim() || undefined : undefined
    } catch {
      return undefined
    }
  }

  if (scalar.startsWith("'")) {
    const match = scalar.match(/^'((?:''|[^'])*)'(?:\s+#.*)?$/)
    return match?.[1].replace(/''/g, "'").trim() || undefined
  }

  return scalar.replace(/\s+#.*$/, '').trim() || undefined
}

function parseMarkdownFrontMatter(text) {
  const textWithoutBom = text.startsWith('\uFEFF') ? text.slice(1) : text
  const frontMatterMatch = textWithoutBom.match(
    /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/,
  )

  if (!frontMatterMatch) {
    return { content: text, metadata: {} }
  }

  const values = {}
  for (const line of frontMatterMatch[1].split(/\r?\n/)) {
    const fieldMatch = line.match(
      /^(title|publisher|source_url|publication_date|document_version)\s*:\s*(.*)$/,
    )
    if (!fieldMatch) {
      continue
    }

    const value = parseMarkdownScalar(fieldMatch[2])
    if (value !== undefined) {
      values[fieldMatch[1]] = value
    }
  }

  return {
    content: textWithoutBom.slice(frontMatterMatch[0].length),
    metadata: {
      ...(values.title ? { title: values.title } : {}),
      ...(values.publisher ? { publisher: values.publisher } : {}),
      ...(values.source_url ? { sourceUrl: values.source_url } : {}),
      ...(values.publication_date
        ? { publicationDate: values.publication_date }
        : {}),
      ...(values.document_version
        ? { documentVersion: values.document_version }
        : {}),
    },
  }
}

function getMarkdownSegments(text) {
  const segments = []
  let heading = null
  let lines = []

  function addSegment() {
    const sectionText = lines.join('\n').trim()
    if (sectionText) {
      segments.push({ text: sectionText, pageOrSection: heading })
    }
  }

  for (const line of text.split(/\r?\n/)) {
    const match = line.match(/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/)
    if (match) {
      addSegment()
      heading = match[1].trim()
      lines = [line]
    } else {
      lines.push(line)
    }
  }

  addSegment()
  return segments
}

export function createDocumentExtractor({
  readFileImpl = readFile,
  PdfParse = PDFParse,
} = {}) {
  return async function extractDocument(filePath, { sourceUrl } = {}) {
    const extension = path.extname(filePath).toLowerCase()
    const documentType = {
      '.pdf': 'pdf',
      '.txt': 'txt',
      '.md': 'markdown',
      '.markdown': 'markdown',
    }[extension]

    if (!documentType) {
      throw new DocumentExtractionError(
        'Unsupported document type. Use PDF, TXT, or Markdown.',
        'UNSUPPORTED_DOCUMENT_TYPE',
      )
    }

    const filename = path.basename(filePath)
    let data
    try {
      data = await readFileImpl(filePath)
    } catch (error) {
      throw new DocumentExtractionError(
        'The document could not be read.',
        'DOCUMENT_READ_FAILED',
        { cause: error },
      )
    }

    let title
    let documentMetadata = {}
    let segments
    if (documentType === 'pdf') {
      let parser
      try {
        parser = new PdfParse({ data })
        const info = await parser.getInfo()
        const result = await parser.getText()
        title = info.info?.Title?.trim()
        segments = result.pages.map((page) => ({
          text: page.text,
          pageOrSection: `Page ${page.num}`,
        }))
      } catch (error) {
        throw new DocumentExtractionError(
          'The PDF is unreadable or contains no extractable text.',
          'PDF_EXTRACTION_FAILED',
          { cause: error },
        )
      } finally {
        if (parser) {
          await parser.destroy()
        }
      }
    } else {
      const text = Buffer.isBuffer(data) ? data.toString('utf8') : String(data)
      let documentText = text
      if (documentType === 'markdown') {
        const markdown = parseMarkdownFrontMatter(text)
        documentText = markdown.content
        documentMetadata = markdown.metadata
        title = documentMetadata.title || getMarkdownTitle(documentText)
      }
      segments =
        documentType === 'markdown'
          ? getMarkdownSegments(documentText)
          : [{ text, pageOrSection: null }]
    }

    const usableSegments = segments.filter(
      (segment) =>
        typeof segment.text === 'string' && segment.text.trim().length > 0,
    )
    if (usableSegments.length === 0) {
      throw new DocumentExtractionError(
        'The document is empty or contains no extractable text.',
        'EMPTY_DOCUMENT',
      )
    }

    const normalizedSource =
      typeof sourceUrl === 'string' && sourceUrl.trim()
        ? sourceUrl.trim()
        : documentMetadata.sourceUrl ||
          `local-file:///${encodeURIComponent(filename)}`

    return {
      title: title || path.basename(filename, extension),
      filename,
      ...documentMetadata,
      sourceUrl: normalizedSource,
      documentType,
      segments: usableSegments,
    }
  }
}

export const extractDocument = createDocumentExtractor()
