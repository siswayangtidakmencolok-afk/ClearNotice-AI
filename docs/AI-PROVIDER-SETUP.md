# ClearNotice AI: AI Provider Setup

## How providers are used

| Workflow | Provider order |
|---|---|
| Announcement analysis (`/api/analyze`) | Gemini → Groq → Cloudflare Workers AI → OpenRouter free models (`lib/ai/orchestrator.ts`) |
| AI Assistant chat (`/api/chat`) | Gemini (+ `GEMINI_FALLBACK_MODEL`) → OpenRouter; grounded answers Gemini → OpenRouter |
| Ask Your Documents, Multi-Document Investigation | OpenRouter free models only |

The application sends source text to a provider only after the user gives consent. Every provider response is parsed and validated against the ClearNotice schema; empty, malformed, truncated or schema-invalid output counts as a provider failure and the next provider is tried. Quotations that are not found in the source are omitted. A failed analysis is reported as an error only after every configured provider failed or was skipped. No sample or demo analysis is ever substituted for a failed request.

### Analysis provider chain

| Order | Provider | Model (verified 2026-12-02) | Request settings | Timeout |
|---|---|---|---|---|
| 1 | Gemini | `GEMINI_MODEL` | existing SDK call | 19 s while a fallback is usable, else 35 s |
| 2 | Groq | `openai/gpt-oss-20b` | `reasoning_effort: "low"`, `include_reasoning: false`, `json_schema` with `strict: false` (Groq rejected its own strict-mode output for this schema: `json_validate_failed`) | 20 s |
| 3 | Cloudflare Workers AI | `@cf/mistralai/mistral-small-3.1-24b-instruct` | strict `json_schema`, `max_tokens: 8000` | 30 s |
| 4 | OpenRouter | `baidu/ernie-5.5-flash-preview:free` | strict `json_schema`, `reasoning: { effort: "low", exclude: true }` (fixes reasoning using the whole output budget) | up to 45 s |

- All attempts share one 55-second deadline; a provider is not started with less than 8 seconds left, and later providers keep 12 seconds while an earlier one runs.
- No provider is retried within a request. Any failure except missing consent moves to the next provider. A provider without credentials or with an invalid/deprecated model is skipped without a network call.
- A provider-stated daily-quota reset (Gemini, OpenRouter) is remembered per server instance, and that provider is skipped until then.
- Logs contain provider, category, status, duration and request id only.

Live results on 2026-12-02 (one realistic announcement): OpenRouter ernie 15.5 s, complete, 19/19 quotes verbatim; Cloudflare Mistral 21.8 s, complete, 16/16 quotes verbatim; Cloudflare Llama 3.3 70B schema-valid but missed eligibility and requirements (not used); Groq non-strict output was schema-valid in 1 of 2 probes and failed validation in the end-to-end run, so it currently fails over quickly (~1.5 s). `particle-ai/particle-1:free` is no longer listed by OpenRouter and was removed from the defaults.

### Previous measurements

Measured locally on 2026-11-27 with the current schema: free OpenRouter models took 7–35 seconds per analysis; Gemini (`gemini-3.8-flash`) returned 503 `UNAVAILABLE` or 504 `DEADLINE_EXCEEDED` for every analysis request and for a one-word test prompt.

## Quotas (free tiers)

Both providers were observed on free tiers. All users of a deployment share the server's keys, so these are limits for the whole site, not per user.

| Provider | Observed limit | How the app reports it |
|---|---|---|
| OpenRouter, no credits | 50 free-model requests per day for the key (`limit_source: openrouter_free_tier_daily`); resets at 00:00 UTC | HTTP 429, `category: "quota_exhausted"`, `providerCode: "FREE_TIER_DAILY_LIMIT"`, `retryAt` |
| OpenRouter, single model busy | Upstream per-model rate limit | HTTP 429, `category: "usage_limit"` (short-term; not remembered) |
| Gemini free tier | `GenerateRequestsPerDayPerProjectPerModel-FreeTier`, value 20 | HTTP 429, `category: "quota_exhausted"`, `retryAt` from Google's `RetryInfo` |

When a daily quota error is received, the server remembers it until the provider-stated reset time and does not call that provider again before then. This memory is per server process: on serverless hosting each warm function instance keeps its own copy, so a cold instance may make one more call before it learns about the exhausted quota.

OpenRouter states that adding account credits raises the free-model daily limit. ClearNotice never buys credits or routes to a paid model; raising limits is an account decision for the owner.

## Environment variables

| Variable | Required | Notes |
|---|---|---|
| `GEMINI_API_KEY` | For Gemini | Server-only secret. |
| `GEMINI_MODEL` | No | Defaults to `gemini-3.8-flash`. |
| `OPENROUTER_API_KEY` | For the fallback and document Q&A | Server-only secret. |
| `OPENROUTER_MODEL` | No — leave unset | Default: `baidu/ernie-5.5-flash-preview:free` (`particle-ai/particle-1:free` was removed from OpenRouter on 2026-12-02). If set, it **replaces** the default: up to 3 comma-separated IDs ending in `:free`. Do not use `openrouter/free`: it routes to random free models, some of which took 43–62 s or spent the entire token budget on reasoning. |
| `COHERE_API_KEY`, `COHERE_RERANK_MODEL`, `COHERE_MIN_RELEVANCE_SCORE` | No | Reranking for document Q&A. |
| `DATABASE_URL` | For the document library | Neon Postgres; apply `db/migrations` first. |

Never prefix these with `NEXT_PUBLIC_`, never commit `.env.local`, and never paste key values into chat or logs.

### Local development

Put the variables in `.env.local` and restart `npm run dev` after any change.

### Netlify production

In **Site configuration → Environment variables**:

1. Add each variable above that you use. For every secret, set **Scopes** to include **Functions** (API routes run as functions) and **Builds**; set the **Production** deploy context.
2. Remove any `OPENROUTER_MODEL=openrouter/free` left over from older instructions, or replace it with the explicit list above.
3. Trigger a new production deploy; running functions do not pick up changed variables.

Check before relying on production:

- **Function time limit.** An analysis takes up to ~55 seconds by design. Confirm in the Netlify dashboard (and your plan's limits) that synchronous functions for this site may run that long. If the platform stops the function first, the browser receives a platform error page instead of JSON; the workspace then reports the HTTP status and reference ID rather than a parsing error.
- **Quota.** With free tiers, the whole site can run roughly 20 Gemini and 50 OpenRouter analyses per day, and each retry also counts.

## Error categories shown to users

| Category | Meaning | What the user sees |
|---|---|---|
| `quota_exhausted` | A daily quota is used up | Which provider, and when it can be retried (local time) |
| `usage_limit` | Short-term rate limit | Try again in a few minutes |
| `authentication_or_permission` | Key rejected (401/403) | Check server credentials |
| `provider_service_failure` | Provider 5xx / outage | Try again later |
| `timeout` | No response within the budget | Includes the actual limit in seconds |
| `invalid_json`, `json_validation`, `invalid_response` | Output was incomplete or did not match the schema | The result was rejected; retry |
| `configuration` | Key or model setting missing/invalid | Server configuration message |

If every configured provider fails, the API returns one error that names each provider's reason and an `attempts` list (provider, outcome, category, status, symbolic code, reset time). The response includes `Retry-After` when a reset time is known. The client never retries automatically and ignores duplicate submissions while a request is running.

## Diagnostics

Server logs contain only request ID, model ID, durations, HTTP status, error category/stage, symbolic provider codes, `finish_reason`, and token counts. They never contain API keys, authorization headers, prompts, document text, or provider response bodies.

The OpenRouter diagnostics distinguish DNS (`network_dns`), refused connections (`network_refused`), TLS (`network_tls`), runtime network blocks (`network_blocked`), timeouts, and HTTP statuses 400, 401/403, 402, 404, 429, and 5xx. HTTP 402 is reported as payment-required; the app does not buy credits or try a paid model.

If the host requires an authorized proxy, set `HTTP_PROXY`/`HTTPS_PROXY` and `NODE_USE_ENV_PROXY=1` before starting Node. Do not disable TLS verification.

## Provider references

- [OpenRouter free models](https://openrouter.ai/collections/free-models) · [Pricing and limits](https://openrouter.ai/pricing) · [Key status endpoint](https://openrouter.ai/docs/api/api-reference/api-keys/get-current-api-key) · [Structured outputs](https://openrouter.ai/docs/guides/features/structured-outputs)
- [Gemini API rate limits](https://ai.google.dev/gemini-api/docs/rate-limits)

## AI Assistant (production RAG)

The **AI Assistant** page (`/assistant`) uses server-side retrieval and does not require Langflow to be running.

- **Astra DB shared knowledge:** `POST /api/json/v1/{keyspace}/{collection}` with vector search against the existing `clear_notice_documents` collection. The adapter reads `page_content` and `metadata.file_path`; it does not return the stored vector to the app.
- **Uploaded user documents:** retrieved from Neon using the server-issued, HMAC-signed `clearnotice_session` cookie. A session can retrieve only its own uploaded documents.
- **Embeddings:** Google `gemini-embedding-001`, query task `RETRIEVAL_QUERY`, output dimension 3072 to match the existing Astra collection. The collection must keep its current embedding model/dimension pairing; do not change or recreate it.
- **Grounded answers:** OpenRouter free models through the existing document-intelligence pipeline. The app combines retrieved chunks, reranks them when Cohere is configured, validates quotations against the retrieved text (invented or altered quotes are dropped), and reports the sources used.
- **General answers:** questions that are not about a document get **one** AI call: Gemini (`GEMINI_MODEL`, retried once on `GEMINI_FALLBACK_MODEL` after a 503/429/timeout) with the OpenRouter free models as fallback (`lib/ai/assistant-orchestrator.ts`). The retrieved excerpts are passed as optional references `[S1]…[S6]`, marked as untrusted data; the model cites them only when they help, and the server keeps only markers that point at a supplied excerpt. Astra vector search always returns its nearest chunks (measured similarity 0.81–0.90 for both related and unrelated questions), so no similarity threshold is used. If Langflow is fully configured with a publicly reachable URL, it is tried first, capped at 20 s.
- **Document answers** (document questions only): Gemini first, OpenRouter fallback, both with the same JSON contract; a citation is kept only if its quote appears verbatim in the retrieved chunk, and an answer with no verified citation is marked `insufficientEvidence`. Questions about the user's own uploads ("dokumen saya", "yang saya unggah", "my uploaded file") search only that session's uploads in Neon, never the shared knowledge base.

### How a question is routed (`lib/ai/chat-pipeline.ts`)

A question **requires documents** when the client sends `requireDocuments: true` (the "Answer only from documents" checkbox and the document suggestion buttons in the UI) or the text explicitly refers to a document (e.g. "dokumen", "PDF", "pengumuman ini", "yang tertulis", "halaman 3", "this announcement").

| Situation | Response `mode` | What happens |
|---|---|---|
| Document question, evidence found | `documents` | Grounded answer with verbatim-validated citations |
| General question, model cites a supplied excerpt | `documents` | Answer with a `Sumber:` list of the cited excerpts |
| General question, nothing relevant / no document | `general` | AI answer from general knowledge, labelled as such in the UI |
| Document question, nothing found | `no_evidence` | No AI call; `noEvidenceReason` is `no_documents` or `no_relevant_evidence`; `provider: "none"` |
| Document question, evidence insufficient | `documents` | `insufficientEvidence: true`, no general fallback |
| Both Astra and Neon unavailable, general question | `general` | AI answer; `sources` shows both unavailable |
| Both Astra and Neon unavailable, document question | — | HTTP 503 `retrieval_unavailable` |
| Every AI provider fails | — | Error with a fixed, sanitized message and `category` (`timeout` 504, `usage_limit` 429, `quota_exhausted`, `configuration`, `invalid_json`, …) |

The whole request shares a 50 s deadline (Netlify stops functions at 60 s): retrieval at most 12 s, reranking at most 6 s, a grounded answer at most 40 s, and the general path keeps time for the OpenRouter fallback. The browser waits 65 s so it always receives the server's own answer or timeout error.

Conversation history is sent by the browser for the current tab only (max 12 turns, 8,000 characters per turn, 32,000 in total, roles `user`/`assistant` only) and validated on the server; it is not stored server-side.

### Required Netlify environment variables

| Variable | Value / purpose |
|---|---|
| `ASTRA_DB_API_ENDPOINT` | HTTPS Data API endpoint for the existing Astra database |
| `ASTRA_DB_APPLICATION_TOKEN` | Server-only Astra application token with permission to read the collection |
| `ASTRA_DB_KEYSPACE` | `default_keyspace` |
| `ASTRA_DB_COLLECTION` | `clear_notice_documents` |
| `GEMINI_API_KEY` | Existing Google AI key, used for embeddings and announcement analysis |
| `OPENROUTER_API_KEY` | Existing server-only key for free-model answer generation |
| `DATABASE_URL` | Existing Neon connection string for uploaded documents |
| `SESSION_SECRET` | Existing session-signing secret (at least 32 characters) |
| `COHERE_API_KEY` | Optional reranking key |
| `LANGFLOW_BASE_URL`, `LANGFLOW_API_KEY`, `LANGFLOW_FLOW_ID` | Optional. Only if a hosted Langflow flow should answer general questions first; leave unset otherwise |

Minimum for **general chat**: `SESSION_SECRET` plus `GEMINI_API_KEY` and/or `OPENROUTER_API_KEY`. Set `GEMINI_FALLBACK_MODEL` (e.g. `gemini-3.5-flash-lite`) so an overloaded primary model does not push every request to OpenRouter. **Document answers** use the same providers, and the Astra variables + `GEMINI_API_KEY` (embeddings) and/or `DATABASE_URL`.

Set these in Netlify's production environment with Functions scope, then deploy the feature branch through the normal review/deploy workflow. Never use a `NEXT_PUBLIC_` prefix for credentials. Do not paste token values into chat, source files, or logs.

The Astra collection's current record shape is `_id`, `page_content`, `$vector`, `metadata.file_path`, and `$lexical`. Page numbers, chunk indices, and per-user ownership fields were not present in the inspected records, so the adapter does not fabricate them. The shared collection is treated as product knowledge; do not place private user uploads in it without adding an independently verified tenant filter and ingestion workflow.

## Legacy Langflow configuration (optional for the production Assistant)

The old Langflow setup notes below are retained for reference only. The production `/api/chat` route no longer calls the Langflow Run API.\n\n## AI Assistant (Langflow)

The **AI Assistant** page (`/assistant`, ClearNotice Navigator) sends questions to `POST /api/chat`, which calls the Langflow Run API server-side: `POST {LANGFLOW_BASE_URL}/api/v1/run/{LANGFLOW_FLOW_ID}?stream=false` with `input_value`, `input_type: "chat"`, `output_type: "chat"`, and `session_id`. The browser never receives the Langflow key. The answer is read from the flow's Chat Output (`outputs[0].outputs[0].results.message.text`); any other response is reported as an error, never replaced by a generated answer.

- **Variables:** `LANGFLOW_BASE_URL`, `LANGFLOW_API_KEY`, `LANGFLOW_FLOW_ID`, optional `LANGFLOW_TIMEOUT_MS` (default 150 s), and `SESSION_SECRET`.
- **Sessions:** the `clearnotice_session` cookie is server-issued and HMAC-signed; unsigned, forged, or malformed cookies are replaced. The Langflow `session_id` is `cn-<server session>-<conversation>`, so one browser cannot address another's conversation. The same signed session now scopes the document library; cookies issued before this change are not accepted, so earlier library sessions start fresh.
- **Follow-ups:** the flow's prompt has no conversation-memory input, so the server prepends up to six recent turns (each shortened to 600 characters) to the question. The question itself is never shortened.
- **Local only:** `localhost` is unreachable from Netlify. The server refuses a loopback `LANGFLOW_BASE_URL` in production builds unless `LANGFLOW_ALLOW_LOCAL_URL=1` (for a local `next start`). A hosted Langflow URL is required before the assistant can work in production.
- **Knowledge base:** retrieval happens inside the flow (Astra DB collection `clear_notice_documents`, Google `gemini-embedding-001`). Documents uploaded in ClearNotice are stored in Neon and are **not** ingested into Astra, and the flow's Astra search has no per-session filter, so every user searches the same collection.
