# Navigator regression cases

Every file in `cases/` is a reviewed mistake (from a live test or a brief example) turned into a test.
`npm test` runs them through the real chat pipeline with mocked retrieval and providers
(`tests/eval.test.mjs`).

## Adding a case

1. Reproduce the mistake and write the case below, with only the expectations that capture it.
2. Fix the cause (prompt in `lib/ai/prompts.ts` — bump `PROMPT_VERSION`; context in
   `lib/ai/context-resolver.ts`; retrieval; knowledge in `lib/knowledge/app-knowledge.ts`).
3. Run `npm test`. The dataset test fails while any expectation still contains `TODO`.

## Case format

```json
{
  "id": "short-kebab-id",
  "description": "What went wrong and what must happen instead",
  "source": { "origin": "feedback <id> | live test <date>", "errorClass": "CONTEXT_FAILURE" },
  "input": {
    "message": "user message",
    "history": [{ "role": "user", "text": "..." }],
    "investigation": null,
    "astra": [{ "id": "astra:1", "name": "file.pdf", "text": "passage" }],
    "neon": [],
    "library": { "documents": 0, "indexed": 0 }
  },
  "expect": {
    "mode": "general | documents | no_evidence | clarification",
    "intent": "FOLLOW_UP|GENERAL_CHAT",
    "noEvidenceReason": "no_documents",
    "providerCalled": true,
    "groundedCalled": false,
    "astraCalled": false,
    "followUp": true,
    "usedInvestigation": true,
    "historyTurnsSent": 2,
    "retrievalQueryIncludes": ["text"],
    "systemIncludes": ["text"],
    "systemExcludes": ["text"]
  }
}
```

All `expect` keys are optional; use only those that capture the mistake.
