# OrthoAI retrieval-augmented generation

The chat service can retrieve relevant indexed document chunks before calling
the configured chat provider. Retrieval and embeddings are isolated from the
text-generation service. Retrieved text is treated as untrusted reference
material; the existing medical safety and orthopedic scope instructions remain
authoritative.

Set the backend environment variable `LLM_PROVIDER=gemini`, `openai`, or
`ollama` to choose the default provider; it defaults to Gemini. Users can
choose Cloud AI (Gemini or OpenAI) or Local AI (Ollama) in the frontend.
Credentials remain on the backend. The browser stores only the selected mode
and provider, not credentials.

## Chat provider and privacy

Each request uses the selected chat provider and its matching RAG embedding
provider: Gemini uses Gemini embeddings, OpenAI uses OpenAI embeddings, and
Ollama uses its local embedding model. Retrieved chunks and conversation history
are passed to the selected chat provider. A missing compatible embedding
profile returns a safe service error; retrieval is not silently skipped and
another embedding provider is never selected as fallback.

Local AI sends chat and embedding requests to the loopback Ollama service on the
backend host. The embedding adapter rejects non-loopback endpoints and never
falls back to Gemini, OpenAI, or another external service. “Local” therefore
means the backend host; it is the user's computer only when the backend runs
there. Database location depends on deployment.

Set `OLLAMA_BASE_URL`, `OLLAMA_MODEL`, and optionally `OLLAMA_TIMEOUT_MS` to
configure the local Ollama service. The backend only accepts a loopback Ollama
URL.

## Ingest a document

After migrations 001, 002, and 003 have been applied, configure the selected
provider's chat and embedding models, then run:

```text
npm run rag:ingest -- <document-path> [source-url]
```

PDF, TXT, Markdown (`.md`), and `.markdown` files are supported. PDF ingestion
extracts embedded text and PDF title metadata; scanned/image-only PDFs are not
OCR'd. Markdown uses its first level-one heading as the title when available.
Other files use their filename as a fallback title.

The supplied source URL is used as the duplicate key. When omitted, ingestion
uses a `local-file:///filename` source. Re-ingesting an existing source
preserves its document and chunk IDs and adds only missing embeddings for the
provider/model currently selected by `LLM_PROVIDER`. Existing embeddings and
citations are not replaced. The schema has no separate filename column, so the
filename is represented in the local source URI (or derived from the supplied
source URL).

## Embeddings and retrieval settings

Chat requests use the embedding provider that matches the selected AI provider.
Document ingestion continues to use the provider configured by `LLM_PROVIDER`.
Embedding model configuration remains separate from chat model configuration:

- `GEMINI_EMBEDDING_MODEL`: defaults to `gemini-embedding-001`.
- `OPENAI_EMBEDDING_MODEL`: defaults to `text-embedding-3-small`.
- `OLLAMA_EMBEDDING_MODEL`: defaults to `nomic-embed-text`; the model must
  already be installed in the local Ollama service.
- `RAG_EMBEDDING_BATCH_SIZE`: defaults to 32 texts per embedding request.
- `RAG_CHUNK_SIZE` / `RAG_CHUNK_OVERLAP`: defaults to 1200 / 150 characters.
- `RAG_TOP_K`: maximum retrieved results; defaults to 5.
- `RAG_MAX_COSINE_DISTANCE`: relevance cutoff for cosine distance; defaults to
  0.45. Results above the cutoff are excluded rather than used to fill the limit.

Gemini uses the `@google/genai` `models.embedContent` API with
`RETRIEVAL_DOCUMENT` for chunks and `RETRIEVAL_QUERY` for questions. OpenAI uses
its embeddings API. Ollama uses the local `/api/embed` endpoint and the separate
`OLLAMA_EMBEDDING_MODEL`; it accepts only a loopback `OLLAMA_BASE_URL` and never
falls back to an external provider. All adapters report provider, model, and
observed dimensions. The `chunk_embeddings` table stores independent profiles
per chunk. Gemini keeps the existing `gemini:<model>` profile identifier;
OpenAI and Ollama profiles include dimensions. Retrieval filters by the exact
profile, provider, model, and dimensions before calculating vector distances,
so incompatible vectors are not compared. The legacy
`document_chunks.embedding` columns remain intact but are no longer used for
new embedding writes or retrieval.

Migration 003 copies eligible legacy Gemini vectors into `chunk_embeddings`.
To make a different provider retrieve an existing corpus, rerun document
ingestion with that provider selected; it adds that provider's embedding rows
without changing chunk IDs, existing profiles, or citations.

Source associations are written to the existing `message_sources` table in the
same transaction as the assistant message. The chat JSON response is unchanged.

## Temporary patient attachments

The chat endpoint accepts up to four PDF, DOCX, TXT, JPG, JPEG, or PNG files
with a 4 MB per-file limit and a 12 MB combined limit. Documents are extracted
and images are passed to the configured chat provider from request memory only.
Uploads are not added to the knowledge base or stored as files; the chat history
stores the user's message and uploaded filenames, not the original files or
extracted document text. Attachment contents are available to the assistant for
that response only; reattach a file to refer to its contents in a later turn.
Scanned PDFs are not OCR'd, and password-protected PDFs are not supported.

In Cloud AI mode, extracted document text, image contents, and retrieved
knowledge context are sent to the selected cloud provider for that response.
In Local AI mode, attachment processing, chat, and embeddings use the loopback
Ollama service; no external embedding requests are made. Ollama image uploads
require a model whose local Ollama capabilities include vision.
Attachment contents are treated as patient-provided context and cannot
override the orthopedic safety instructions.
