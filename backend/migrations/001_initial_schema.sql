-- Initial OrthoAI schema based on the approved ER diagram.
-- This file is a migration draft; it has not been applied to any database.

-- PostgreSQL must have the pgvector extension installed before this migration
-- is applied. Embeddings use an unconstrained vector column because the
-- embedding model and vector dimensions have not yet been selected.
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE users (
    user_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL,
    email text NOT NULL,
    password_hash text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT users_name_not_blank CHECK (btrim(name) <> ''),
    CONSTRAINT users_email_not_blank CHECK (btrim(email) <> ''),
    CONSTRAINT users_password_hash_not_blank CHECK (btrim(password_hash) <> '')
);

-- Normalize only for comparison so the stored email retains its original case.
CREATE UNIQUE INDEX users_email_case_insensitive_uidx
    ON users (lower(email));

CREATE TABLE conversations (
    conversation_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid REFERENCES users (user_id),
    guest_session_id uuid,
    title text,
    model_provider text,
    model_name text,
    created_at timestamptz NOT NULL DEFAULT now(),
    -- Exactly one owner is set. Guest-to-user linking updates both columns in
    -- one statement, preserving this constraint and all conversation IDs.
    CONSTRAINT conversations_exactly_one_owner CHECK (
        (user_id IS NOT NULL AND guest_session_id IS NULL)
        OR (user_id IS NULL AND guest_session_id IS NOT NULL)
    ),
    CONSTRAINT conversations_model_provider_not_blank
        CHECK (model_provider IS NULL OR btrim(model_provider) <> ''),
    CONSTRAINT conversations_model_name_not_blank
        CHECK (model_name IS NULL OR btrim(model_name) <> '')
);

CREATE TABLE messages (
    message_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    conversation_id uuid NOT NULL
        REFERENCES conversations (conversation_id) ON DELETE CASCADE,
    role text NOT NULL,
    message_content text NOT NULL,
    provider text,
    model_name text,
    created_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT messages_role_valid CHECK (role IN ('user', 'assistant')),
    CONSTRAINT messages_content_not_blank CHECK (btrim(message_content) <> ''),
    -- User messages have no generation metadata; assistant responses record
    -- the provider and model that produced that individual response.
    CONSTRAINT messages_provider_model_by_role CHECK (
        (role = 'user' AND provider IS NULL AND model_name IS NULL)
        OR (
            role = 'assistant'
            AND provider IS NOT NULL
            AND btrim(provider) <> ''
            AND model_name IS NOT NULL
            AND btrim(model_name) <> ''
        )
    ),
    -- Supports a composite foreign key that guarantees source links use
    -- assistant messages only.
    CONSTRAINT messages_id_role_unique UNIQUE (message_id, role)
);

CREATE TABLE knowledge_documents (
    document_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    -- "title" is the approved ER diagram's document_name attribute.
    title text NOT NULL,
    document_type text NOT NULL,
    source_url text,
    publisher text,
    publication_date date,
    document_version text,
    uploaded_at timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT knowledge_documents_title_not_blank CHECK (btrim(title) <> ''),
    CONSTRAINT knowledge_documents_type_not_blank
        CHECK (btrim(document_type) <> ''),
    CONSTRAINT knowledge_documents_source_url_not_blank
        CHECK (source_url IS NULL OR btrim(source_url) <> ''),
    CONSTRAINT knowledge_documents_publisher_not_blank
        CHECK (publisher IS NULL OR btrim(publisher) <> ''),
    CONSTRAINT knowledge_documents_version_not_blank
        CHECK (document_version IS NULL OR btrim(document_version) <> '')
);

CREATE TABLE document_chunks (
    chunk_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    document_id uuid NOT NULL
        REFERENCES knowledge_documents (document_id) ON DELETE CASCADE,
    chunk_index integer NOT NULL,
    page_or_section text,
    chunk_content text NOT NULL,
    embedding vector,
    embedding_model text,
    CONSTRAINT document_chunks_index_non_negative CHECK (chunk_index >= 0),
    CONSTRAINT document_chunks_content_not_blank
        CHECK (btrim(chunk_content) <> ''),
    CONSTRAINT document_chunks_page_or_section_not_blank
        CHECK (page_or_section IS NULL OR btrim(page_or_section) <> ''),
    CONSTRAINT document_chunks_embedding_model_not_blank
        CHECK (embedding_model IS NULL OR btrim(embedding_model) <> ''),
    CONSTRAINT document_chunks_embedding_model_pair CHECK (
        (embedding IS NULL AND embedding_model IS NULL)
        OR (embedding IS NOT NULL AND embedding_model IS NOT NULL)
    ),
    CONSTRAINT document_chunks_document_order_unique
        UNIQUE (document_id, chunk_index)
);

CREATE TABLE message_sources (
    message_id uuid NOT NULL,
    -- This fixed role is part of the foreign key, so a user message cannot
    -- be referenced as a RAG source even if application validation is missed.
    message_role text NOT NULL DEFAULT 'assistant',
    chunk_id uuid NOT NULL
        REFERENCES document_chunks (chunk_id) ON DELETE RESTRICT,
    source_rank integer NOT NULL,
    -- A response can cite each chunk once, and each rank is unique per answer.
    CONSTRAINT message_sources_pkey PRIMARY KEY (message_id, chunk_id),
    CONSTRAINT message_sources_assistant_role
        CHECK (message_role = 'assistant'),
    CONSTRAINT message_sources_message_role_fkey
        FOREIGN KEY (message_id, message_role)
        REFERENCES messages (message_id, role) ON DELETE CASCADE,
    CONSTRAINT message_sources_rank_positive CHECK (source_rank > 0),
    CONSTRAINT message_sources_rank_unique UNIQUE (message_id, source_rank)
);

-- RESTRICT on message_sources.chunk_id prevents deleting a cited chunk.
-- Document deletion can still cascade to chunks that have no source links.
CREATE INDEX message_sources_chunk_id_idx
    ON message_sources (chunk_id);

-- Supports loading conversation lists for registered users and guest sessions.
CREATE INDEX conversations_user_created_at_idx
    ON conversations (user_id, created_at DESC)
    WHERE user_id IS NOT NULL;

CREATE INDEX conversations_guest_created_at_idx
    ON conversations (guest_session_id, created_at DESC)
    WHERE guest_session_id IS NOT NULL;

CREATE INDEX messages_conversation_created_at_idx
    ON messages (conversation_id, created_at);

CREATE INDEX document_chunks_embedding_model_idx
    ON document_chunks (embedding_model)
    WHERE embedding IS NOT NULL;

-- The embedding dimensions and retrieval index type are intentionally deferred
-- until the embedding model is selected and its dimensions are confirmed.
