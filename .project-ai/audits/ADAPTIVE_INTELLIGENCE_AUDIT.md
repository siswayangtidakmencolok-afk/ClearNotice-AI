# ClearNotice Navigator — Adaptive Intelligence Audit (Phase 0)

- **Date:** 2026-12-02
- **Branch:** `feature/assistant-general-chat` (clean working tree)
- **Commit audited:** `04884b2` (fix: make live AI chat answer reliably with real providers)
- **Scope:** read-only inspection of the repository. No application code, migration, dependency or configuration was changed for this audit.
- **Evidence levels used below:** **[code]** read in source; **[live]** observed against real providers/databases on 2026-12-01/02 (local production build); **[inferred]** follows from code but not exercised live.

---

## 1. Executive summary

The assistant now answers real questions through real providers, keeps short-term context, and grounds document questions with verbatim-validated quotes. It does **not** yet have any of the four target capabilities in a durable form:

| Capability | Current state | Gap size |
|---|---|---|
| A. Persistent memory | Per-tab `sessionStorage` transcript (12 turns), resent on every request; server is stateless | Large — no server-side conversation, user or working memory |
| B. Knowledge intelligence | Astra knowledge base holds two ClearNotice PDFs (a knowledge base and a *prompt pack*); no application documentation; Neon holds per-session uploads | Large — the assistant cannot explain Source Document, Evidence Ledger, Document Library, etc. (0 of 12 retrieved chunks mention them **[live]**) |
| C. Context awareness | Full recent history goes to the LLM, but **retrieval uses only the current message**; the assistant cannot see the active investigation | Medium–large |
| D. Continuous improvement | Nothing: no feedback UI, no storage, no evaluation set beyond unit tests | Large |

Two findings outside the four capabilities are serious enough to fix first (P0):

1. **The Source Document page shows a fabricated issuer for every document** — a hard-coded publisher ("MoECRT (Directorate General of Higher Education)"), an external government-style link, an "Ingested: Apr 15, 2026" date and a "Canonical Text Synchronized" badge, even for the user's own upload (`components/workspace/source-document-page.tsx:106-131`). This contradicts the product's own rule against unverified authenticity claims.
2. **Uploaded-document retrieval will usually find nothing for natural questions** — Neon search uses `websearch_to_tsquery('simple', <whole question>)`, which requires every word (including "apa", "yang", "saja") to appear in one chunk (`lib/documents/store.ts:37-46`) **[inferred]**.

---

## 2. Architecture map

### 2.1 End-to-end flow (as implemented)

```
Browser (/assistant)                         Server (/api/chat, Netlify function, 60 s hard limit)
──────────────────────                       ──────────────────────────────────────────────────────
components/workspace/ai-assistant.tsx        app/api/chat/route.ts
  sessionStorage transcript (≤12 turns)  ──►   resolveSession (signed cookie)       lib/session.ts
  consentToAI, requireDocuments              parseChatRequest (validation)          lib/chat-request.ts
                                               runChatPipeline (50 s deadline)      lib/ai/chat-pipeline.ts
                                                 ├─ Astra vector search (shared KB) lib/ai/astra-rag.ts
                                                 ├─ Neon full-text (session uploads) lib/documents/store.ts
                                                 ├─ Cohere rerank (optional)        lib/documents/rerank.ts
                                                 ├─ general question → 1 LLM call with optional [S#] references
                                                 │    Langflow (if configured) → Gemini (+fallback model) → OpenRouter
                                                 │                                  lib/ai/assistant-orchestrator.ts, gemini-chat.ts
                                                 └─ document question → grounded JSON answer
                                                      Gemini → OpenRouter, verbatim quote validation
                                                                                    lib/ai/document-intelligence.ts, lib/documents/evidence.ts
  renders answer + basis label   ◄──────────  JSON {mode, answer, citations, provider, modelId, sources}

Browser (/, /analysis-brief, /source-document, /evidence-ledger)  — SEPARATE SYSTEM
  components/workspace/announcement-provider.tsx
  localStorage "clearnotice_investigation_state_v2"  ──► /api/extract, /api/analyze (Gemini → OpenRouter, lib/ai/orchestrator.ts)
  The AI Assistant never sees this state.

Browser (/documents)
  components/workspace/document-library.tsx ──► /api/extract → /api/documents (POST/GET) → Neon
```

### 2.2 Component table

| # | Component | Files | Current implementation | Works? | Weaknesses | Recommendation |
|---|---|---|---|---|---|---|
| 1 | Chat input & rendering | `components/workspace/ai-assistant.tsx`, `lib/assistant-client.ts` | Textarea, suggestions, "answer only from documents" checkbox, basis label per answer, retry on failure; transcript in `sessionStorage` | Yes **[live]** | Transcript lost when the tab closes; citations are only embedded in answer text (no structured rendering); no feedback controls; no memory controls | Render `citations` structurally; add feedback and memory controls; load server-side conversation |
| 2 | Chat API & orchestration | `app/api/chat/route.ts`, `lib/ai/chat-pipeline.ts`, `lib/ai/request-deadline.ts` | Session → validation → retrieval (12 s cap) → rerank (6 s) → general or grounded path, one 50 s deadline | Yes **[live]** | Intent is a keyword regex (`DOCUMENT_REFERENCE`, `OWN_UPLOAD_REFERENCE`); retrieval query = current message only; no app-level rate limiting | Add context resolution before retrieval; add intent classification with fallbacks; rate limit |
| 3 | Provider selection & fallback | `lib/ai/assistant-orchestrator.ts`, `lib/ai/gemini-chat.ts`, `lib/ai/openrouter-provider.ts`, `lib/ai/openai-compatible-client.ts`, `lib/ai/langflow-client.ts` | Langflow (only if configured) → Gemini `GEMINI_MODEL`, retry on `GEMINI_FALLBACK_MODEL` after 503/429/timeout → OpenRouter free models; actual responding model reported | Yes **[live]** (`gemini-3.8-flash` 503/429; `gemini-3.5-flash-lite` answered) | Free quotas (Gemini 429, OpenRouter upstream 429) **[live]**; `fallbackUsed` is true whenever Langflow is merely configured | Keep; record provider/model per stored message; fix `fallbackUsed` semantics |
| 4 | Conversation history | client `sessionStorage` (`clearnotice_navigator_conversation_v1`); server validates ≤12 turns, ≤8 000 chars/turn, ≤32 000 total | Per tab, resent each request | Yes, short-term only **[live]** | Not persistent; no summarisation; `conversationId` is only used to derive a Langflow session id; client controls history (can be edited) | Persist conversations/messages in Neon, keyed by verified session; server becomes source of truth |
| 5 | User/session identity | `lib/session.ts` | Anonymous HMAC-signed cookie `clearnotice_session` (30 days, HttpOnly, SameSite=Strict, Secure in prod); `SESSION_SECRET` required in prod | Yes **[code, tests]** | No user accounts: "user memory" can only be per browser cookie; clearing cookies loses everything; no cross-device | Scope all new data to the signed session id; document the limitation; design tables so a future `user_id` can be added |
| 6 | Document ingestion | `components/workspace/document-library.tsx`, `app/api/extract/route.ts`, `lib/documents/extraction-service.ts`, `pdf-paragraphs.ts`, `chunk.ts`, `app/api/documents/route.ts`, `store.ts` | Extract text in `/api/extract` → client posts text to `/api/documents` → chunk → insert document row, then chunk batches | Yes for the happy path **[code]** | Inserts are **not in a transaction**: a failure after the document row leaves a document with zero/partial chunks (the "uploaded but not indexed" state exists but is undetectable); no processing status column; **no delete endpoint**; no rate limit | Wrap in a transaction or add `status`; add `DELETE /api/documents/:id` |
| 7 | Knowledge-base ingestion | External (Langflow flow, not in repo) → Astra `clear_notice_documents` | Records `_id, page_content, $vector (3072), metadata.file_path`; populated outside this app | Retrieval works **[live]** | Content = `ClearNotice_AI_RAG_Knowledge_Base_ID.pdf` and `ClearNotice_AI_Langflow_RAG_Prompt_Pack.pdf` **[live]**; the prompt pack (instructions) is retrievable as "evidence"; no application documentation; ingestion is not reproducible from the repo; no tenant filter | Remove the prompt pack from the collection (owner action); add version-controlled app knowledge in the repo (see §6) |
| 8 | Retrieval & ranking | `lib/ai/astra-rag.ts`, `lib/documents/store.ts`, `lib/documents/rerank.ts` | Astra: Gemini embedding + vector `find` (12 results, always non-empty). Neon: `websearch_to_tsquery('simple', question)`, `ts_rank`. Cohere rerank optional (not configured locally) | Astra yes **[live]**; Neon works only when every term matches **[inferred]** | Astra similarity cannot separate relevant from unrelated (0.81–0.90 for both) **[live]**; Neon AND-of-all-words with no stemming/stopwords; no query rewriting from history; no dedup across sources | Neon: OR-based tsquery with stopword removal + ranking; resolve follow-ups into a standalone query before retrieval |
| 9 | Citation generation & validation | `lib/documents/evidence.ts`, `lib/ai/document-intelligence.ts`, `lib/ai/chat-pipeline.ts` | Grounded path: quote must be verbatim in the cited chunk, else dropped; uncited → `insufficientEvidence`. General path: `[S#]` markers kept only if they point at a supplied excerpt | Yes **[live + tests]** | `[S#]` citations validate the id, not the content (the model may cite loosely); citations are shown as text only | Keep; show structured source cards; label `[S#]` answers as "references", not "verified evidence" |
| 10 | Database | `db/migrations/0001_document_library.sql` | Two tables: `clearnotice_documents`, `clearnotice_document_chunks` (generated `tsvector`, GIN index), both carry `session_id` | Yes | No migration runner or down-migrations; no conversation, memory or feedback tables; `session_id` not FK-able (no sessions table) | Add numbered up/down migrations; see §5 |
| 11 | Production dependencies | `.env.example`, `docs/AI-PROVIDER-SETUP.md`, `.nvmrc` (24), no `netlify.toml` | Netlify auto-detected Next 16 adapter; `maxDuration = 60`, 50 s internal deadline | Not verified on Netlify for the current commit | Netlify env not visible from here; `GEMINI_FALLBACK_MODEL` must be added there | Deployment checklist (deliverable 12) |

### 2.3 Explicit answers requested by the brief

- **Are Astra and Neon one retrieval system?** No. They are independent stores that are combined only inside `runChatPipeline`:
  - Astra is a shared, global knowledge base populated outside this app. It has no per-user filter and stores vectors.
  - Neon holds per-session uploads, searched with full text (no vectors).
  - Uploaded documents are never sent to Astra, and Astra content is never written to Neon.
  - `/api/documents/ask` uses Neon only.
- **Does the chat call the document Q&A endpoint?** No. `/api/chat` does not call `/api/documents/ask` over HTTP. It imports the same functions (`retrieveChunks`, `rerankChunks`, `answerFromDocuments`) directly.
  - The two routes now differ. `/api/documents/ask` is OpenRouter-only, needs `consentToOpenRouter`, takes `documentIds`, and returns 404 when nothing matches.
  - `/api/chat` is Gemini→OpenRouter and has no document selection.
- **Does the assistant know the active investigation?** No. The announcement workspace (Source Document, Evidence Ledger, Analysis Brief) keeps its state in browser `localStorage` and never sends it to `/api/chat`. So "Saya ingin menganalisis beasiswa ini" cannot be resolved today.

---

## 3. Confirmed bugs and defects

| ID | Severity | Finding | Evidence |
|---|---|---|---|
| BUG-1 | High (integrity) | The Source Document header always shows a hard-coded issuer, an external link `https://moecrt.go.id/nsig-2026`, "Ingested: Apr 15, 2026", a "CIRCULAR // 0418-E2" tag and a pulsing "Canonical Text Synchronized" badge, for real user uploads too. The fallback title is the NSIG sample. | `components/workspace/source-document-page.tsx:106-131` **[code]** |
| BUG-2 | High (retrieval) | Neon search ANDs every word of the question (`websearch_to_tsquery('simple', …)`, no stopwords, no stemming), so natural questions about uploaded documents rarely match. | `lib/documents/store.ts:40-45` **[inferred]** — recommend a live check with one uploaded document before fixing |
| BUG-3 | Medium (data) | Document save is not atomic: a document row can exist without chunks, so the document is listed but never retrievable. | `lib/documents/store.ts:15-27` **[code]** |
| BUG-4 | Medium (context) | Retrieval for follow-ups uses only the current message ("Apa saja syaratnya?" retrieves on those words alone), although the LLM receives the history. | `lib/ai/chat-pipeline.ts` (`retrieveAstra(input.message)`, `retrieveNeon(input.message)`) **[code]** |
| BUG-5 | Medium (knowledge) | The shared knowledge base contains the Langflow prompt pack, so internal instructions are retrieved and quoted as "evidence" ("Jika jawaban tidak ada dalam konteks, katakan …"). | **[live]** 2026-12-01 Test 4 citation |
| BUG-6 | Medium (knowledge) | The assistant cannot explain ClearNotice features: no knowledge source covers Source Document, Evidence Ledger, Document Library or Onboarding (0 of 12 chunks mention them). | **[live]** Astra probe 2026-12-02 |
| BUG-7 | Low (UI integrity) | "Statutory Legal Intelligence" badge with a shield icon on Analysis Brief, and "Verified Canonical Simulation" on the workspace, imply verification that does not happen. | `components/workspace/analysis-brief.tsx:93-95`, `announcement-workspace.tsx:115` **[code]**; needs product review |
| BUG-8 | Low | `fallbackUsed` is reported as true whenever Langflow is configured, even if Langflow was never reachable. | `lib/ai/chat-pipeline.ts` `general()` **[code]** |
| BUG-9 | Low (maintenance) | Dead, duplicated code: `lib/ai/assistant-context.ts`, `astra-retrieval.ts`, `embeddings.ts` are only imported by each other (superseded by `astra-rag.ts` + `chat-pipeline.ts`). | grep of imports **[code]** |
| BUG-10 | Low | Keyword intent detection can misroute document questions that name no document word, and general questions containing "file"/"PDF". | `chat-pipeline.ts` regexes **[code, tests]** |

---

## 4. Missing capabilities (mapped to the brief)

### A. Persistent memory
- **Conversation memory:** missing. History lives in the client and is sent back by the client, so the server cannot trust it or continue it on another tab or after a reload. There is no summarisation and no token budget beyond the 12-turn / 32 000-character caps.
- **User memory:** missing. There are no preferences, no stored "current task", and no inspect/correct/delete controls.
- **Working memory:** missing. The active investigation exists only in `localStorage` (`announcement-provider.tsx`), outside the assistant's reach. The analysis result (`PrototypeAnalysis`: overview, eligibility, requirements, dates, unknowns, evidence) is exactly the "active document" context the brief describes.

### B. Knowledge intelligence
- There is no version-controlled application knowledge. The README, `DESIGN.md` and `docs/` describe providers and design, not user workflows.
- The source hierarchy (documents > shared KB > app docs > conversation > general) is not implemented. Every excerpt is offered at the same level.
- Only part of the required set of retrieval states can be told apart:
  - Distinguished: "no documents", "no relevant evidence", "retrieval unavailable", "evidence found".
  - Not distinguished: "uploaded but not processed" and "processed but not indexed". There is no status column, and see BUG-3.

### C. Context awareness
- No standalone-query rewriting before retrieval (BUG-4).
- No intent taxonomy beyond the general/document regexes.
- No awareness of the active investigation.
- No conversation boundary or expiry, other than "Clear conversation" and the tab lifetime.

### D. Continuous improvement
- No feedback UI, API, table, error classification, review workflow or evaluation dataset.
- No prompt versioning: the prompts are string constants in `chat-pipeline.ts` and `document-intelligence.ts`.

---

## 5. Database findings

- **Engine:** Neon PostgreSQL over the HTTP driver (`@neondatabase/serverless`, `neon()` tagged template), one query per call.
  - Multi-statement transactions need `sql.transaction([...])`, which the driver supports.
  - The current code does not use transactions.
- **Migrations:** one forward-only SQL file, applied manually. There is no runner, no down migration and no version table.
- **Ownership model:** a `session_id uuid` column on every row, compared with the verified cookie session in each query. This is good. Keep this pattern for all new tables.
- **Proposed new tables** (logical design, for approval). All are session-scoped and cascade-delete by conversation:
  - `clearnotice_conversations (id uuid pk, session_id uuid, title text, summary text, summary_through_message int, active_context jsonb, created_at, updated_at, expires_at)`
    - `active_context` is the working memory: active document ids, the analysis subject, open questions.
  - `clearnotice_messages (id uuid pk, conversation_id fk cascade, session_id uuid, seq int, role text check in ('user','assistant'), content text, mode text, provider text, model_id text, prompt_version text, sources jsonb, created_at)`
    - Unique index on `(conversation_id, seq)`.
  - `clearnotice_user_memories (id uuid pk, session_id uuid, kind text check in ('preference','task','fact'), content text check length ≤ 500, origin text check in ('user_stated','user_approved'), created_at, expires_at, deleted_at)`
    - Only explicit user statements or user-approved suggestions are stored. AI inferences are never stored as facts.
  - `clearnotice_feedback (id uuid pk, session_id uuid, conversation_id, message_id fk, category text check, correction text check length ≤ 2000, error_class text null, retrieval jsonb, provider text, model_id text, prompt_version text, review_status text default 'pending', created_at)`
  - `clearnotice_eval_cases`: these should **live in the repo**, not the database (see §8). Approved feedback is exported into `tests/eval/*.json` through a reviewed pull request.
  - Optional: `status text default 'ready'` on `clearnotice_documents` (`processing` | `ready` | `failed`), to report "uploaded but not indexed" truthfully.
- **Retention (proposal):**
  - Conversations: 30 days after the last activity, matching the cookie lifetime.
  - User memories: until deleted, or 90 days.
  - Feedback: 180 days.
  - Enforced by `expires_at` filters on read and a manual SQL cleanup script. There is no cron on Netlify without extra configuration.
- **Rollback:** each migration ships an `NNNN_down.sql` that drops only the new objects. Existing tables are never altered destructively, so adding a column with a default is reversible.

---

## 6. Knowledge intelligence — recommended approach

- Create `.project-ai/knowledge/*.md` as the **verified application knowledge**. It should be written from the code and cover:
  - features and navigation (the seven nav items in `workspace-shell.tsx:25-31`);
  - workflows (new investigation, extract, analyze, ledger, library, assistant);
  - data sources, limitations, troubleshooting, FAQ and glossary (Source Document vs Evidence Ledger, and so on).
- **Serve it from the repo, not Astra.**
  - Bundle the files at build time and select sections by keyword/heading score: a small, deterministic search with no extra service and no embedding cost.
  - Shared knowledge in Astra is populated outside the repo. Re-ingesting it is an owner action and is not required for this.
- **Source hierarchy in prompts:** label every excerpt with its tier, `[DOC-n]` uploads, `[KB-n]` shared knowledge base, `[APP-n]` application knowledge. The instruction states the priority and asks the model to surface conflicts instead of choosing silently.
- **Owner action:** remove `ClearNotice_AI_Langflow_RAG_Prompt_Pack.pdf` from the Astra collection (BUG-5). The app cannot do this safely; there is no Astra write path in the repo.

---

## 7. Security risks

| Risk | Current state | Recommendation |
|---|---|---|
| Cost/quota abuse | No application rate limit on `/api/chat`, `/api/analyze`, `/api/documents`, `/api/extract`; free provider quotas are small **[live 429s]** | Per-session and per-IP token bucket. In-memory is per function instance only on Netlify, so a Neon-backed counter table is the reliable option. |
| Prompt injection via documents | Excerpts are marked "untrusted data" in the general and grounded prompts; quotes validated verbatim | Keep; apply the same wrapper to memories and app knowledge; never place user memory text in the system role unescaped |
| Cross-session access | All Neon queries filter by verified session id; Astra is shared by design | Same pattern for all new tables; tests per endpoint |
| Client-controlled history | Server trusts client-sent history (validated for shape only) | Server-side conversation storage makes the server the source of truth |
| Sensitive data in memory | n/a yet | Deny-list patterns (keys, passwords, NIK/ID numbers, card numbers) before saving memory; explicit consent; user delete |
| Error detail leakage | `/api/chat` uses fixed messages; `/api/documents/ask` returns `error.message` of provider errors (internally composed, low risk) | Align `/api/documents/ask` with the fixed-message approach |
| Fabricated authority in UI | BUG-1, BUG-7 | Remove or condition on demo mode |
| Secrets | Keys server-only; Sentry scrubbing; diagnostics gated | No change |

---

## 8. Continuous improvement — recommended design

- **Flow:** feedback buttons on each assistant message (helpful / not helpful + category + optional correction) → `POST /api/chat/feedback`.
  - The handler stores the feedback row with its provider/model/prompt version and retrieval metadata (source ids only, no document text).
- **Error classification:** first a rule-based mapping from category and metadata, for example "incorrect citation" → `CITATION_FAILURE` and an empty retrieval → `RETRIEVAL_FAILURE`. A human reviewer can override it.
- **Review:** no admin UI exists and there are no user accounts, so review is **offline**:
  1. A script exports pending feedback.
  2. A reviewer turns approved items into `tests/eval/cases/*.json` (input, conversation, expected properties such as "mode=general", "must cite DOC", "must mention X") through a pull request.
  3. `npm test` runs these against a mocked pipeline.
  4. An opt-in `npm run eval:live` runs them against real providers.
- **Guardrails:** feedback never changes prompts, memories or shared knowledge automatically. Prompts get a `PROMPT_VERSION` constant, recorded with every message.

---

## 9. API dependencies (existing)

| Route | Method | Uses | Notes |
|---|---|---|---|
| `/api/chat` | POST | Astra, Gemini embedding, Neon, Cohere (opt.), Langflow (opt.), Gemini, OpenRouter | 50 s deadline; signed session |
| `/api/analyze` | POST | Gemini → OpenRouter (`lib/ai/orchestrator.ts`) | Announcement analysis; result kept client-side |
| `/api/extract` | POST | pdfjs, mammoth, tesseract | Text extraction |
| `/api/documents` | GET, POST | Neon | List / save; no DELETE |
| `/api/documents/ask` | POST | Neon, Cohere, OpenRouter | Separate from chat; OpenRouter-only |
| `/api/documents/compare` | POST | Neon, OpenRouter | Multi-document comparison |
| `/api/sentry-example-api` | GET | Sentry | Sample route that throws; should not ship |

**Proposed additions**, extending `/api/chat` rather than duplicating it:
- `GET /api/chat/conversations/:id`: load the transcript.
- `POST /api/chat/feedback`.
- `GET`, `POST` and `DELETE /api/chat/memory`: list, save and delete approved memories.
- `DELETE /api/documents/:id`.
- `/api/chat` accepts an optional `investigation` context object: the active analysis summary sent from `localStorage`, validated and size-capped.

---

## 10. Recommended implementation order

**P0 — Reliability and integrity** (small, independent, low risk)
1. BUG-1/BUG-7: show issuer, link, date and "synchronized" badges only for the demo sample. Otherwise show the real file name and "Not verified".
2. BUG-2: Neon retrieval with an OR-based tsquery and stopword removal, keeping `ts_rank` ordering and the session filter. Verify live with one uploaded document.
3. BUG-3: atomic document save (`sql.transaction`).
4. BUG-4: standalone query for retrieval, built deterministically from the last user turn and the current message when the message is short or a follow-up. An LLM rewrite is optional later.
5. Versioned system prompt module (`lib/ai/prompts.ts` with `PROMPT_VERSION`). Fix BUG-8 and remove the dead code in BUG-9.
6. Owner action: remove the prompt pack from Astra (BUG-5).

**P1 — Intelligence**
7. Application knowledge in `.project-ai/knowledge/` and a server-side section retriever (BUG-6), with tiered source labels.
8. Working memory: pass the active investigation summary from the workspace into `/api/chat`, so "beasiswa ini" and "Saya kesulitan" resolve.
9. Server-side conversation persistence (migration 0002), loading and continuation, and rolling summarisation over a token budget.
10. Intent classification: deterministic rules first, used as hints rather than hard gates.

**P2 — Learning**
11. Feedback UI and API, plus migration 0003. Rule-based error classification.
12. Offline review → `tests/eval/` cases → regression run in `npm test`, plus opt-in live eval.
13. User memory (preferences, current task) with explicit approval, plus inspect/delete UI. Consent and retention text.

**P3 — Optimisation**
14. Memory relevance ranking, context compression, retrieval tuning (hybrid scoring), and evaluation reporting.

Each step is its own commit with tests; migrations are applied manually and are reversible.

---

## 11. Test plan

| Area | Automated (mocked, `npm test`) | Live (opt-in, real providers) |
|---|---|---|
| Integrity | Source Document header shows no issuer/date/badge for non-demo uploads | Manual UI check |
| Neon retrieval | tsquery builder: stopwords removed, OR semantics, injection-safe; session filter preserved | Upload one PDF; ask a natural question; expect evidence |
| Context | Follow-up rewrite ("Apa saja syaratnya?" after a scholarship turn); topic change resets; ambiguity → clarification | The 4-turn ML script plus a scholarship script |
| Working memory | Investigation context validated, size-capped and used in the prompt; absent → no effect | "Saya kesulitan" with an active analysis |
| Conversation memory | Persist/load; ownership (other session → 404); summary when over budget; provider failure does not write a corrupt assistant turn | Reload page → transcript restored |
| User memory | Save only approved memories; deny-list rejects secrets; expiry; delete; isolation | — |
| Knowledge | App questions pick the right sections; tier labels; no undocumented features | "Apa beda Source Document dan Evidence Ledger?" |
| Feedback | Validation, ownership, classification, pending items never used in prompts | — |
| Regression | `tests/eval/cases/*.json` run in CI | `npm run eval:live` |
| Existing | All 110 current tests stay green; tsc, lint (baseline: 1 pre-existing error in `announcement-provider.tsx:75`), build, `git diff --check` | — |

---

## 12. Files expected to change (P0–P2)

- **Modify:**
  - Components: `components/workspace/source-document-page.tsx`, `analysis-brief.tsx`, `announcement-workspace.tsx` (badges), `components/workspace/ai-assistant.tsx`, `lib/assistant-client.ts`
  - Library: `lib/documents/store.ts`, `lib/ai/chat-pipeline.ts`, `lib/chat-request.ts`, `lib/ai/document-intelligence.ts` (prompt import)
  - API: `app/api/chat/route.ts`, `app/api/documents/route.ts`
  - Config and docs: `.env.example`, `docs/AI-PROVIDER-SETUP.md`
- **Add:**
  - Library: `lib/ai/prompts.ts`, `lib/ai/context-resolver.ts`, `lib/ai/app-knowledge.ts`, `lib/ai/intent.ts`, `lib/conversations/store.ts`, `lib/memory/store.ts`, `lib/feedback/store.ts`
  - API: `app/api/chat/conversations/[id]/route.ts`, `app/api/chat/feedback/route.ts`, `app/api/chat/memory/route.ts`, `app/api/documents/[id]/route.ts`
  - Migrations: `db/migrations/0002_conversations.sql` (+ down), `0003_feedback_memory.sql` (+ down)
  - Knowledge, tests and audits: `.project-ai/knowledge/*.md`, `tests/eval/cases/*.json`, new test files, `.project-ai/audits/*`
- **Remove (after confirmation):** `lib/ai/assistant-context.ts`, `lib/ai/astra-retrieval.ts`, `lib/ai/embeddings.ts`, which are unused.

---

## 13. Decisions needed before implementation

1. **Identity:** there are no user accounts. Is per-browser (signed cookie) scope acceptable for "user memory"? The alternative, adding authentication, is a much larger change.
2. **Storage consent and retention:** is storing conversation text in Neon acceptable, with the retention proposed in §5? Should it be opt-in, so that consent is asked before the first saved conversation?
3. **Workspace → assistant context:** may the assistant receive the active announcement analysis (subject, requirements, dates, unknowns; about 4 KB), sent from the browser with each question?
4. **UI integrity fix (BUG-1/BUG-7):** may the hard-coded issuer/link/date/badges be shown only for the demo sample?
5. **Knowledge base:** will the owner remove the prompt-pack PDF from Astra? Should app knowledge live in the repo, as recommended, or also be ingested into Astra?
6. **Scope of the first implementation round:** P0 only, or P0 + P1?
