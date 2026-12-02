export function mapSourceReferences(references) {
  if (!Array.isArray(references)) {
    return []
  }

  const uniqueSources = new Map()
  for (const reference of references) {
    const title =
      typeof reference?.title === 'string'
        ? reference.title.trim()
        : typeof reference?.document_title === 'string'
          ? reference.document_title.trim()
          : typeof reference?.source_document_title === 'string'
            ? reference.source_document_title.trim()
            : ''
    const url =
      typeof reference?.url === 'string'
        ? reference.url.trim()
        : typeof reference?.source_url === 'string'
          ? reference.source_url.trim()
          : ''

    if (!title || !url || uniqueSources.has(url)) {
      continue
    }

    const publisher =
      typeof reference.publisher === 'string'
        ? reference.publisher.trim()
        : typeof reference.source_publisher === 'string'
          ? reference.source_publisher.trim()
          : ''

    uniqueSources.set(url, {
      title,
      url,
      ...(publisher ? { publisher } : {}),
    })
  }

  return [...uniqueSources.values()]
}
