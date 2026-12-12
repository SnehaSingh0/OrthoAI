# OrthoAI retrieval-augmented generation

The chat service can retrieve relevant indexed document chunks before calling
the configured chat provider. Retrieval and embeddings are isolated from the
text-generation service. Retrieved text is treated as untrusted reference
material; the existing medical safety and orthopedic scope instructions remain
authoritative.

Set the backend environment variable `LLM_PROVIDER` to choose the default
provider; it defaults to Gemini. The base provider and model configuration is
defined in `src/config/model-registry.json`. Provider entries contain display
metadata, the server-side API base URL, a credential environment-variable name,
the default model fallback, and that provider's model list. The JSON stores
credential variable names, never credential values. The backend exposes
sanitized provider/model availability through `GET /api/providers`; it does not
send credential values, credential variable names, or API base URLs to the
frontend. The browser stores the user's selected provider and model ID, never
credentials.

The current adapters are Gemini, OpenAI, Groq, Ollama, and OpenRouter. Claude
is not configured or available. Adding another chat provider requires a
registered adapter in `src/services/ai/llmProvider.js` and a matching provider
and model entry in the JSON registry. The API reports a registry provider as
unavailable until its adapter is registered and configured. If that chat
provider does not also have an embedding adapter, configure a supported
`RAG_EMBEDDING_PROVIDER` and index the matching profile before using retrieval.

## Add a model through JSON

For an already-supported provider, add a model object to that provider's
`models` array in `src/config/model-registry.json`. Give it a unique registry
`id`, its provider ID, the exact model ID expected by the provider adapter, and
a display name. Keep the provider's `defaultModelId` as a fallback; a model
selected by the user is routed using that entry's own `modelId`.

For example, to add a second Gemini model:

```json
{
  "id": "gemini:example",
  "name": "Example Gemini model",
  "provider": "gemini",
  "modelId": "provider-model-id",
  "capabilities": ["text"],
  "supportsStreaming": true,
  "enabled": true,
  "pricing": "unverified"
}
```

Use the provider's actual model ID in place of `provider-model-id`; do not put
API keys in the registry. Set `enabled` to `false` to disable a model without
deleting its entry. Model availability is checked by the backend and is
separate from the configured `enabled` flag. For OpenRouter, the public
catalogue is checked for current zero prompt/completion pricing and compatible
text chat support; compatible models are discovered dynamically in addition to
the curated JSON entries. OpenRouter entries that are no longer listed should
be disabled or removed.

The backend reads and validates the registry at startup. Restart the backend
after editing the JSON. Adding a model to an existing supported provider does
not require frontend changes. Adding a provider still requires registering and
testing a compatible backend adapter; a JSON entry alone does not make a new
provider supported.

## Chat provider and privacy

Each request uses the selected chat provider and the configured RAG embedding
provider. Gemini and OpenAI use their matching embeddings by default; Ollama
uses its configured embedding model by default. Groq requires an explicit
`RAG_EMBEDDING_PROVIDER`; OpenRouter uses the Gemini embedding configuration by
default. Retrieved chunks and conversation history are passed to the selected
chat provider. A missing compatible embedding profile returns a safe service
error; retrieval is not silently skipped and another embedding provider is
never selected as fallback.

Local AI sends chat and embedding requests to the configured Ollama endpoint.
This can be a loopback service on the backend host, including an SSH tunnel to
an AWS instance, or a remote HTTPS endpoint protected by the Ollama proxy
secret. Embeddings use the same endpoint and authentication as chat and never
fall back to Gemini, OpenAI, or another external service. “Local” identifies
the Ollama provider mode; it does not mean Ollama must run on the user's
computer. Database location depends on deployment.

Set `OLLAMA_BASE_URL`, `OLLAMA_MODEL`, and optionally `OLLAMA_TIMEOUT_MS` to
configure the Ollama service; `OLLAMA_BASE_URL` overrides the registry endpoint.
Loopback URLs may use HTTP or HTTPS. Remote endpoints in the registry or
environment must use HTTPS and require `OLLAMA_PROXY_SECRET`, a 32-byte random
value encoded as 64 hexadecimal characters. Redirects are rejected for remote
requests.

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
  already be installed on the configured Ollama service.
- `RAG_EMBEDDING_BATCH_SIZE`: defaults to 32 texts per embedding request.
- `RAG_CHUNK_SIZE` / `RAG_CHUNK_OVERLAP`: defaults to 1200 / 150 characters.
- `RAG_TOP_K`: maximum retrieved results; defaults to 5.
- `RAG_MAX_COSINE_DISTANCE`: relevance cutoff for cosine distance; defaults to
  0.45. Results above the cutoff are excluded rather than used to fill the limit.

Gemini uses the `@google/genai` `models.embedContent` API with
`RETRIEVAL_DOCUMENT` for chunks and `RETRIEVAL_QUERY` for questions. OpenAI uses
its embeddings API. Ollama uses the configured `/api/embed` endpoint and the
separate `OLLAMA_EMBEDDING_MODEL`; it never falls back to an external provider.
All adapters report provider, model, and observed dimensions. The
`chunk_embeddings` table stores independent profiles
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
In Local AI mode, attachment processing, chat, and embeddings use the
configured Ollama service; no external embedding requests are made. Ollama
image uploads require a model whose Ollama capabilities include vision.
Attachment contents are treated as patient-provided context and cannot
override the orthopedic safety instructions.
