import {
  generateGeminiChat,
  type GeminiChatTurn,
} from "@/lib/ai/gemini-chat";
import { generateOpenRouterChat, OPENROUTER_REQUEST_TIMEOUT_MS } from "@/lib/ai/openrouter-provider";
import { DeadlineExceededError, type Deadline } from "@/lib/ai/request-deadline";

/** Time kept for the OpenRouter fallback while Gemini runs (measured free-model chat answers: ~7-20 s). */
export const FALLBACK_RESERVE_MS = 15_000;
/** Margin left after the fallback for building and sending the response. */
const RESPONSE_MARGIN_MS = 1_000;

export type AssistantProviders = {
  gemini: typeof generateGeminiChat;
  openrouter: typeof generateOpenRouterChat;
};
const defaultProviders: AssistantProviders = { gemini: generateGeminiChat, openrouter: generateOpenRouterChat };

export type AssistantTurn = GeminiChatTurn;

export type AssistantChatResult = {
  answer: string;
  provider: "gemini" | "openrouter";
  modelId: string;
  durationMs: number;
  fallbackUsed: boolean;
};

export async function generateAssistantResponse(input: {
  systemInstruction: string;
  history: AssistantTurn[];
  userMessage: string;
  requestId: string;
  deadline?: Deadline;
}, providers: AssistantProviders = defaultProviders): Promise<AssistantChatResult> {
  const {
    systemInstruction,
    history,
    userMessage,
    requestId,
    deadline,
  } = input;

  try {
    const result = await providers.gemini(
      systemInstruction,
      history,
      userMessage,
      requestId,
      { deadline, reserveMs: FALLBACK_RESERVE_MS },
    );

    return {
      answer: result.text,
      provider: "gemini",
      modelId: result.modelId,
      durationMs: result.durationMs,
      fallbackUsed: false,
    };
  } catch (geminiError) {
    console.warn("[Assistant] Gemini failed; trying OpenRouter fallback.", {
      requestId,
      errorType:
        geminiError instanceof Error
          ? geminiError.name
          : "UnknownError",
    });

    const conversation = history
      .slice(-12)
      .map((turn) =>
        `${turn.role === "assistant" ? "Assistant" : "User"}: ${turn.content}`,
      )
      .join("\n\n");

    const userContent = [
      conversation ? `Conversation history:\n${conversation}` : "",
      `Current user message:\n${userMessage}`,
    ]
      .filter(Boolean)
      .join("\n\n");

    // The fallback gets only what is left of the shared deadline.
    const openRouterTimeoutMs = deadline
      ? deadline.stepTimeoutMs("OpenRouter fallback", OPENROUTER_REQUEST_TIMEOUT_MS, RESPONSE_MARGIN_MS)
      : OPENROUTER_REQUEST_TIMEOUT_MS;

    let result;
    try {
      result = await providers.openrouter(
        systemInstruction,
        userContent,
        requestId,
        openRouterTimeoutMs,
      );
    } catch (fallbackError) {
      if (fallbackError instanceof Error && fallbackError.name === "AIProviderError" && "category" in fallbackError && fallbackError.category === "timeout") {
        throw new DeadlineExceededError("OpenRouter fallback");
      }
      throw fallbackError;
    }

    return {
      answer: result.text,
      provider: "openrouter",
      modelId: result.modelId,
      durationMs: result.durationMs,
      fallbackUsed: true,
    };
  }
}
