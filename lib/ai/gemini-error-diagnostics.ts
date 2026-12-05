/**
 * Safe diagnostics from a Gemini / Vertex AI error, for server logs only (never returned to the browser).
 *
 * The @google/genai SDK puts Google's error body into ApiError.message as JSON:
 * { "error": { "code": 400, "message": "...", "status": "INVALID_ARGUMENT", "details": [{ "fieldViolations": [...] }] } },
 * or the raw response text when the body is not JSON.
 *
 * Only metadata is kept:
 * - Google's status code ("INVALID_ARGUMENT") and field paths ("generation_config.thinking_config"), when they
 *   consist of identifier characters only;
 * - Google's message and violation descriptions, after removing credentials (API keys, bearer/OAuth tokens,
 *   JWTs, long opaque strings), every quoted value of 24 or more characters, and every run of 4 or more
 *   words that also appears in the request content (the document and the prompt, passed in `avoid`);
 * - for a body that is not JSON, only that fact and its length: such text is never logged.
 */
export type GeminiErrorDiagnostics = {
  providerMessage?: string;
  providerStatusText?: string;
  fieldViolations?: Array<{ field: string; description: string }>;
  /** Set when the error body was not JSON (for example an HTML page): its length only. */
  nonJsonBodyChars?: number;
};

const MESSAGE_MAX = 300;
const DESCRIPTION_MAX = 200;
const VIOLATIONS_MAX = 5;
/** A run of this many words found in the request content is treated as an echo and removed. */
const ECHO_WORDS = 4;
const REDACTED = "[redacted]";

const wordsOf = (text: string) => text.toLowerCase().normalize("NFKC").match(/[\p{L}\p{N}]+/gu) ?? [];

/** Word sequences of the request content, for echo detection. */
function echoIndex(avoid: string[]) {
  const sequences = new Set<string>();
  for (const text of avoid) {
    const words = wordsOf(text);
    for (let index = 0; index + ECHO_WORDS <= words.length; index += 1) sequences.add(words.slice(index, index + ECHO_WORDS).join(" "));
  }
  return sequences;
}

/** Removes every run of ECHO_WORDS or more words of `text` that also occurs in the request content. */
function removeEchoes(text: string, sequences: Set<string>) {
  if (!sequences.size) return text;
  const tokens = [...text.matchAll(/[\p{L}\p{N}]+/gu)].map((match) => ({ word: match[0].toLowerCase().normalize("NFKC"), start: match.index!, end: match.index! + match[0].length }));
  const echoed = new Array(tokens.length).fill(false);
  for (let index = 0; index + ECHO_WORDS <= tokens.length; index += 1) {
    if (sequences.has(tokens.slice(index, index + ECHO_WORDS).map((token) => token.word).join(" "))) for (let k = index; k < index + ECHO_WORDS; k += 1) echoed[k] = true;
  }
  let result = "";
  let cursor = 0;
  for (let index = 0; index < tokens.length; index += 1) {
    if (!echoed[index]) continue;
    let last = index;
    while (last + 1 < tokens.length && echoed[last + 1]) last += 1;
    result += `${text.slice(cursor, tokens[index].start)}${REDACTED}`;
    cursor = tokens[last].end;
    index = last;
  }
  return result + text.slice(cursor);
}

/** Removes credentials, long quoted values and markup, collapses whitespace, and shortens. */
export function sanitizeProviderText(text: string, max = MESSAGE_MAX, avoid: string[] = []): string {
  const cleaned = removeEchoes(text, echoIndex(avoid))
    .replace(/<[^>]{0,200}>/g, " ")
    .replace(/\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}(?:\.[A-Za-z0-9_-]*)?/g, REDACTED)
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, REDACTED)
    .replace(/\bya29\.[0-9A-Za-z_.-]+/g, REDACTED)
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, `$1 ${REDACTED}`)
    .replace(/\b(key|api[_-]?key|access_token|refresh_token|id_token|token|client_secret|private_key|password|x-goog-api-key)(["']?\s*[:=]\s*["']?)[^\s&"',}]+/gi, `$1$2${REDACTED}`)
    .replace(/-----BEGIN[\s\S]*?(-----END[^-]*-----|$)/g, REDACTED)
    // Long opaque strings (keys, tokens, hashes) that the patterns above did not name.
    .replace(/[A-Za-z0-9_+/=-]{32,}/g, REDACTED)
    // Quoted values may echo request content.
    .replace(/"[^"]{24,}"/g, `"${REDACTED}"`)
    .replace(/'[^']{24,}'/g, `'${REDACTED}'`)
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > max ? `${cleaned.slice(0, max - 1)}…` : cleaned;
}

const SAFE_IDENTIFIER = /^[A-Za-z0-9_.[\]-]{1,120}$/;

export function geminiErrorDiagnostics(error: unknown, avoid: string[] = []): GeminiErrorDiagnostics {
  if (!(error instanceof Error) || !error.message) return {};
  const raw = error.message;
  const start = raw.indexOf("{");
  let body: unknown;
  try {
    body = start >= 0 ? JSON.parse(raw.slice(start)) : undefined;
  } catch {
    body = undefined;
  }
  const payload = body && typeof body === "object" && "error" in body && (body as { error?: unknown }).error && typeof (body as { error: unknown }).error === "object"
    ? (body as { error: Record<string, unknown> }).error
    : undefined;
  if (!payload) return { nonJsonBodyChars: raw.length };
  const result: GeminiErrorDiagnostics = {};
  if (typeof payload.message === "string") result.providerMessage = sanitizeProviderText(payload.message, MESSAGE_MAX, avoid);
  if (typeof payload.status === "string" && /^[A-Z][A-Z0-9_]{1,63}$/.test(payload.status)) result.providerStatusText = payload.status;
  const details = Array.isArray(payload.details) ? payload.details : [];
  const violations = details
    .flatMap((detail) => (detail && typeof detail === "object" && Array.isArray((detail as { fieldViolations?: unknown }).fieldViolations) ? (detail as { fieldViolations: unknown[] }).fieldViolations : []))
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
    .slice(0, VIOLATIONS_MAX)
    .map((item) => ({
      field: typeof item.field === "string" && SAFE_IDENTIFIER.test(item.field) ? item.field : REDACTED,
      description: sanitizeProviderText(typeof item.description === "string" ? item.description : "", DESCRIPTION_MAX, avoid),
    }));
  if (violations.length) result.fieldViolations = violations;
  return result;
}
