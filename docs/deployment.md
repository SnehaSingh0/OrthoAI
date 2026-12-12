# OrthoAI deployment: Vercel, Render, and Neon

This guide prepares the existing Vite frontend and Express backend for a
manual deployment. No hosting resources are created and no migrations are run
by the application at startup.

## Before connecting GitHub

- The current workspace has no Git metadata. Put the project in a GitHub
  repository and inspect `git status` before connecting a host; do not commit
  `.env` files, cookie files, database credentials, or provider keys.
- Keep the frontend and API on HTTPS. For reliable authentication, use custom
  hostnames under the same site, for example `app.example.com` and
  `api.example.com`. They remain cross-origin but are same-site for cookies.
  The default `vercel.app` and `onrender.com` hostnames are cross-site, and
  browser third-party-cookie restrictions can prevent sign-in even with
  `SameSite=None; Secure`.
- Render Free Web Services sleep when idle and can take time to wake on the
  next request. Neon Free computes can also suspend and need to wake for a
  database connection. Neither service is kept awake by this application.

## Vercel: React + Vite frontend

Create a Vercel project connected to the GitHub repository and set:

| Setting | Value |
| --- | --- |
| Root Directory | `frontend` |
| Framework Preset | Vite |
| Install Command | `npm ci` |
| Build Command | `npm run build` |
| Output Directory | `dist` |
| Node.js Version | 22.x, at least 22.12 (Vite 8 requires Node 20.19+ or 22.12+) |

Add this production environment variable in Vercel project settings:

| Name | Value to configure |
| --- | --- |
| `VITE_API_BASE_URL` | The HTTPS origin of the Render API, without `/api` (for example `https://api.example.com`) |

Vite embeds `VITE_*` settings at build time. Set the variable for each Vercel
environment that should use the deployed API, then redeploy. Production builds
fail if `VITE_API_BASE_URL` is missing, is not HTTPS, points to localhost, or
contains an API path. It is public configuration: never put credentials or
private backend settings in `VITE_*`.
The checked-in `frontend/vercel.json` sends unmatched paths to `index.html` so
browser refreshes continue to work if client-side routes are added.

Connecting the project to GitHub enables Vercel's automatic production
deployments from the configured production branch and preview deployments for
pull requests. Preview origins are not automatically allowed by the production
backend CORS policy; use the production frontend origin for the live service,
or explicitly configure a separate preview backend if preview testing is
needed.

## Render: Node.js + Express Free Web Service

Create a **Web Service** from the same GitHub repository and set:

| Setting | Value |
| --- | --- |
| Root Directory | `backend` |
| Runtime | Node |
| Instance Type | Free |
| Build Command | `npm ci` |
| Start Command | `npm start` |
| Health Check Path | `/api/health` |
| Node.js Version | 22.12.x or later 22.x |

Render supplies `PORT` and `RENDER=true`; the server binds to `0.0.0.0`.
Configure `NODE_ENV=production`, the exact HTTPS `FRONTEND_URL`, and a private
`SESSION_SECRET`. The production server refuses to start without a valid
frontend origin. Set only the deployed frontend origin in `FRONTEND_URL`.
Render's proxy is trusted for one hop when `RENDER=true`; secure session cookies
are `HttpOnly`, `SameSite=None`, and `Secure`.

The health endpoint is a lightweight process liveness check only. It does not
connect to PostgreSQL or check AI-provider availability. User-uploaded
attachments are held in memory for request processing and are not persisted to
Render's temporary filesystem.

Use Render's **Environment** settings for secrets and configuration. Names are
listed below; never set secret values in frontend settings or source files.
Render deploys automatically when the connected production branch changes.

## Neon: PostgreSQL + pgvector Free plan

1. Create a Neon project and database. Select the pooled connection string for
   the runtime service (the hostname includes `-pooler`) and configure it in
   Render as `DATABASE_URL`. The backend enables TLS with certificate
   verification by default when using `DATABASE_URL`.
2. The runtime pool is shared by the repositories and session store. It is
   limited to 5 connections, closes idle connections after 10 seconds, and
   allows up to 10 seconds to establish a connection. Do not create a pool per
   request.
3. Before applying schema changes, verify the target database and take any
   required backup. Review the migration files, then run `npm run db:migrate`
   from `backend` against the intended Neon URL as a deliberate operator
   action. The script uses a migration lock and checksums and creates the
   session table; it is not run during service startup. Do not edit a migration
   that has already been applied.
4. Migration `001` enables the `vector` extension and creates the core schema;
   migration `003` creates the provider-specific embedding table and its
   filtering index. The app does not ingest knowledge documents automatically.
   Run `npm run rag:ingest` from `backend` only after migrations, provider
   credentials, and the intended embedding model/profile are configured.
   Embedding API usage may be billable; check provider terms and quotas first.

The code also supports the individual `PGHOST`, `PGPORT`, `PGDATABASE`,
`PGUSER`, `PGPASSWORD`, and `PGSSLMODE` variables. For Neon, use
`PGSSLMODE=require` or `verify-full`; do not disable TLS. `DATABASE_URL` takes
precedence when provided and defaults to TLS.

Vector retrieval first filters by embedding provider, model, and dimensions
using a B-tree index, then ranks compatible rows by exact cosine distance.
There is no ANN vector index: embeddings can have different dimensions and
profiles, and the schema intentionally preserves that flexibility. This is
appropriate for the current small knowledge corpus; measure query plans and
corpus size before a future dimension-specific ANN migration.

## Backend environment variable names

Set these in Render. This is a names-only checklist; provide values only in
the host's private environment settings.

| Variable name(s) | When needed |
| --- | --- |
| `PORT` | Supplied by Render; do not hardcode a port. |
| `NODE_ENV` | Set to `production`. |
| `NODE_VERSION` | Pin Render's Node runtime to 22.12.x or later 22.x. |
| `RENDER` | Supplied by Render; enables one-hop proxy trust. |
| `FRONTEND_URL` | Exact deployed frontend HTTPS origin. |
| `SESSION_SECRET` | Required private session signing secret. |
| `DATABASE_URL` | Recommended Neon pooled PostgreSQL connection string. |
| `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`, `PGSSLMODE` | Alternative to `DATABASE_URL`; use `PGSSLMODE=require` or `verify-full` with Neon. |
| `LLM_PROVIDER` | Optional default chat provider: `groq`, `gemini`, `openai`, `openrouter`, or `ollama`. |
| `GROQ_API_KEY`, `GROQ_MODEL` | Groq chat configuration. |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Gemini chat and/or embedding configuration. |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | OpenAI chat and/or embedding configuration. |
| `OPENROUTER_API_KEY`, `OPENROUTER_MODEL` | Optional OpenRouter chat configuration. Keep credentials server-side. Public model discovery runs without credentials; inference requires the server-side API key. Only models with every published price field at zero, text-only output, and a chat-completions endpoint are marked zero-cost. |
| `RAG_EMBEDDING_PROVIDER` | Required with Groq chat; separately selects `gemini`, `openai`, or `ollama`. Set to `gemini` on Render when selecting remote Ollama chat to keep the existing Gemini embeddings. |
| `GEMINI_EMBEDDING_MODEL`, `OPENAI_EMBEDDING_MODEL`, `OLLAMA_EMBEDDING_MODEL` | Optional model selection for the matching embedding provider. |
| `OLLAMA_BASE_URL`, `OLLAMA_MODEL`, `OLLAMA_TIMEOUT_MS` | Ollama URL may be loopback or an HTTPS `trycloudflare.com` Quick Tunnel hostname. Remote access also requires `OLLAMA_PROXY_SECRET`; a localhost URL on Render points to the Render container. |
| `OLLAMA_NUM_THREAD` | Optional Ollama-only runner setting; accepts `1` or `2`. Unset preserves Ollama's automatic thread selection. It does not configure batch threads. |
| `OLLAMA_PROXY_SECRET` | Required on Render and EC2 for remote Ollama. Use the same randomly generated 32-byte value, encoded as 64 hexadecimal characters. Store it only in private environment settings. |
| `OLLAMA_PROXY_PORT`, `OLLAMA_PROXY_MAX_BODY_BYTES` | EC2 proxy only; defaults are `11435` and `25165824` bytes (24 MiB). The proxy binds to `127.0.0.1` regardless of port. |
| `RAG_EMBEDDING_BATCH_SIZE`, `RAG_CHUNK_SIZE`, `RAG_CHUNK_OVERLAP`, `RAG_TOP_K`, `RAG_MAX_COSINE_DISTANCE` | Optional RAG ingestion/retrieval tuning; existing defaults are retained. |

Groq chat and RAG embeddings are separate. Groq readiness requires an explicit
supported `RAG_EMBEDDING_PROVIDER` and an already indexed matching profile.
There is no silent provider or embedding fallback. A Gemini/OpenAI embedding
provider may incur usage charges; Ollama needs an independently reachable
service and is generally not available from Render when configured to a local
development URL.

OpenRouter model discovery uses the unauthenticated public catalogue and is
rechecked at runtime. A model must currently advertise zero for every published
price field, text-only output, and a chat-completions endpoint; the application
also requests no paid provider fallback and sets a zero maximum price.
Free-model quotas and availability still vary, and model chat
does not make the separately configured RAG embedding provider free. OpenRouter
retrieval uses the existing configured RAG embedding profile (Gemini by
default), which must already be indexed and available.

When Ollama is reachable, installed chat models returned by `/api/tags` are
added to the selectable catalogue. The selected model is checked against the
current installed-model list when a chat request is made. The remote adapter
accepts only HTTPS Quick Tunnel URLs and authenticates requests with the
server-side `OLLAMA_PROXY_SECRET`; it does not expose that credential to the
frontend. The EC2 proxy accepts only `GET /api/tags`, `POST /api/chat`, and
`POST /api/show`, then forwards to Ollama on loopback. Keep Ollama's
unauthenticated port closed to the public internet.

### Temporary Cloudflare Quick Tunnel

Quick Tunnels provide a temporary `trycloudflare.com` hostname without a
custom domain. They are intended for testing, not production: the hostname
changes when the tunnel restarts, there is no uptime guarantee, and Cloudflare
documents a 200 in-flight-request limit and no Server-Sent Events support.
OrthoAI's Ollama adapter consumes incremental NDJSON from the tunnel; verify
incremental delivery end to end before relying on streaming. The browser-facing
SSE stream is served by Render, not by the Quick Tunnel.

Quick Tunnels do not provide Cloudflare Access service-token policies. The
proxy's shared secret is therefore required for every request. Anyone who
learns the temporary URL can reach the proxy, but requests without the secret
are rejected. Do not treat the random hostname as authentication.

For a temporary test, generate a secret outside the repository with
`node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`.
Set `OLLAMA_PROXY_SECRET` privately on EC2 and Render. On EC2, run
`npm run ollama:proxy` from `backend`; start Cloudflare's Quick Tunnel to
`http://127.0.0.1:11435`, then set Render's `OLLAMA_BASE_URL` to the generated
HTTPS hostname. Set `RAG_EMBEDDING_PROVIDER=gemini` in Render so Ollama chat
does not require or call an Ollama embedding model. When the tunnel hostname
changes, update Render's `OLLAMA_BASE_URL`. Do not open inbound EC2 port
`11434` or broaden SSH access.

## Performance, security, and free-tier behavior

- The frontend requests provider readiness once when the app mounts. The
  readiness endpoint may check Ollama and indexed RAG profiles; it is not used
  for the health check.
- Greetings and explicit out-of-scope responses bypass retrieval; symptom
  assessments also avoid RAG. Other questions perform one retrieval per chat
  request when supported by the provider.
- At most the latest 20 conversation messages are sent to a model. Stored chat
  history remains available to the user.
- Chat requests are limited to 30 per IP per minute; login and registration
  attempts share a limit of 10 per IP per 15 minutes. These in-memory limits
  bound memory and are suitable only for the current single-instance setup;
  they reset on restart and are not shared across multiple instances.
- Authenticated chat requires a session-bound CSRF token; guest chat remains
  available without one. The frontend fetches a fresh token before each
  authenticated chat request.
- Retrieved references and extracted attachment text are sent as separately
  labeled, untrusted user-context data, not appended to the system instruction
  or patient complaint. These boundaries reduce prompt-injection risk but do
  not guarantee that a model will always follow safety instructions.
- JSON request bodies use Express's default 100 KB limit. Multipart attachment
  count and size are explicitly bounded and uploaded files are memory-only.
- Database and provider errors are returned without credentials or raw
  connection details. The health endpoint deliberately does not reveal
  database/provider configuration.
- Session identity is owner-scoped for conversation operations. Production
  authentication still depends on browser acceptance of cross-origin cookies;
  same-site custom hostnames are strongly recommended.
- Free hosting can sleep, restart, impose limited compute/connections/storage,
  or have provider-specific quotas. Cold starts and the first Neon connection
  after suspension cannot be eliminated without paid always-on resources.

## Post-deployment verification

1. Open `https://<render-host>/api/health`; expect HTTP 200 without a database
   or AI-provider call.
2. From the deployed frontend, verify guest chat and SSE streaming, then sign
   up, log in, reload the page, open the account's conversation history, and
   log out. Check browser cookie settings if authentication does not persist.
3. Verify that a non-allowed `Origin` receives no credentialed CORS permission.
4. Check provider readiness, then send one orthopedic education question to
   verify RAG only after the selected embedding profile has been indexed.
5. Test attachment uploads within configured limits and confirm unsupported or
   oversized files are rejected.
6. Observe Render and Neon logs after idle suspension and wake-up. Retry a
   transient connection failure from the client rather than running migrations
   or replaying writes automatically.

## Local validation

These commands use tests and local build tools only; they do not call AI
providers or a remote database:

```powershell
cd backend
npm test

cd ..\frontend
npm test
$env:VITE_API_BASE_URL = "https://api.example.invalid"
npm run build
Remove-Item Env:\VITE_API_BASE_URL
```

The `.invalid` hostname above is only a build-time placeholder; validation
does not contact it.
