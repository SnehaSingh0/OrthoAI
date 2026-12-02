import { pathToFileURL } from 'node:url'

async function main() {
  const [filePath, sourceUrl, ...extraArguments] = process.argv.slice(2)
  if (!filePath || extraArguments.length > 0) {
    console.error(
      'Usage: npm run rag:ingest -- <document-path> [source-url]',
    )
    process.exitCode = 2
    return
  }

  await import('dotenv/config')
  const [{ documentIngestionService }, { default: pool }] = await Promise.all([
    import('../src/services/rag/documentIngestionService.js'),
    import('../src/db/pool.js'),
  ])

  try {
    const result = await documentIngestionService.ingestDocument(filePath, {
      sourceUrl,
    })
    if (result.duplicate) {
      if (result.chunkCount > 0) {
        console.log(
          `Added embeddings for ${result.chunkCount} existing chunks: ${result.title}.`,
        )
      } else {
        console.log(
          `Already indexed for the configured embedding profile: ${result.title}`,
        )
      }
    } else {
      console.log(
        `Indexed "${result.title}" (${result.chunkCount} chunks).`,
      )
    }
  } catch (error) {
    const knownError =
      error?.name === 'DocumentExtractionError' ||
      error?.name === 'EmbeddingServiceError' ||
      error?.name === 'DocumentIngestionError' ||
      error?.name === 'RAGServiceError'
    console.error(
      knownError
        ? error.message
        : 'Document ingestion failed. Check the backend configuration and try again.',
    )
    process.exitCode = 1
  } finally {
    await pool.end()
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  await main()
}
