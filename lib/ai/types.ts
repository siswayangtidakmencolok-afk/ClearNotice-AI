import type { GeminiAnalysis } from "@/lib/analysis-schema";

export type AIProviderId = "ariaseta" | "gemini" | "openrouter" | "groq" | "cloudflare";
export type AIErrorCategory =
  | "configuration"
  | "consent_required"
  | "invalid_request_or_config"
  /** HTTP 413 or a request estimated to exceed the provider's configured size limit. Never resent unchanged. */
  | "request_too_large"
  | "authentication_or_permission"
  | "payment_required"
  | "invalid_response"
  | "model_or_endpoint_not_found"
  | "usage_limit"
  /** Account-wide daily quota is used up; retrying before retryAt cannot succeed. */
  | "quota_exhausted"
  | "provider_service_failure"
  | "network"
  | "network_dns"
  | "network_refused"
  | "network_tls"
  | "network_blocked"
  | "timeout"
  | "invalid_json"
  | "json_validation";

export type AIErrorStage =
  | "configuration"
  | "dns"
  | "connect"
  | "tls"
  | "http"
  | "request"
  | "response"
  | "validation"
  | "timeout"
  | "blocked";

export class AIProviderError extends Error {
  readonly provider: AIProviderId;
  readonly category: AIErrorCategory;
  readonly status: number;
  readonly providerStatus?: number;
  readonly providerCode?: string;
  readonly errorStage?: AIErrorStage;
  /** ISO time after which a retry can succeed, when the provider states it. */
  retryAt?: string;
  /** Every provider attempted (or skipped) for this request, in order. */
  attempts?: ProviderAttempt[];

  constructor(
    message: string,
    provider: AIProviderId,
    category: AIErrorCategory,
    status: number,
    providerStatus?: number,
    providerCode?: string,
    errorStage?: AIErrorStage,
  ) {
    super(message);
    this.name = "AIProviderError";
    this.provider = provider;
    this.category = category;
    this.status = status;
    this.providerStatus = providerStatus;
    this.providerCode = providerCode;
    this.errorStage = errorStage;
  }
}

export type ProviderAttempt = {
  provider: AIProviderId;
  /** "skipped" means no network call was made (not configured, or known quota exhaustion). */
  outcome: "failed" | "skipped";
  category: AIErrorCategory;
  message: string;
  status: number;
  providerStatus?: number;
  providerCode?: string;
  retryAt?: string;
};

export type AIAnalysisResult = {
  analysis: GeminiAnalysis;
  provider: AIProviderId;
  modelId: string;
  fallbackFrom?: AIProviderId;
  fallbackReason?: string;
  durationMs?: number;
};
