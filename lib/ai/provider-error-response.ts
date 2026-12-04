import * as Sentry from "@sentry/nextjs";
import { NextResponse } from "next/server";
import { AIProviderError } from "./types";

/**
 * JSON response for a failed analysis request. Provider failures carry a safe per-provider summary
 * (category, status, symbolic code, reset time); provider bodies, prompts and document text are never
 * included. Unexpected exceptions are reported without forwarding their message.
 */
export function analysisErrorResponse(error: unknown, requestId: string) {
  if (error instanceof AIProviderError) {
    const retryAfterSeconds = error.retryAt ? Math.max(1, Math.ceil((Date.parse(error.retryAt) - Date.now()) / 1000)) : undefined;
    return NextResponse.json({
      error: error.message,
      provider: error.provider,
      category: error.category,
      providerStatus: error.providerStatus,
      providerCode: error.providerCode,
      errorStage: error.errorStage,
      retryAt: error.retryAt,
      attempts: error.attempts?.map(({ provider, outcome, category, status, providerStatus, providerCode, retryAt }) => ({ provider, outcome, category, status, providerStatus, providerCode, retryAt })),
    }, {
      status: error.status,
      headers: retryAfterSeconds && Number.isFinite(retryAfterSeconds) ? { "Retry-After": String(retryAfterSeconds) } : undefined,
    });
  }
  if (process.env.NODE_ENV === "development" && error instanceof Error) {
    console.error("[Analysis unexpected exception stack]", JSON.stringify({
      requestId,
      errorType: error.name,
      stackFrames: error.stack?.split("\n").slice(1).map((frame) => frame.trim()) ?? [],
    }));
  }
  Sentry.getIsolationScope().setTag("failure_kind", "unexpected_analysis_error");
  Sentry.captureException(new Error("Unexpected analysis failure"));
  return NextResponse.json({ error: "Analysis failed unexpectedly. Please try again." }, { status: 500 });
}

/** Consent check shared by the analysis routes. Returns a response when the request must stop. */
export function consentResponse(consentToAI: unknown, consentToOpenRouter?: unknown) {
  const userConsent = consentToAI !== undefined ? consentToAI : consentToOpenRouter;
  if (userConsent !== undefined && typeof userConsent !== "boolean") {
    return NextResponse.json({ error: "AI processing consent must be a boolean value." }, { status: 400 });
  }
  if (userConsent !== true) {
    return NextResponse.json({
      error: "Consent is required before sending this announcement to server-side AI processing.",
      provider: "gemini",
      category: "consent_required",
    }, { status: 403 });
  }
  return undefined;
}
