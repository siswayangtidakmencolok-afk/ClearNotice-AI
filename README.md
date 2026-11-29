# ClearNotice AI

ClearNotice turns announcement text into a structured brief with source-linked findings. Live analysis uses Google Gemini first and OpenRouter free models as the fallback. The workspace sends source text only after the user gives explicit consent. The separate fictional sample is labeled and uses local keyword rules; it is not a live provider result.

## Current capabilities

- Analyze pasted announcements up to 120,000 characters after AI-processing consent.
- Extract PDF, DOCX, and TXT documents on the server before analysis; raw uploads are not sent to an AI provider.
- Validate the provider's JSON against the ClearNotice Zod schema and discard quotations that are not found in the source text.
- Show the provider and actual model used, including when the OpenRouter fallback answered.
- Ask questions across saved documents and compare multiple notices, with source citations checked against retrieved text.
- Keep source text and analysis in page-session memory. There is no audit history or independent fact checking.

## Configure AI providers

1. Copy `.env.example` to `.env.local` and add `GEMINI_API_KEY` and/or `OPENROUTER_API_KEY` without sharing the keys or committing the file.
2. Leave `OPENROUTER_MODEL` unset to use the tested free-model default. If you set it, it replaces that default: use up to 3 comma-separated `:free` model IDs, not `openrouter/free`.
3. Restart the dev server after changing environment variables.

Free tiers have small, site-wide daily quotas (observed: 20 Gemini and 50 OpenRouter requests per day). Ask Your Documents and Multi-Document Investigation use OpenRouter only. No paid model or credit-purchase path is enabled. See [the provider setup guide](docs/AI-PROVIDER-SETUP.md) for Netlify variables, quotas, time limits, and troubleshooting.

Document question and comparison requests also use Cohere reranking only if `COHERE_API_KEY` is configured. The consent notice explains that Cohere may receive the question and retrieved passages for this step.

## Run locally

From PowerShell in the project directory:

```powershell
npm run dev
```

Open `http://localhost:3000`.

If your network requires an authorized HTTP proxy, configure `HTTP_PROXY`/`HTTPS_PROXY` and set `NODE_USE_ENV_PROXY=1` before starting Node. Do not disable TLS certificate verification.

## Checks

- `npm run lint`
- `npx tsc --noEmit`
- `npm test`
- `npm run build`

`.nvmrc` selects Node.js 24. The PDF parser is externalized for Next.js so its worker module resolves at runtime; confirm the deployment adapter packages the PDF.js worker correctly before deploying.
