import { AIProviderError, type AIErrorCategory, type AIErrorStage, type AIProviderId } from "./types.ts";

/**
 * Shared HTTP layer for OpenAI-compatible Chat Completions endpoints: the request, HTTP status
 * classification, network-failure classification, and safe diagnostics. Provider-specific
 * concerns (model routing, model validation, quota parsing, user-facing wording) stay in each
 * provider module and are supplied through ChatCompletionOptions.
 */

export type DiagnosticValues = {
  requestId: string;
  modelId: string;
  durationMs: number;
  providerStatus?: number;
  category: string;
  errorStage?: AIErrorStage;
  errorType?: string;
  errorCode?: string;
  finishReason?: string;
  provider?: string;
  completionTokens?: number;
  reasoningTokens?: number;
};

/** Logs only symbolic fields; never keys, prompts, document text, or provider bodies. */
export function logDiagnostic(label: string, values: DiagnosticValues) {
  console.info(`[${label} diagnostic]`, JSON.stringify(values));
}

export function categoryForStatus(status: number): AIErrorCategory {
  if (status === 400 || status === 422) return "invalid_request_or_config";
  if (status === 401 || status === 403) return "authentication_or_permission";
  if (status === 402) return "payment_required";
  if (status === 413) return "request_too_large";
  if (status === 404) return "model_or_endpoint_not_found";
  if (status === 408 || status === 504) return "timeout";
  if (status === 429) return "usage_limit";
  if (status >= 500) return "provider_service_failure";
  return "invalid_response";
}

export function apiStatus(category: AIErrorCategory, providerStatus: number) {
  if (category === "authentication_or_permission" || category === "payment_required") return providerStatus;
  if (category === "usage_limit") return 429;
  if (category === "timeout") return 504;
  if (category === "invalid_request_or_config") return 400;
  if (category === "request_too_large") return 413;
  if (category === "model_or_endpoint_not_found") return 404;
  if (category === "provider_service_failure" && [500, 502, 503].includes(providerStatus)) return providerStatus;
  return 502;
}

/** Returns error.code only when it is a symbolic upper-case code. */
export function safeErrorCode(payload: unknown) {
  if (!payload || typeof payload !== "object" || !("error" in payload)) return undefined;
  const error = payload.error;
  if (!error || typeof error !== "object" || !("code" in error)) return undefined;
  const code = error.code;
  return typeof code === "string" && /^[A-Z][A-Z0-9_]{1,63}$/.test(code) ? code : undefined;
}

export function parseAssistantContent(value: unknown) {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) return value.flatMap((part) => part && typeof part === "object" && "text" in part && typeof part.text === "string" ? [part.text] : []).join("\n").trim();
  return "";
}

export function networkFailure(error: unknown): { category: AIErrorCategory; stage: AIErrorStage; errorType: string; errorCode?: string } {
  const chain: Array<{ name?: string; code?: string }> = [];
  const pending: unknown[] = [error];
  const seen = new Set<unknown>();
  while (pending.length && chain.length < 12) {
    const current = pending.shift();
    if (!current || typeof current !== "object" || seen.has(current)) continue;
    seen.add(current);
    const item = current as { name?: unknown; code?: unknown; cause?: unknown; errors?: unknown };
    chain.push({ name: typeof item.name === "string" ? item.name : undefined, code: typeof item.code === "string" ? item.code : undefined });
    if (item.cause) pending.push(item.cause);
    if (Array.isArray(item.errors)) pending.push(...item.errors);
  }
  const codes = chain.map((item) => item.code ?? "").filter(Boolean);
  const names = chain.map((item) => item.name ?? "").filter(Boolean);
  const code = codes.find((item) => /^[A-Z0-9_]{2,48}$/.test(item));
  const namesForPattern = [...codes, ...names].join(" ").toUpperCase();
  if (/TIMEOUT|ETIMEDOUT|ABORT/.test(namesForPattern)) return { category: "timeout", stage: "timeout", errorType: names[0] || "TimeoutError", errorCode: code };
  if (/ENOTFOUND|EAI_AGAIN|EAI_FAIL/.test(namesForPattern)) return { category: "network_dns", stage: "dns", errorType: names[0] || "NetworkError", errorCode: code };
  if (/CERT_|ERR_TLS|TLS_|SELF_SIGNED|UNABLE_TO_VERIFY|DEPTH_ZERO/.test(namesForPattern)) return { category: "network_tls", stage: "tls", errorType: names[0] || "TLSFailure", errorCode: code };
  if (/ECONNREFUSED/.test(namesForPattern)) return { category: "network_refused", stage: "connect", errorType: names[0] || "ConnectionRefused", errorCode: code };
  if (/EACCES|EPERM/.test(namesForPattern)) return { category: "network_blocked", stage: "blocked", errorType: names[0] || "NetworkBlocked", errorCode: code };
  if (/EHOSTUNREACH|ENETUNREACH|ECONNRESET|EPIPE|UND_ERR_CONNECT/.test(namesForPattern)) return { category: "network", stage: "connect", errorType: names[0] || "NetworkError", errorCode: code };
  return { category: "network", stage: "request", errorType: names[0] || "NetworkError", errorCode: code };
}

export type ChatCompletionOptions = {
  provider: AIProviderId;
  /** Display name used in diagnostics and generic messages, e.g. "OpenRouter". */
  label: string;
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  requestId: string;
  /** Model identifier used in diagnostics before the response names the actual model. */
  modelId: string;
  fetchImpl: typeof fetch;
  timeoutMs: number;
  /** User-facing message for an HTTP failure category. */
  publicMessage: (category: AIErrorCategory, status: number) => string;
  /** Message when the response headers arrived but the body did not finish before the timeout. */
  bodyTimeoutMessage: (timeoutSeconds: number) => string;
  /**
   * Provider-specific handling of a non-2xx payload (e.g. recognising a daily quota). Return an
   * error to throw it instead of the generic status classification.
   */
  onHttpError?: (status: number, payload: unknown, startedAt: number) => AIProviderError | undefined;
};

export type ChatCompletionResponse = {
  text: string;
  /** Model named by the response, if any. */
  responseModel?: string;
  finishReason?: string;
  providerStatus: number;
  startedAt: number;
  details: { finishReason?: string; provider?: string; completionTokens?: number; reasoningTokens?: number };
};

/**
 * Sends one Chat Completions request and returns the first choice's text. HTTP and network
 * failures are thrown as AIProviderError. Output checks (empty text, model validation) are left
 * to the caller so each provider keeps its own rules and wording.
 */
export async function postChatCompletion(options: ChatCompletionOptions): Promise<ChatCompletionResponse> {
  const { provider, label, requestId, modelId, timeoutMs } = options;
  const startedAt = performance.now();
  const elapsed = () => Math.round(performance.now() - startedAt);
  try {
    const response = await options.fetchImpl(options.url, {
      method: "POST",
      headers: options.headers,
      body: JSON.stringify(options.body),
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
    let payload: unknown;
    try { payload = await response.json(); }
    catch (error) {
      const failure = networkFailure(error);
      const timedOut = failure.category === "timeout";
      const category: AIErrorCategory = timedOut ? "timeout" : response.ok ? "invalid_response" : categoryForStatus(response.status);
      const stage = timedOut ? "timeout" : "response";
      logDiagnostic(label, { requestId, modelId, durationMs: elapsed(), providerStatus: response.status, category, errorStage: stage, ...(timedOut ? { errorType: failure.errorType, errorCode: failure.errorCode } : {}) });
      // Some providers send HTTP 200 headers immediately and keep the connection open while a model
      // reasons, so a timeout here means the model was still generating.
      const message = timedOut ? options.bodyTimeoutMessage(Math.round(timeoutMs / 1000)) : response.ok ? `${label} returned a non-JSON response.` : options.publicMessage(category, response.status);
      throw new AIProviderError(message, provider, category, timedOut ? 504 : response.ok ? 502 : apiStatus(category, response.status), response.status, failure.errorCode, stage);
    }
    if (!response.ok) {
      const specific = options.onHttpError?.(response.status, payload, startedAt);
      if (specific) throw specific;
      const category = categoryForStatus(response.status);
      logDiagnostic(label, { requestId, modelId, durationMs: elapsed(), providerStatus: response.status, category, errorStage: "http" });
      throw new AIProviderError(options.publicMessage(category, response.status), provider, category, apiStatus(category, response.status), response.status, safeErrorCode(payload), "http");
    }
    const root = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
    const choices = Array.isArray(root.choices) ? root.choices : [];
    const first = choices[0] && typeof choices[0] === "object" ? choices[0] as Record<string, unknown> : {};
    const message = first.message && typeof first.message === "object" ? first.message as Record<string, unknown> : {};
    const finishReason = typeof first.finish_reason === "string" ? first.finish_reason : undefined;
    const usage = root.usage && typeof root.usage === "object" ? root.usage as Record<string, unknown> : {};
    const usageDetails = usage.completion_tokens_details && typeof usage.completion_tokens_details === "object" ? usage.completion_tokens_details as Record<string, unknown> : {};
    return {
      text: parseAssistantContent(message.content),
      responseModel: typeof root.model === "string" && root.model ? root.model : undefined,
      finishReason,
      providerStatus: response.status,
      startedAt,
      details: {
        finishReason,
        provider: typeof root.provider === "string" ? root.provider : undefined,
        completionTokens: typeof usage.completion_tokens === "number" ? usage.completion_tokens : undefined,
        reasoningTokens: typeof usageDetails.reasoning_tokens === "number" ? usageDetails.reasoning_tokens : undefined,
      },
    };
  } catch (error) {
    if (error instanceof AIProviderError) throw error;
    const failure = networkFailure(error);
    logDiagnostic(label, { requestId, modelId, durationMs: elapsed(), category: failure.category, errorStage: failure.stage, errorType: failure.errorType, errorCode: failure.errorCode });
    const host = new URL(options.url).host;
    const message = failure.category === "network_dns" ? `Could not resolve ${host} from the application server.`
      : failure.category === "network_refused" ? `The connection to ${label} was refused by the network or remote endpoint.`
        : failure.category === "network_tls" ? `The TLS certificate check for ${label} failed.`
          : failure.category === "network_blocked" ? `The application runtime is not permitted to make outbound connections to ${label}.`
            : failure.category === "timeout" ? `${label} did not respond before its request timeout.`
              : `The application could not complete its network request to ${label}.`;
    const status = failure.category === "timeout" ? 504 : failure.category === "network_blocked" ? 503 : 502;
    throw new AIProviderError(message, provider, failure.category, status, undefined, failure.errorCode, failure.stage);
  }
}
