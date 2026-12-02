# ClearNotice application knowledge

Navigator's verified description of ClearNotice lives in `lib/knowledge/app-knowledge.ts`
(version `APP_KNOWLEDGE_VERSION`). It is TypeScript so it ships with the serverless function.

Each section was checked against the code on 2026-12-02:

| Section | Verified against |
|---|---|
| Purpose, Workspace, New Investigation | `components/workspace/announcement-provider.tsx` (`startNewInvestigation`, localStorage key), `announcement-workspace.tsx`, `app/api/analyze` |
| Analysis Brief | `components/workspace/analysis-brief.tsx`, `lib/analysis-schema.ts`, `components/workspace/types.ts` |
| Source Document | `components/workspace/source-document-page.tsx` (annotated/clean modes, in-document search; demo-only issuer metadata) |
| Evidence Ledger | `components/workspace/evidence-ledger.tsx`, `evidence-audit-dialog.tsx` |
| Document Library | `components/workspace/document-library.tsx`, `app/api/documents/*`, `lib/documents/store.ts` |
| AI Assistant | `components/workspace/ai-assistant.tsx`, `app/api/chat/route.ts`, `lib/ai/chat-pipeline.ts` |
| Onboarding Guide | `app/welcome`, `app/how-it-works`, `app/ready-to-begin`, `app/sample-analysis` |
| Upload and extraction | `app/api/extract/route.ts` (PDF/DOCX/TXT; no OCR for scanned PDFs) |

Rules: describe only implemented behaviour; update the section and bump `APP_KNOWLEDGE_VERSION`
when the feature changes. The Astra prompt-pack PDF is not application knowledge and is filtered
out of retrieval (`INTERNAL_KB_FILE` in `lib/ai/chat-pipeline.ts`).
