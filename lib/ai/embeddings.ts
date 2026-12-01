
import { GoogleGenAI } from "@google/genai";

const EMBEDDING_MODEL = "gemini-embedding-001";
const EMBEDDING_DIMENSIONS = 3072;
const EMBEDDING_TIMEOUT_MS = 20_000;

let client: GoogleGenAI | null = null;

function getClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();

  if (!apiKey) {
    throw new Error("Gemini embedding is not configured. Set GEMINI_API_KEY.");
  }

  client ??= new GoogleGenAI({ apiKey });
  return client;
}

export async function embedQuery(text: string, timeoutMs = EMBEDDING_TIMEOUT_MS): Promise<number[]> {
  const normalizedText = text.trim();

  if (!normalizedText) {
    throw new Error("Embedding input cannot be empty.");
  }

  if (normalizedText.length > 8_000) {
    throw new Error("Embedding input is too long.");
  }

  const response = await getClient().models.embedContent({
    model: EMBEDDING_MODEL,
    contents: normalizedText,
    config: {
      taskType: "RETRIEVAL_QUERY",
      outputDimensionality: EMBEDDING_DIMENSIONS,
      abortSignal: AbortSignal.timeout(timeoutMs),
      httpOptions: { timeout: timeoutMs, retryOptions: { attempts: 1 } },
    },
  });

  const values = response.embeddings?.[0]?.values;

  if (!values || values.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(
      `Gemini returned an invalid embedding. Expected ${EMBEDDING_DIMENSIONS} dimensions.`,
    );
  }

  if (!values.every((value) => Number.isFinite(value))) {
    throw new Error("Gemini returned non-finite embedding values.");
  }

  return values;
}
