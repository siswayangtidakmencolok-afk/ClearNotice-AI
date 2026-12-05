import {
  generateGeminiChat,
  type GeminiChatTurn,
} from "@/lib/ai/gemini-chat";
import { generateOpenRouterChat, OPENROUTER_REQUEST_TIMEOUT_MS } from "@/lib/ai/openrouter-provider";
import { DeadlineExceededError, type Deadline } from "@/lib/ai/request-deadline";
import {
  chatWithCompatibleProvider, COMPATIBLE_CONFIG, type CompatibleProviderConfig, type CompatibleProviderId,
} from "@/lib/ai/compatible-analysis-providers";
import { getProviderOrder, persistentFailure, recordPersistentFailure } from "@/lib/ai/provider-order";
import { quotaBlock, recordQuotaExhausted } from "@/lib/ai/provider-quota";
import { AIProviderError, type AIProviderId } from "@/lib/ai/types";
import { groundedAnswerPrompt, parseGroundedAnswer } from "@/lib/ai/document-intelligence";
import type { DocumentChunk } from "@/lib/documents/types";
import { isGeminiConfigured } from "@/lib/ai/gemini-client";

/**
 * AI Assistant provider chain. Uses the same order as announcement analysis (AI_PROVIDER_ORDER,
 * default Ariaseta → Gemini → Groq → Cloudflare → OpenRouter). One attempt per provider inside the
 * request deadline; a failure (or, for grounded answers, invalid JSON/citations) moves on to the
 * next configured provider. Unconfigured providers, known-exhausted quotas and recent
 * authentication/balance failures are skipped without a network call.
 */

/** Time kept for a later provider while an earlier one runs (measured free-model chat answers: ~7-20 s). */
export const FALLBACK_RESERVE_MS = 15_000;
/** Margin left after the last provider for building and sending the response. */
const RESPONSE_MARGIN_MS = 1_000;
/** Per-provider caps for chat answers. */
const COMPATIBLE_CHAT_CAP_MS: Record<CompatibleProviderId, number> = { ariaseta: 25_000, groq: 15_000, cloudflare: 25_000 };
const NAME: Record<AIProviderId, string> = { ariaseta: "Ariaseta", gemini: "Gemini", groq: "Groq", cloudflare: "Cloudflare Workers AI", openrouter: "OpenRouter" };

export type AssistantProviders = {
  gemini: typeof generateGeminiChat;
  openrouter: typeof generateOpenRouterChat;
  /** OpenAI-compatible providers (Ariaseta, Groq, Cloudflare). Omitted in tests that only cover Gemini/OpenRouter. */
  compatible?: typeof chatWithCompatibleProvider;
};
const defaultProviders: AssistantProviders = { gemini: generateGeminiChat, openrouter: generateOpenRouterChat, compatible: chatWithCompatibleProvider };

export type AssistantTurn = GeminiChatTurn;

export type AssistantChatResult = {
  answer: string;
  provider: AIProviderId;
  modelId: string;
  durationMs: number;
  fallbackUsed: boolean;
};

type ChatInput = {
  systemInstruction: string;
  history: AssistantTurn[];
  userMessage: string;
  requestId: string;
  deadline?: Deadline;
  json?: boolean;
  /** Providers allowed for this request, in order (default: AI_PROVIDER_ORDER). */
  order?: AIProviderId[];
};

type Slot = {
  id: AIProviderId;
  run: (timeoutFor: (cap: number) => number | undefined, reserveMs: number) => Promise<{ text: string; modelId: string }>;
};

function compatibleConfig(id: CompatibleProviderId): CompatibleProviderConfig | undefined {
  try { return COMPATIBLE_CONFIG[id](); } catch { return undefined; }
}

function usableSlots(input: ChatInput, providers: AssistantProviders): Slot[] {
  const injected = providers !== defaultProviders;
  const history = input.history;
  const flattened = () => {
    const conversation = history.slice(-12).map((turn) => `${turn.role === "assistant" ? "Assistant" : "User"}: ${turn.content}`).join("\n\n");
    return [conversation ? `Conversation history:\n${conversation}` : "", `Current user message:\n${input.userMessage}`].filter(Boolean).join("\n\n");
  };
  const slots: Slot[] = [];
  for (const id of input.order?.length ? input.order : getProviderOrder()) {
    if (quotaBlock(id) || persistentFailure(id)) continue;
    if (id === "gemini") {
      if (!injected && !isGeminiConfigured()) continue;
      slots.push({
        id,
        run: async (_timeoutFor, reserveMs) => {
          const result = await providers.gemini(input.systemInstruction, history, input.userMessage, input.requestId, { deadline: input.deadline, reserveMs });
          return { text: result.text, modelId: result.modelId };
        },
      });
    } else if (id === "openrouter") {
      if (!injected && !process.env.OPENROUTER_API_KEY?.trim()) continue;
      slots.push({
        id,
        run: async (timeoutFor) => {
          const timeoutMs = timeoutFor(OPENROUTER_REQUEST_TIMEOUT_MS) ?? OPENROUTER_REQUEST_TIMEOUT_MS;
          const result = await providers.openrouter(input.systemInstruction, flattened(), input.requestId, timeoutMs);
          return { text: result.text, modelId: result.modelId };
        },
      });
    } else {
      const config = providers.compatible ? compatibleConfig(id) : undefined;
      if (!config || !providers.compatible) continue;
      const compatible = providers.compatible;
      slots.push({
        id,
        run: (timeoutFor) => compatible(config, { systemInstruction: input.systemInstruction, history, userMessage: input.userMessage, json: input.json }, input.requestId, timeoutFor(COMPATIBLE_CHAT_CAP_MS[id]) ?? COMPATIBLE_CHAT_CAP_MS[id]),
      });
    }
  }
  return slots;
}

/**
 * Runs the chain. `accept` validates a provider's text (throwing moves on to the next provider);
 * the first accepted answer is returned.
 */
async function runChain<T>(input: ChatInput, providers: AssistantProviders, accept: (text: string, provider: AIProviderId) => T) {
  const slots = usableSlots(input, providers);
  if (!slots.length) throw new AIProviderError("No AI provider is configured for the assistant.", "gemini", "configuration", 503, undefined, undefined, "configuration");
  const startedAt = performance.now();
  let lastError: unknown;
  for (const [index, slot] of slots.entries()) {
    const later = index < slots.length - 1;
    const reserveMs = later ? FALLBACK_RESERVE_MS : RESPONSE_MARGIN_MS;
    const stage = index === 0 ? `${NAME[slot.id]} generation` : `${NAME[slot.id]} fallback`;
    // Without a deadline each provider uses its own cap. With one, a provider that cannot start
    // while keeping the fallback reserve still runs with only the response margin kept.
    const timeoutFor = (cap: number) => {
      if (!input.deadline) return undefined;
      try { return input.deadline.stepTimeoutMs(stage, cap, reserveMs); }
      catch { return input.deadline.stepTimeoutMs(stage, cap, RESPONSE_MARGIN_MS); }
    };
    const attemptStartedAt = performance.now();
    try {
      const result = await slot.run(timeoutFor, reserveMs);
      const value = accept(result.text, slot.id);
      console.info("[Assistant provider]", JSON.stringify({ requestId: input.requestId, provider: slot.id, outcome: "success", durationMs: Math.round(performance.now() - attemptStartedAt) }));
      return { value, text: result.text, provider: slot.id, modelId: result.modelId, durationMs: Math.round(performance.now() - startedAt), fallbackUsed: index > 0 };
    } catch (error) {
      if (error instanceof DeadlineExceededError) throw error;
      lastError = error;
      const category = error instanceof AIProviderError ? error.category : undefined;
      console.warn("[Assistant provider]", JSON.stringify({ requestId: input.requestId, provider: slot.id, outcome: "failed", category: category ?? "unexpected", errorType: error instanceof Error ? error.name : "UnknownError", durationMs: Math.round(performance.now() - attemptStartedAt) }));
      if (error instanceof AIProviderError) {
        if (error.category === "quota_exhausted") recordQuotaExhausted(slot.id, error.retryAt, error.message);
        recordPersistentFailure(slot.id, error.category, error.message);
        // The last provider timing out means the request budget is gone.
        if (!later && error.category === "timeout") throw new DeadlineExceededError(stage);
      }
    }
  }
  throw lastError;
}

export async function generateAssistantResponse(input: {
  systemInstruction: string;
  history: AssistantTurn[];
  userMessage: string;
  requestId: string;
  deadline?: Deadline;
  /** Providers allowed for this request, in order (default: AI_PROVIDER_ORDER). */
  order?: AIProviderId[];
}, providers: AssistantProviders = defaultProviders): Promise<AssistantChatResult> {
  const result = await runChain(input, providers, (text) => text);
  return { answer: result.value, provider: result.provider, modelId: result.modelId, durationMs: result.durationMs, fallbackUsed: result.fallbackUsed };
}

/**
 * Document-grounded answer through the same chain. Each provider's output must be valid JSON whose
 * citations quote their chunk verbatim; otherwise the next provider is tried.
 */
export async function generateGroundedAnswer(question: string, chunks: DocumentChunk[], requestId: string, deadline: Deadline, providers: AssistantProviders = defaultProviders) {
  const { systemInstruction, userContent } = groundedAnswerPrompt(question, chunks);
  const result = await runChain({ systemInstruction, history: [], userMessage: userContent, requestId, deadline, json: true }, providers, (text, provider) => parseGroundedAnswer(text, chunks, provider));
  return { ...result.value, provider: result.provider, modelId: result.modelId };
}
