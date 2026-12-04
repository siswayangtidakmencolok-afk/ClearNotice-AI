/** One identifier per analysis run, sent with each part and the merge request so logs can be correlated. */
const RUN_ID = /^[0-9a-z-]{8,64}$/i;

/** The run identifier from a request body when it is well formed; otherwise undefined (never echoed raw). */
export function analysisRunId(value: unknown): string | undefined {
  return typeof value === "string" && RUN_ID.test(value) ? value.toLowerCase() : undefined;
}

/** New run identifier. crypto.randomUUID needs a secure context, so plain-HTTP LAN testing gets a fallback. */
export function newAnalysisRunId(): string {
  const cryptoApi = (globalThis as { crypto?: Crypto }).crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") {
    try { return cryptoApi.randomUUID(); } catch { /* insecure context */ }
  }
  return `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}
