import { geminiAnalysisJsonSchema, geminiAnalysisSchema, type GeminiAnalysis } from "@/lib/analysis-schema";
import { AIProviderError } from "./types";
import { generateOpenRouterJson } from "./openrouter-provider";
import { parseJsonText, validateJsonSchema } from "./response-validation";
import { ANALYSIS_INSTRUCTIONS } from "./analysis-instructions";


export async function analyzeWithOpenRouter(source: string, requestId: string, timeoutMs?: number): Promise<{ analysis: GeminiAnalysis; modelId: string }> {
  const generated = await generateOpenRouterJson(ANALYSIS_INSTRUCTIONS, source, geminiAnalysisJsonSchema, requestId, fetch, timeoutMs);
  const parsed = parseJsonText(generated.text);
  if (!parsed.success) {
    console.info("[AI response validation]", JSON.stringify({ requestId, provider: "openrouter", modelId: generated.modelId, finishReason: generated.finishReason, outputChars: generated.text.length, outcome: parsed.reason }));
    // Truncated output is rejected, never repaired: a partial object would present missing data as a result.
    const message = parsed.reason === "empty" ? "OpenRouter returned an empty analysis."
      : generated.finishReason === "length"
        ? `The free model ${generated.modelId} hit its output limit before finishing the JSON, so the incomplete result was rejected. Please retry.`
        : `The free model ${generated.modelId} returned malformed or incomplete JSON, so the result was rejected. Please retry.`;
    throw new AIProviderError(message, "openrouter", "invalid_json", 502, 200, undefined, "validation");
  }
  const validationStartedAt = performance.now();
  const validated = validateJsonSchema(parsed.data, geminiAnalysisSchema);
  if (!validated.success) {
    console.info("[AI response validation]", JSON.stringify({ requestId, provider: "openrouter", modelId: generated.modelId, durationMs: Math.round(performance.now() - validationStartedAt), outcome: "schema_invalid" }));
    throw new AIProviderError("OpenRouter's analysis did not match the expected schema. Retry with a shorter or clearer announcement.", "openrouter", "json_validation", 502, 200, undefined, "validation");
  }
  console.info("[AI response validation]", JSON.stringify({ requestId, provider: "openrouter", modelId: generated.modelId, durationMs: Math.round(performance.now() - validationStartedAt), outcome: "schema_valid" }));
  return { analysis: validated.data, modelId: generated.modelId };
}
