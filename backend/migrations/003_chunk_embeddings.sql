-- Store multiple provider-specific embeddings without replacing the legacy
-- embedding columns on document_chunks.
CREATE TABLE IF NOT EXISTS chunk_embeddings (
    chunk_id uuid NOT NULL
        REFERENCES document_chunks (chunk_id) ON DELETE CASCADE,
    embedding_provider text NOT NULL,
    embedding_model text NOT NULL,
    embedding_profile text NOT NULL,
    embedding_dimensions integer NOT NULL,
    embedding vector NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT chunk_embeddings_pkey
        PRIMARY KEY (chunk_id, embedding_profile),
    CONSTRAINT chunk_embeddings_provider_not_blank
        CHECK (btrim(embedding_provider) <> ''),
    CONSTRAINT chunk_embeddings_model_not_blank
        CHECK (btrim(embedding_model) <> ''),
    CONSTRAINT chunk_embeddings_profile_not_blank
        CHECK (btrim(embedding_profile) <> ''),
    CONSTRAINT chunk_embeddings_dimensions_positive
        CHECK (embedding_dimensions > 0),
    CONSTRAINT chunk_embeddings_dimensions_match
        CHECK (vector_dims(embedding) = embedding_dimensions)
);

-- Supports profile filtering before vector distance is calculated. No
-- dimension-specific ANN index is created because profiles may differ in size.
CREATE INDEX IF NOT EXISTS chunk_embeddings_provider_model_dimensions_idx
    ON chunk_embeddings (
        embedding_provider,
        embedding_model,
        embedding_dimensions,
        chunk_id
    );

-- Preserve existing Gemini vectors and their profile identifiers. Conflicts
-- are ignored so a retry never overwrites an already-copied embedding.
INSERT INTO chunk_embeddings (
    chunk_id,
    embedding_provider,
    embedding_model,
    embedding_profile,
    embedding_dimensions,
    embedding
)
SELECT
    dc.chunk_id,
    'gemini',
    regexp_replace(dc.embedding_model, '^gemini:', ''),
    dc.embedding_model,
    vector_dims(dc.embedding),
    dc.embedding
FROM document_chunks AS dc
WHERE dc.embedding IS NOT NULL
  AND dc.embedding_model IS NOT NULL
  AND dc.embedding_model LIKE 'gemini:%'
  AND btrim(regexp_replace(dc.embedding_model, '^gemini:', '')) <> ''
  AND vector_dims(dc.embedding) > 0
ON CONFLICT (chunk_id, embedding_profile) DO NOTHING;
