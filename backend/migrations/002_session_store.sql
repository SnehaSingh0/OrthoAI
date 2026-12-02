CREATE TABLE orthoai_sessions (
    sid varchar NOT NULL COLLATE "default",
    sess json NOT NULL,
    expire timestamp(6) NOT NULL,
    CONSTRAINT orthoai_sessions_pkey PRIMARY KEY (sid)
);

CREATE INDEX orthoai_sessions_expire_idx ON orthoai_sessions (expire);
